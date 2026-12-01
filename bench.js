/*
 * Respect My Eyes - lightweight live & synthetic weak-spot benchmark
 * Usage in page / playwright-cli: load after page loads (before content.js), then call:
 *   await RMEBench.runLive({ commonSrc, contentSrc })
 *   await RMEBench.runWeakSpots({ commonSrc, contentSrc })
 */
(() => {
    "use strict";

    const round = n => Math.round(n * 100) / 100;

    function createHookStats() {
        return {
            gcsCalls: 0, gcsMs: 0,
            csmCalls: 0, csmMs: 0,
            qsaCalls: 0, qsaMs: 0,
            twCalls: 0, twNodes: 0,
            fontsDeleteCalls: 0, fontsDeleteMs: 0,
            fontsForEachCalls: 0,
            replaceSyncCalls: 0, replaceSyncMs: 0,
            cssTextGets: 0, cssTextMs: 0,
            ruleStyleGets: 0, ruleStyleMs: 0,
            ruleSelGets: 0, ruleSelMs: 0,
            styleMapGets: 0, styleMapMs: 0,
            idleCallbacks: 0, idleJsMs: 0, maxChunkMs: 0
        };
    }

    function installProbes(win, stats) {
        const cleanups = [];
        const wrapMethod = (obj, key, fn) => {
            if (!obj || typeof obj[key] !== "function") return;
            const orig = obj[key];
            obj[key] = function (...args) { return fn.call(this, orig, args); };
            cleanups.push(() => { obj[key] = orig; });
        };

        wrapMethod(win, "getComputedStyle", function (orig, args) {
            const t0 = performance.now();
            const res = orig.apply(this, args);
            stats.gcsCalls++;
            stats.gcsMs += performance.now() - t0;
            return res;
        });

        if (win.Element && win.Element.prototype.computedStyleMap) {
            wrapMethod(win.Element.prototype, "computedStyleMap", function (orig, args) {
                const t0 = performance.now();
                const res = orig.apply(this, args);
                stats.csmCalls++;
                stats.csmMs += performance.now() - t0;
                return res;
            });
        }

        wrapMethod(win.Document.prototype, "querySelectorAll", function (orig, args) {
            const t0 = performance.now();
            const res = orig.apply(this, args);
            stats.qsaCalls++;
            stats.qsaMs += performance.now() - t0;
            return res;
        });

        wrapMethod(win.Document.prototype, "createTreeWalker", function (orig, args) {
            stats.twCalls++;
            const tw = orig.apply(this, args);
            const origNext = tw.nextNode.bind(tw);
            tw.nextNode = () => {
                const n = origNext();
                if (n) stats.twNodes++;
                return n;
            };
            return tw;
        });

        if (win.document.fonts) {
            const f = win.document.fonts;
            wrapMethod(f, "delete", function (orig, args) {
                const t0 = performance.now();
                const res = orig.apply(this, args);
                stats.fontsDeleteCalls++;
                stats.fontsDeleteMs += performance.now() - t0;
                return res;
            });
            wrapMethod(f, "forEach", function (orig, args) {
                stats.fontsForEachCalls++;
                return orig.apply(this, args);
            });
        }

        if (win.CSSStyleSheet && win.CSSStyleSheet.prototype.replaceSync) {
            wrapMethod(win.CSSStyleSheet.prototype, "replaceSync", function (orig, args) {
                const t0 = performance.now();
                const res = orig.apply(this, args);
                const dt = performance.now() - t0;
                stats.replaceSyncCalls++;
                stats.replaceSyncMs += dt;
                if (dt > stats.maxChunkMs) stats.maxChunkMs = dt;
                return res;
            });
        }

        const wrapGetter = (proto, prop, countKey, msKey) => {
            const desc = proto && Object.getOwnPropertyDescriptor(proto, prop);
            if (!desc || !desc.get) return;
            Object.defineProperty(proto, prop, {
                configurable: true,
                get() {
                    const t0 = performance.now();
                    const v = desc.get.call(this);
                    stats[countKey]++;
                    stats[msKey] += performance.now() - t0;
                    return v;
                },
                set: desc.set
            });
            cleanups.push(() => Object.defineProperty(proto, prop, desc));
        };

        wrapGetter(win.CSSStyleDeclaration && win.CSSStyleDeclaration.prototype, "cssText", "cssTextGets", "cssTextMs");
        wrapGetter(win.CSSStyleRule && win.CSSStyleRule.prototype, "style", "ruleStyleGets", "ruleStyleMs");
        wrapGetter(win.CSSStyleRule && win.CSSStyleRule.prototype, "selectorText", "ruleSelGets", "ruleSelMs");
        wrapGetter(win.CSSStyleRule && win.CSSStyleRule.prototype, "styleMap", "styleMapGets", "styleMapMs");

        if (typeof win.requestIdleCallback === "function") {
            wrapMethod(win, "requestIdleCallback", function (orig, args) {
                const cb = args[0];
                args[0] = deadline => {
                    const t0 = performance.now();
                    cb(deadline);
                    const dt = performance.now() - t0;
                    stats.idleCallbacks++;
                    stats.idleJsMs += dt;
                    if (dt > stats.maxChunkMs) stats.maxChunkMs = dt;
                };
                return orig.apply(this, args);
            });
        }

        if (win.scheduler && typeof win.scheduler.postTask === "function") {
            wrapMethod(win.scheduler, "postTask", function (orig, args) {
                const cb = args[0];
                args[0] = () => {
                    const t0 = performance.now();
                    const r = cb();
                    const dt = performance.now() - t0;
                    stats.idleCallbacks++;
                    stats.idleJsMs += dt;
                    if (dt > stats.maxChunkMs) stats.maxChunkMs = dt;
                    return r;
                };
                return orig.apply(this, args);
            });
        }

        return () => { for (const fn of cleanups) try { fn(); } catch {} };
    }

    function measureStyleRecalc(win, warmup = false) {
        const root = win.document.documentElement;
        if (!root) return 0;
        if (warmup) void root.getBoundingClientRect();
        const t0 = performance.now();
        root.dataset.__rmeBench = String(Math.random());
        const h = root.getBoundingClientRect().height;
        delete root.dataset.__rmeBench;
        void h;
        return round(performance.now() - t0);
    }

    async function runOnWindow(win, { commonSrc, contentSrc, settings, waitMs = 1000 }) {
        const stats = createHookStats();
        const uninstall = installProbes(win, stats);
        const recalcBeforeMs = measureStyleRecalc(win, true);

        win.chrome = {
            runtime: {
                lastError: null,
                onMessage: { addListener: fn => { win.__rmeOnMsg = fn; } },
                sendMessage: () => Promise.resolve()
            },
            storage: {
                local: {
                    get: () => Promise.resolve({
                        rmeSettings: settings,
                        rmeBrowserFonts: {
                            available: true,
                            standard: "Times New Roman",
                            serif: "Liberation Serif",
                            sansserif: "Liberation Sans",
                            fixed: "Liberation Mono",
                            fixedSize: 13,
                            defaultSize: 16
                        }
                    })
                },
                onChanged: { addListener: () => {} }
            }
        };

        const tEval0 = performance.now();
        win.eval(commonSrc);
        win.eval(contentSrc);
        const evalMs = round(performance.now() - tEval0);

        await new Promise(r => setTimeout(r, waitMs));

        const recalcAfterMs = measureStyleRecalc(win, false);
        const tRep0 = performance.now();
        let rep = null;
        if (win.__rmeOnMsg) win.__rmeOnMsg({ type: "rme:report" }, {}, r => { rep = r; });
        const reportMs = round(performance.now() - tRep0);

        let liveRepMs = 0;
        const tLive0 = performance.now();
        if (win.__rmeOnMsg) win.__rmeOnMsg({ type: "rme:report", live: true }, {}, () => {});
        liveRepMs = round(performance.now() - tLive0);

        uninstall();

        const adoptedCssBytes = (win.document.adoptedStyleSheets || []).reduce((acc, s) => {
            try { return acc + [...s.cssRules].reduce((n, r) => n + r.cssText.length, 0); } catch { return acc; }
        }, 0);

        return {
            evalMs,
            recalcBeforeMs,
            recalcAfterMs,
            recalcDeltaMs: round(recalcAfterMs - recalcBeforeMs),
            reportMs,
            liveRepMs,
            adoptedCssBytes,
            unknownCount: rep ? rep.unknown.length : -1,
            editorsCount: rep ? rep.editors.length : -1,
            stats: {
                gcsCalls: stats.gcsCalls, gcsMs: round(stats.gcsMs),
                csmCalls: stats.csmCalls, csmMs: round(stats.csmMs),
                qsaCalls: stats.qsaCalls, qsaMs: round(stats.qsaMs),
                twCalls: stats.twCalls, twNodes: stats.twNodes,
                fontsDeleteCalls: stats.fontsDeleteCalls, fontsDeleteMs: round(stats.fontsDeleteMs),
                fontsForEachCalls: stats.fontsForEachCalls,
                replaceSyncCalls: stats.replaceSyncCalls, replaceSyncMs: round(stats.replaceSyncMs),
                cssTextGets: stats.cssTextGets, cssTextMs: round(stats.cssTextMs),
                ruleStyleGets: stats.ruleStyleGets, ruleStyleMs: round(stats.ruleStyleMs),
                ruleSelGets: stats.ruleSelGets, ruleSelMs: round(stats.ruleSelMs),
                styleMapGets: stats.styleMapGets, styleMapMs: round(stats.styleMapMs),
                idleCallbacks: stats.idleCallbacks, idleJsMs: round(stats.idleJsMs),
                maxChunkMs: round(stats.maxChunkMs)
            }
        };
    }

    async function runFrameScenario(html, cssText, opts) {
        const iframe = document.createElement("iframe");
        iframe.style.cssText = "position:fixed;left:-9999px;width:1280px;height:720px";
        document.body.appendChild(iframe);
        try {
            const doc = iframe.contentDocument;
            doc.open();
            doc.write(html);
            doc.close();
            if (cssText) {
                const st = doc.createElement("style");
                st.textContent = cssText;
                doc.head.appendChild(st);
            }
            if (opts.afterLoad) opts.afterLoad(iframe.contentWindow);
            return await runOnWindow(iframe.contentWindow, opts);
        }
        finally {
            iframe.remove();
        }
    }

    async function runWeakSpots({ commonSrc, contentSrc }) {
        const results = {};

        // 1. Pending-substitution font: var(...) + :root custom properties storm
        const vars = Array.from({ length: 200 }, (_, i) => `--f-${i}: "VarFace${i}", sans-serif;`).join("");
        const pendingRules = Array.from({ length: 450 }, (_, i) =>
            `.pv-${i} { font: var(--typography-${i % 20}, 400 16px/1.5 "PendingFace${i % 15}", sans-serif); letter-spacing: 0.01em; }`
        ).join("\n");
        const normalRules = Array.from({ length: 1200 }, (_, i) =>
            `.nr-${i} { color: #${(i % 900 + 100)}; padding: 4px; margin: 2px; font-weight: 500; }`
        ).join("\n");
        const pvHtml = Array.from({ length: 120 }, (_, i) => `<p class="pv-${i}">Quote ${i}</p>`).join("");
        results.pendingVarStorm = await runFrameScenario(
            `<!doctype html><html><head></head><body>${pvHtml}</body></html>`,
            `:root{${vars}}\n${pendingRules}\n${normalRules}`,
            { commonSrc, contentSrc, waitMs: 500 }
        );

        // 2. Large variable + JS FontFace + loadingdone storm
        const faceCss = Array.from({ length: 80 }, (_, i) =>
            `@font-face{font-family:"VarFace${i}";font-weight:1 1000;src:local("Arial");}`
        ).join("\n");
        results.manyFaces = await runFrameScenario(
            `<!doctype html><html><head></head><body><p style="font-family:'VarFace0',sans-serif">text</p></body></html>`,
            faceCss,
            {
                commonSrc, contentSrc, waitMs: 600,
                afterLoad: w => {
                    for (let i = 0; i < 60; i++) {
                        try { w.document.fonts.add(new w.FontFace(`JsFace${i}`, 'local("Arial")', { weight: "1 1000" })); } catch {}
                    }
                }
            }
        );

        // 3. Deep DOM + Shadow DOM + inline [style] + repeated unknown shapes
        results.deepDomReport = await runFrameScenario(
            `<!doctype html><html><head></head><body><div id="root"></div></body></html>`,
            `.card-title { font-family: "Card Display Unknown"; }`,
            {
                commonSrc, contentSrc, waitMs: 600,
                afterLoad: w => {
                    const doc = w.document;
                    const frag = doc.createDocumentFragment();
                    for (let i = 0; i < 2000; i++) {
                        const wrap = doc.createElement("div");
                        wrap.className = `row row-${i % 10}`;
                        const span = doc.createElement("span");
                        span.className = "card-title";
                        span.textContent = `Item ${i}`;
                        if (i % 50 === 0) span.setAttribute("style", `font-family: "Inl${i}", sans-serif`);
                        wrap.appendChild(span);
                        frag.appendChild(wrap);
                    }
                    for (let j = 0; j < 4; j++) {
                        const host = doc.createElement("div");
                        const sr = host.attachShadow({ mode: "open" });
                        const sh = doc.createElement("style");
                        sh.textContent = `.sh-${j}{font-family:"ShadowFont${j}",sans-serif}`;
                        sr.appendChild(sh);
                        const p = doc.createElement("p");
                        p.className = `sh-${j}`;
                        p.textContent = "shadow";
                        sr.appendChild(p);
                        frag.appendChild(host);
                    }
                    doc.getElementById("root").appendChild(frag);
                }
            }
        );

        // 4. Code editor + 200 mono rules (ruleTouchesEditor + @scope style recalc)
        const edRules = Array.from({ length: 200 }, (_, i) =>
            `.mono-box-${i}, .code-${i} span { font-family: "EdMono${i}", monospace; }`
        ).join("\n");
        const edDom = Array.from({ length: 200 }, (_, i) => `<div class="mono-box-${i}"><code>x</code></div>`).join("");
        results.editorScope = await runFrameScenario(
            `<!doctype html><html><head></head><body><div class="monaco-editor"><textarea autocorrect="off" spellcheck="false"></textarea></div>${edDom}</body></html>`,
            edRules,
            { commonSrc, contentSrc, waitMs: 500 }
        );

        return results;
    }

    async function runReportStress({ commonSrc, contentSrc }) {
        document.documentElement.innerHTML = `<head><style>.card-title{font-family:"Card Display Unknown";}</style></head><body><div id="root"></div><div class="monaco-editor"><textarea autocorrect="off" spellcheck="false"></textarea></div></body>`;
        const frag = document.createDocumentFragment();
        for (let i = 0; i < 2000; i++) {
            const wrap = document.createElement("div");
            wrap.className = `row row-${i % 10}`;
            const span = document.createElement("span");
            span.className = "card-title";
            span.textContent = `Item ${i}`;
            if (i % 50 === 0) span.setAttribute("style", `font-family: "Inl${i}", sans-serif`);
            wrap.appendChild(span);
            frag.appendChild(wrap);
        }
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        for (let i = 0; i < 400; i++) svg.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "path"));
        frag.appendChild(svg);
        document.getElementById("root").appendChild(frag);
        return await runOnWindow(window, { commonSrc, contentSrc, waitMs: 600 });
    }

    async function runAllocStress({ commonSrc, contentSrc }) {
        const vars = Array.from({ length: 200 }, (_, i) => `--v-${i}: "VarFont${i}", sans-serif;`).join("");
        const nonFontVars = Array.from({ length: 150 }, (_, i) => `--s-${i}: 0 ${i % 8}px 4px black, 0 0 1px gray;`).join("");
        const css = [
            `:root{${vars}${nonFontVars}}`,
            ...Array.from({ length: 800 }, (_, i) => `.c-${i}{color:#${(i % 899) + 100};padding:2px}`),
            ...Array.from({ length: 300 }, (_, i) => `.pv-${i}{font:var(--v-${i % 200}, 16px "Pend${i % 20}", sans-serif);letter-spacing:0}`),
            ...Array.from({ length: 200 }, (_, i) => `.m-${i}{font-family:"Fam${i % 40}",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}`)
        ].join("\n");
        document.documentElement.innerHTML = `<head><style>${css}</style></head><body><div id="root"></div></body>`;
        const frag = document.createDocumentFragment();
        for (let i = 0; i < 1800; i++) {
            const el = document.createElement("div");
            el.className = `pv-${i % 300} m-${i % 200}`;
            el.textContent = `Row ${i}`;
            if (i % 15 === 0) el.setAttribute("style", `font-family:"Inl${i % 60}",sans-serif`);
            frag.appendChild(el);
        }
        document.getElementById("root").appendChild(frag);
        for (let i = 0; i < 50; i++) {
            try { document.fonts.add(new FontFace(`JsAlloc${i}`, 'local("Arial")', { weight: i % 2 ? "1 1000" : "400" })); } catch {}
        }
        const out = await runOnWindow(window, { commonSrc, contentSrc, waitMs: 700 });
        const m = self.RME.buildMatchers(self.RME.normalizeSettings(null));
        const t0 = performance.now();
        for (let i = 0; i < 1500; i++) {
            self.RME.analyzeStack(`"Stack${i}", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`, m);
            self.RME.looksLikeFontStack(`0 ${i % 9}px 4px gray, 0 0 2px black`, "--shadow");
            self.RME.dropSweeps(`.cls-${i % 50}, .sub-${i % 20}:hover`);
        }
        return { ...out, commonChurnMs: round(performance.now() - t0) };
    }

    async function runLargeCssStress({ commonSrc, contentSrc }) {
        const parts = [`:root{${Array.from({ length: 120 }, (_, i) => `--rv-${i}:"RootF${i}",sans-serif;--rc-${i}:${i}px`).join(";")}}`];
        for (let i = 0; i < 10000; i++) {
            if (i % 250 === 0) parts.push(`.lg-ff-${i}{font-family:"StreamFace${i}",sans-serif;color:#111}`);
            else if (i % 300 === 0) parts.push(`.lg-pv-${i}{font:var(--rv-0, 16px "PendStream${i}", sans-serif);padding:2px}`);
            else if (i % 20 === 0) parts.push(`.lg-tw-${i}{--tw-${i}:1px;padding:4px;color:#333}`);
            else parts.push(`.lg-c-${i}{padding:4px;margin:2px;color:#${(i % 899) + 100}}`);
        }
        return await runFrameScenario(
            `<!doctype html><html><head></head><body><p class="lg-ff-0">a</p><p class="lg-pv-300">b</p></body></html>`,
            parts.join("\n"),
            { commonSrc, contentSrc, waitMs: 700 }
        );
    }

    self.RMEBench = {
        runLive: opts => runOnWindow(window, opts),
        runWeakSpots,
        runReportStress,
        runAllocStress,
        runLargeCssStress
    };
})();

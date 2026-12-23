/*
 * Respect My Eyes - content script
 *
 * Forces browser/custom fonts onto every page without breaking icon fonts or code editors:
 *   - baseSink (document_start): monospace defaults, learned editor hints, and editor detector animation
 *   - siteSink (DOM ready/load): on-demand @font-face local() rules, selector mirrors, and CSS variables
 *   - document.fonts shadows: unquoted local() FontFace shadows for programmatic JS FontFace() entries
 */
(() => {
    "use strict";

    const F = self.RME;
    if (!F || window.__rmeLoaded) return;
    window.__rmeLoaded = true;

    const { CATS, norm } = F;
    const isCat = cat => CATS.includes(cat);
    const unquote = s => s.replace(/^\s*["']|["']\s*$/g, "");

    const VAR_SCOPE = /^(?::root|:host|html|body)\b|^:(?:where|is)\(\s*(?::root|:host|html|body)\b/i;
    const isVarScope = sel => {
        if (!sel) return false;
        const c0 = sel.charCodeAt(0);
        return (c0 === 58 || c0 === 104 || c0 === 98 || c0 === 72 || c0 === 66) && VAR_SCOPE.test(sel);
    };
    const SAFE_VAR_PROP = /^--[a-zA-Z0-9_-]{1,120}$/;
    const PRE_WS = /^(pre|break-spaces)/;
    const SKIP_SUBTREE = new Set(["svg", "script", "style", "noscript", "template", "head"]);
    const isStyleLink = n => n && n.nodeName === "LINK" && (Boolean(n.sheet) || /\bstylesheet\b/i.test(n.rel || ""));
    const { CSSStyleRule: CStyle, CSSFontFaceRule: CFace, CSSImportRule: CImport, CSSKeyframesRule: CKey } = self;

    const LIMITS = {
        chunk: 250, sampleDom: 6000, reportDom: 8000, analysis: 2000, faces: 1000, pageFaces: 1000,
        faceRules: 1000, selPerCat: 1500, vars: 1000, sampled: 5000, learnPerPage: 24, lateEditors: 25,
        rulesPerScan: 20000, sheetsPerScan: 200, propsPerRule: 400, touchChecks: 250, selectorLen: 2000, valueLen: 2000
    };

    const HOSTS = (() => {
        const top = location.ancestorOrigins && location.ancestorOrigins.length
            ? [location.ancestorOrigins[location.ancestorOrigins.length - 1]] : [];
        return [location.hostname, ...top.map(o => { try { return new URL(o).hostname; } catch { return ""; } })];
    })();
    const matchesHosts = list => HOSTS.some(h => F.isExcluded(h, list));

    // Page-lifetime state (survives live settings reloads)
    const page = {
        lateNames: new Map(),           // mono fonts revealed by running editors: left untouched until reload (unless live-remeasurable)
        learnQueue: new Set(),
        ourFaces: new WeakSet(),        // FontFaces belonging to baseSink, siteSink, or syncJsFaces
        checkedJs: new WeakMap(),       // memoized CSS-backed (false) vs JS-added (true) probe result
        seenEditors: new WeakSet(),
        deletedFaces: [],               // { parent, family, cssText } saved before deleting page @font-face rules so disable/exclude/icon-restore reverts live
        prevManual: null,
        editorCanRemeasure: null,
        lastEditorSig: "",
        hadEditors: false,
        pendingRemeasure: false,
        learnSettling: false,
        learnSettleAgain: false,
        remeasureTimer: 0,
        remeasureRaf: 0,
        lateEditorScans: 0,
        listening: false
    };

    let cfg = null;                     // null while globally off or site excluded
    let offReason = "disabled";
    let st = null;

    const freshState = () => ({
        analysis: new Map(),
        faceCss: new Map(),
        processed: new WeakMap(),
        unreadable: new WeakSet(),
        scannedRoots: new WeakSet(),
        seenFaces: new WeakSet(),
        faces: new Map(),               // lower -> { name, cat }
        webFaces: new Set(),            // lower names seen in document.fonts or @font-face rules
        pageFaces: new Map(),           // non-standard descriptors read from document.fonts
        jsFaces: new Map(),             // programmatic JS FontFaces (key -> descriptor)
        ourJs: new Map(),               // key -> FontFace[] injected into document.fonts
        faceKeys: new Set(),
        faceRules: [],                  // page @font-face rules queued for deletion
        sel: { sans: new Set(), serif: new Set(), mono: new Set() },
        vars: [],
        varSels: new Set(),
        pendingVarSels: new Set(),
        newVarSels: new Set(),
        varSelsOverflow: false,
        touchesEditor: new Map(),
        sampled: new Set(),
        checkedUnknownFaces: new Set(),
        cachedSiteKeys: new Set(),
        siteFontsDirty: false,
        scanQueue: [],
        scanSeen: null,
        scanStreaming: false,
        scanDelta: false,
        scanRules: 0,
        scanSheets: 0,
        hasUnreadable: false,
        sampledOnce: false,
        needsResample: false,
        fontsDirty: false,
        syncJs: false,
        initialDone: false,
        sampling: false,
        sampleAgain: false,
        sampleAgainFull: false,
        timer: 0,
        winStart: 0,
        winCount: 0,
        fontCount: -1,
        bodyCat: null,
        bodyChecked: false,
        lastCssSig: "",
        lastReport: null,
        lastReportAt: 0
    });

    // -----------------------------------------------------------------------------------------------------------------
    // Stylesheet sinks (constructed stylesheets with <style> fallback) & own-face tracking
    // -----------------------------------------------------------------------------------------------------------------

    class Sink {
        constructor() {
            this.el = null;
            try { this.sheet = new CSSStyleSheet(); } catch { this.sheet = null; }
        }
        set(css) {
            if (this.sheet) {
                try { this.sheet.replaceSync(css); return; } catch { this.sheet = null; }
            }
            if (!this.el) {
                this.el = document.createElement("style");
                this.el.setAttribute("data-rme", "");
            }
            this.el.textContent = css;
            if (!this.el.isConnected) (document.head || document.documentElement).appendChild(this.el);
        }
    }

    const baseSink = new Sink();
    const siteSink = new Sink();
    const ourSheets = new Set([baseSink.sheet, siteSink.sheet]);

    function attach() {
        if (!baseSink.sheet || !siteSink.sheet) return;
        try {
            const cur = document.adoptedStyleSheets, len = cur.length;
            if (len >= 2 && cur[len - 2] === baseSink.sheet && cur[len - 1] === siteSink.sheet) return;
            const next = [];
            for (let i = 0; i < len; i++) if (!ourSheets.has(cur[i])) next.push(cur[i]);
            next.push(baseSink.sheet, siteSink.sheet);
            document.adoptedStyleSheets = next;
        }
        catch { baseSink.sheet = siteSink.sheet = null; }
    }

    const _prevFaces = new Set();

    // Constructed CSSStyleSheet updates populate document.fonts synchronously; tag them so readPageFaces() skips them
    function trackOwnFaces(fn) {
        const fonts = document.fonts;
        if (!fonts || typeof fonts.forEach !== "function") { fn(); return; }
        _prevFaces.clear();
        try {
            fonts.forEach(f => _prevFaces.add(f));
            fn();
            fonts.forEach(f => { if (!_prevFaces.has(f)) page.ourFaces.add(f); });
        }
        finally { _prevFaces.clear(); }
        if (st && st.fontCount >= 0) st.fontCount = fonts.size;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Font analysis & registration
    // -----------------------------------------------------------------------------------------------------------------

    function analyze(value) {
        if (!value || value.length > LIMITS.valueLen) return null;
        if (!st.analysis.has(value)) {
            const res = F.analyzeStack(value, cfg.matchers);
            if (st.analysis.size < LIMITS.analysis) st.analysis.set(value, res);
            return res;
        }
        return st.analysis.get(value);
    }

    const overridable = a => Boolean(a) && isCat(a.cat) && !(a.pure && cfg.fonts[a.cat].source !== "custom");
    const familyOf = cat => F.familyValue(cat, cfg.fonts);
    const wrap = css => cfg.protectSel ? `@scope (:root) to (${cfg.protectSel}){${css}}` : css;
    const inEditor = el => Boolean(cfg.protectSel) && el.closest(cfg.protectSel) !== null;
    const safeSelector = sel => Boolean(sel) && sel.length <= LIMITS.selectorLen && !/[{};@\\]/.test(sel);

    const hasCsm = typeof Element !== "undefined" && typeof Element.prototype.computedStyleMap === "function";
    function computedFamily(el) {
        if (hasCsm) {
            try {
                const v = el.computedStyleMap().get("font-family");
                if (v) return v.toString();
            }
            catch {}
        }
        return getComputedStyle(el).fontFamily;
    }

    let editorPresentCache = null;
    let editorRootsCache = null;
    function resetEditorCaches() {
        editorPresentCache = null;
        editorRootsCache = null;
    }
    function hasEditor() {
        if (page.lateNames.size > 0) return true;
        if (!cfg || !cfg.settings.editors.protect || !cfg.editorRootSel) return false;
        if (editorPresentCache === null) editorPresentCache = Boolean(document.querySelector(cfg.editorRootSel));
        if (editorPresentCache) page.hadEditors = true;
        return editorPresentCache;
    }

    function ruleTouchesEditor(sel) {
        if (!cfg.protectSel || !sel || sel === "*" || sel.length > LIMITS.selectorLen || isVarScope(sel)) return false;
        if (st.touchesEditor.has(sel)) return st.touchesEditor.get(sel);
        let hit = false;
        try {
            if (!editorRootsCache) editorRootsCache = document.querySelectorAll(cfg.protectSel);
            if (!editorRootsCache.length) return false;
            if (!/[\s>+~]/.test(sel)) {
                for (let i = 0; i < editorRootsCache.length; i++) {
                    const r = editorRootsCache[i];
                    if (r.matches(sel) || r.querySelector(sel)) { hit = true; break; }
                }
            }
            else {
                let n = 0;
                for (const el of document.querySelectorAll(sel)) {
                    for (let i = 0; i < editorRootsCache.length; i++) {
                        if (editorRootsCache[i].contains(el)) { hit = true; break; }
                    }
                    if (hit || ++n >= LIMITS.touchChecks) break;
                }
            }
        }
        catch {}
        if (st.touchesEditor.size < LIMITS.analysis) st.touchesEditor.set(sel, hit);
        return hit;
    }

    function registerFace(name, lower, cat, defer) {
        if (!isCat(cat) || F.isReservedFamily(lower) || cfg.chosenLower.has(lower) || st.faces.has(lower) || page.lateNames.has(lower)) return false;
        if (defer && cat === "mono" && !cfg.baseKeys.has(lower) && !cfg.cachedCats.has(lower)) {
            if (page.lateNames.size < LIMITS.learnPerPage) {
                page.lateNames.set(lower, name);
                page.learnQueue.add(name);
            }
            return false;
        }
        if (st.faces.size >= LIMITS.faces) return false;
        st.faces.set(lower, { name, cat });
        st.siteFontsDirty = true;
        if (st.jsFaces.size) st.syncJs = true;
        return true;
    }

    function registerNames(a, defer) {
        let added = false;
        for (const n of a.names) added = registerFace(n.name, n.lower, n.cat, defer) || added;
        return added;
    }

    const hasMonoFont = a => a.cat === "mono" || a.names.some(n => n.cat === "mono");
    const hasUnregisteredMono = a => a.names.some(n => n.cat === "mono" && !cfg.chosenLower.has(n.lower) && !st.faces.has(n.lower) && !page.lateNames.has(n.lower));

    // -----------------------------------------------------------------------------------------------------------------
    // CSSOM & open shadow DOM scanning
    // -----------------------------------------------------------------------------------------------------------------

    const isRule = (rule, ctor, id) => ctor ? rule instanceof ctor : rule.type === id;

    function overrideCustomProps(style, sel) {
        if (!style.length || !safeSelector(sel) || st.vars.length >= LIMITS.vars) return;

        const limit = Math.min(style.length, LIMITS.propsPerRule);
        let decls = "";

        for (let i = 0; i < limit; i++) {
            const prop = style[i];
            if (prop.charCodeAt(0) !== 45 || prop.charCodeAt(1) !== 45 || !SAFE_VAR_PROP.test(prop)) continue;
            const value = style.getPropertyValue(prop).trim();
            if (!value || value.length > 500 || value.includes("(") || !F.looksLikeFontStack(value, prop)) continue;

            const a = analyze(value);
            if (!overridable(a)) continue;
            const defer = st.initialDone && hasMonoFont(a) && hasEditor();
            registerNames(a, defer);
            if (!defer) decls += `${prop}:${familyOf(a.cat)}!important;`;
        }
        if (decls && (!sel.includes(":host") || !/^:host\b|^:(?:where|is)\(\s*:host\b/i.test(sel))) st.vars.push(`${sel}{${decls}}`);
    }

    function addVarSel(sel) {
        if (!safeSelector(sel)) return;
        if (st.varSels.size < 200) {
            if (!st.varSels.has(sel)) {
                st.varSels.add(sel);
                st.pendingVarSels.add(sel);
                if (st.sampled.size) st.newVarSels.add(sel);
            }
        }
        else st.varSelsOverflow = true;
    }

    function resolveRuleSel(rule, parentSel) {
        const sel = rule.selectorText;
        return parentSel && sel && sel.includes("&") && sel.length + parentSel.length < LIMITS.selectorLen
            ? sel.replaceAll("&", `:is(${parentSel})`)
            : sel;
    }

    function onStyleRule(rule, parentSel) {
        const sm = rule.styleMap;
        if (sm && !sm.has("font-family")) {
            const sel = resolveRuleSel(rule, parentSel);
            if (isVarScope(sel)) {
                const style = rule.style;
                if (style.length) overrideCustomProps(style, sel);
            }
            return sel || "";
        }

        const style = rule.style;
        const ff = style.fontFamily;
        const f = ff ? "" : style.font;
        if (!sm && !ff && !style.length && (!f || !f.includes("var("))) return "";

        const sel = resolveRuleSel(rule, parentSel);
        if (ff) {
            if (ff.includes("var(")) addVarSel(sel);
            const a = analyze(ff);
            if (a) {
                const defer = hasUnregisteredMono(a) && hasEditor() && (st.initialDone || ruleTouchesEditor(sel));
                registerNames(a, defer);

                const mirror = overridable(a) && safeSelector(sel) && sel[0] !== "*" && !sel.includes("&") &&
                    (a.cat === "mono" || !a.names.length || a.firstGeneric) && st.sel[a.cat].size < LIMITS.selPerCat;
                if (mirror) {
                    const safe = F.dropSweeps(sel);
                    if (safe) st.sel[a.cat].add(safe);
                }
            }
        }
        else if ((f && f.includes("var(")) ||
            (!f && (sm || (style.length >= 12 && typeof style.cssText === "string" && style.cssText.includes("font-family:"))))) {
            addVarSel(sel);
        }

        if (style.length && isVarScope(sel)) overrideCustomProps(style, sel);
        return sel || "";
    }

    function snapshotScanMarks() {
        return st.faces.size + st.pageFaces.size + st.faceRules.length +
            st.vars.length + st.pendingVarSels.size +
            st.sel.sans.size + st.sel.serif.size + st.sel.mono.size +
            (st.syncJs ? 1 : 0) + (st.hasUnreadable ? 1 : 0) + (st.varSelsOverflow ? 1 : 0);
    }

    function pushSheetFrame(sheet, depth) {
        if (!sheet || ourSheets.has(sheet) || st.unreadable.has(sheet) || st.scanSeen.has(sheet)) return;
        if (st.scanSheets >= LIMITS.sheetsPerScan) return;
        st.scanSeen.add(sheet);
        st.scanQueue.push({ list: null, idx: 0, parent: sheet, sheet, depth, parentSel: "" });
    }

    function enqueueList(list) {
        if (!list || !list.length) return;
        for (let i = list.length - 1; i >= 0; i--) pushSheetFrame(list[i], 0);
    }

    function enqueueLists(root) {
        if (!root) return;
        if (!st.scanSeen) st.scanSeen = new WeakSet();
        enqueueList(root.adoptedStyleSheets);
        enqueueList(root.styleSheets);
    }

    function stepScan(sliceEnd, yieldOnInput) {
        const q = st.scanQueue;
        if (!q.length) return false;
        const marks = snapshotScanMarks();
        let steps = 0;

        while (q.length && st.scanRules < LIMITS.rulesPerScan) {
            if (steps > 0 && (steps & 31) === 0 && (performance.now() >= sliceEnd || (yieldOnInput && isInputPending()))) break;
            const fr = q[q.length - 1];

            if (!fr.list) {
                const sheet = fr.sheet;
                if (st.scanSheets >= LIMITS.sheetsPerScan) { q.pop(); continue; }
                st.scanSheets++;
                let rules;
                try { rules = sheet.cssRules; }
                catch (e) {
                    if (e && e.name === "SecurityError") { st.unreadable.add(sheet); st.hasUnreadable = true; }
                    q.pop();
                    continue;
                }
                const start = st.processed.get(sheet) || 0;
                if (!rules || (st.processed.has(sheet) && rules.length === start)) { q.pop(); continue; }
                fr.list = rules;
                fr.idx = start;
            }

            const rules = fr.list;
            if (fr.idx >= rules.length) {
                if (fr.sheet) st.processed.set(fr.sheet, fr.idx);
                q.pop();
                continue;
            }

            const rule = rules[fr.idx++];
            st.scanRules++;
            steps++;

            if (isRule(rule, CStyle, 1)) {
                let resolved = onStyleRule(rule, fr.parentSel);
                let nested = null;
                if (fr.depth < 6) { try { nested = rule.cssRules; } catch {} }
                if (nested && nested.length) {
                    if (!resolved) resolved = resolveRuleSel(rule, fr.parentSel);
                    const nextParent = safeSelector(resolved) && !resolved.includes("&") ? resolved : "";
                    q.push({ list: nested, idx: 0, parent: rule, sheet: null, depth: fr.depth + 1, parentSel: nextParent });
                }
            }
            else if (isRule(rule, CFace, 5)) {
                if (st.faceRules.length < LIMITS.faceRules) st.faceRules.push({ rule, parent: fr.parent, index: fr.idx - 1 });
            }
            else if (isRule(rule, CImport, 3)) {
                if (rule.styleSheet && fr.depth < 4) pushSheetFrame(rule.styleSheet, fr.depth + 1);
            }
            else if (fr.depth < 6 && !isRule(rule, CKey, 7)) {
                let nested = null;
                try { nested = rule.cssRules; } catch {}
                if (nested && nested.length) {
                    q.push({ list: nested, idx: 0, parent: rule, sheet: null, depth: fr.depth + 1, parentSel: fr.parentSel });
                }
            }
        }

        if (st.scanRules >= LIMITS.rulesPerScan && q.length) {
            for (let i = 0; i < q.length; i++) {
                const fr = q[i];
                if (fr.sheet && fr.list) st.processed.set(fr.sheet, fr.idx);
            }
            q.length = 0;
        }
        if (!q.length) {
            st.scanSeen = null;
            st.scanRules = 0;
            st.scanSheets = 0;
        }
        return snapshotScanMarks() !== marks;
    }

    function scanShadowRoot(sr) {
        if (!sr || st.scannedRoots.has(sr)) return false;
        st.scannedRoots.add(sr);
        enqueueLists(sr);
        const changed = stepScan(performance.now() + 4, false);
        if (st.scanQueue.length) {
            st.scanDelta = st.scanDelta || changed;
            scheduleCssomStream();
        }
        return changed;
    }

    function deleteFontFaces() {
        const len = st.faceRules.length;
        if (!len) return;
        let byParent = null, kept = null;
        for (let i = 0; i < len; i++) {
            const entry = st.faceRules[i];
            let family;
            try { family = norm(unquote(entry.rule.style.getPropertyValue("font-family"))); }
            catch { if (kept) kept.push(entry); continue; }
            if (family && !st.webFaces.has(family)) { st.webFaces.add(family); st.siteFontsDirty = true; }
            if (!st.faces.has(family) && !cfg.baseKeys.has(family) && !cfg.cachedCats.has(family)) {
                if (kept) kept.push(entry);
                continue;
            }
            if (!kept) kept = i ? st.faceRules.slice(0, i) : [];
            if (!byParent) byParent = new Map();
            let targets = byParent.get(entry.parent);
            if (!targets) byParent.set(entry.parent, (targets = []));
            targets.push(entry);
        }
        if (!byParent) return;
        st.faceRules = kept;

        for (const [parent, entries] of byParent) {
            try {
                const rules = parent.cssRules;
                let count = st.processed.get(parent);
                entries.sort((a, b) => (b.index || 0) - (a.index || 0));
                for (let e = 0; e < entries.length; e++) {
                    const entry = entries[e];
                    let i = entry.index;
                    if (i === undefined || rules[i] !== entry.rule) {
                        i = -1;
                        for (let r = rules.length - 1; r >= 0; r--) {
                            if (rules[r] === entry.rule) { i = r; break; }
                        }
                        if (i < 0) continue;
                    }
                    let cssText = "", family = "";
                    try { cssText = rules[i].cssText || ""; } catch {}
                    try { family = norm(unquote(rules[i].style.getPropertyValue("font-family"))); } catch {}
                    parent.deleteRule(i);
                    if (cssText && page.deletedFaces.length < LIMITS.faceRules) {
                        page.deletedFaces.push({ parent, family, cssText });
                    }
                    if (count !== undefined && i < count) count--;
                    for (let q = 0; q < st.scanQueue.length; q++) {
                        const fr = st.scanQueue[q];
                        if (fr.parent === parent && i < fr.idx) fr.idx--;
                    }
                }
                if (count !== undefined) st.processed.set(parent, count);
            }
            catch {}
        }
        if (document.fonts && st && st.fontCount >= 0) st.fontCount = document.fonts.size;
    }

    function restoreDeletedFaces(shouldRestore) {
        if (!page.deletedFaces.length) return false;
        let changed = false;
        const kept = [];
        for (let i = 0; i < page.deletedFaces.length; i++) {
            const entry = page.deletedFaces[i];
            if (!shouldRestore(entry)) { kept.push(entry); continue; }
            try {
                const rules = entry.parent && entry.parent.cssRules;
                if (rules && typeof entry.parent.insertRule === "function") {
                    entry.parent.insertRule(entry.cssText, rules.length);
                    changed = true;
                }
            }
            catch {}
        }
        page.deletedFaces = kept;
        if (changed && document.fonts && st && st.fontCount >= 0) st.fontCount = document.fonts.size;
        return changed;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Programmatic document.fonts inspection & shadowing
    // -----------------------------------------------------------------------------------------------------------------

    // CSS-backed FontFaces return false on fonts.delete(f); JS-added ones return true and are immediately re-added.
    function isJsFontFace(f, fonts) {
        if (page.ourFaces.has(f)) return false;
        if (page.checkedJs.has(f)) return page.checkedJs.get(f);
        if (f.status === "loading" || typeof fonts.delete !== "function") return false;

        let isJs = false;
        try {
            isJs = fonts.delete(f);
            if (isJs && typeof fonts.add === "function") fonts.add(f);
        }
        catch { isJs = false; }
        page.checkedJs.set(f, isJs);
        return isJs;
    }

    function readPageFaces() {
        const fonts = document.fonts;
        if (!fonts || (!st.fontsDirty && fonts.size !== undefined && fonts.size === st.fontCount)) return false;

        st.fontsDirty = false;
        st.fontCount = fonts.size;
        let batch = null, changed = false, scanned = 0;

        fonts.forEach(f => {
            if (++scanned > LIMITS.pageFaces * 2 || page.ourFaces.has(f) || st.seenFaces.has(f) || f.status === "loading") return;
            st.seenFaces.add(f);
            (batch || (batch = [])).push(f);
        });
        if (!batch) return false;

        for (let i = 0; i < batch.length; i++) {
            const f = batch[i];
            const family = unquote(String(f.family || "")).slice(0, 200);
            const lower = norm(family);
            if (!lower) continue;
            if (!st.webFaces.has(lower)) { st.webFaces.add(lower); st.siteFontsDirty = true; }

            const weight = String(f.weight || "").slice(0, 40), style = String(f.style || "").slice(0, 40), stretch = String(f.stretch || "normal").slice(0, 40);
            const isJs = isJsFontFace(f, fonts);
            const isStd = F.isStdDesc(weight, style, stretch);

            if (isJs || !isStd) {
                const key = `${lower}|${weight}|${style}|${stretch}`;
                let desc = null;
                if (isJs) {
                    const shadows = st.ourJs.get(key);
                    if (shadows) {
                        for (let j = 0; j < shadows.length; j++) {
                            try { fonts.delete(shadows[j]); if (typeof fonts.add === "function") fonts.add(shadows[j]); } catch {}
                        }
                    }
                    else if (st.jsFaces.size < LIMITS.pageFaces && !st.jsFaces.has(key)) {
                        desc = { family, lower, weight, style, stretch };
                        st.jsFaces.set(key, desc);
                        st.syncJs = true;
                        changed = true;
                    }
                }
                if (!isStd && !st.faceKeys.has(key) && st.faceKeys.size < LIMITS.pageFaces * 2) {
                    st.faceKeys.add(key);
                    if (st.pageFaces.size < LIMITS.pageFaces) {
                        st.pageFaces.set(key, desc || { family, lower, weight, style, stretch });
                        st.siteFontsDirty = true;
                        changed = true;
                    }
                }
            }

            if (!cfg.chosenLower.has(lower) && !st.faces.has(lower) && !page.lateNames.has(lower) && !F.isReservedFamily(lower)) {
                const cat = F.classifyName(lower, cfg.matchers) || cfg.cachedCats.get(lower);
                if (registerFace(family, lower, cat, st.initialDone && hasEditor())) changed = true;
                else if (!cat && !st.checkedUnknownFaces.has(lower)) {
                    st.checkedUnknownFaces.add(lower);
                    st.needsResample = true;
                }
            }
        }
        return changed;
    }

    function clearJsFaces() {
        if (!st || !st.ourJs.size || !document.fonts || typeof document.fonts.delete !== "function") return;
        st.ourJs.forEach(list => list.forEach(jf => { try { document.fonts.delete(jf); } catch {} }));
        st.ourJs.clear();
    }

    function syncJsFaces() {
        if (!st.syncJs) return;
        st.syncJs = false;
        const fonts = document.fonts;
        if (!st.jsFaces.size || typeof FontFace !== "function" || !fonts || typeof fonts.add !== "function") return;

        let added = false;
        st.jsFaces.forEach((pf, key) => {
            if (st.ourJs.has(key) || cfg.chosenLower.has(pf.lower) || page.lateNames.has(pf.lower)) return;
            const known = st.faces.get(pf.lower);
            const cat = known ? known.cat : (cfg.matchers.manual.get(pf.lower) || cfg.cachedCats.get(pf.lower));
            if (!isCat(cat)) return;

            const created = [];
            for (const s of F.jsFontFaceSpecs(pf.family, cat, cfg.fonts[cat].name, cfg.monoScale, pf)) {
                try {
                    const jf = new FontFace(s.family, s.source, s.descriptors);
                    page.ourFaces.add(jf);
                    fonts.add(jf);
                    created.push(jf);
                    added = true;
                }
                catch {}
            }
            if (created.length) st.ourJs.set(key, created);
        });
        if (added) st.fontCount = fonts.size;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // CSS generation
    // -----------------------------------------------------------------------------------------------------------------

    function faceCss(name, cat) {
        const key = `${name}|${cat}`;
        if (!st.faceCss.has(key)) st.faceCss.set(key, F.fontFaceCss(name, cat, cfg.fonts[cat].name, cfg.monoScale));
        return st.faceCss.get(key);
    }

    function buildBaseCss() {
        const out = [];
        for (let i = 0; i < cfg.hintNames.length; i++) out.push(faceCss(cfg.hintNames[i], "mono"));
        for (let i = 0; i < cfg.siteFaces.length; i++) {
            const f = cfg.siteFaces[i];
            if (f.weight) {
                const css = F.fontFaceExtraCss(f.name, f.cat, cfg.fonts[f.cat].name, cfg.monoScale, f);
                if (css) out.push(css);
            }
            else out.push(faceCss(f.name, f.cat));
        }
        out.push(wrap(F.monoDefaultsCss(cfg)));
        if (cfg.protectSel) {
            out.push("@keyframes rme-seen{from{outline-offset:0}to{outline-offset:0}}", `${F.EDITOR_PROXY}{animation:rme-seen .001s}`);
        }
        return out.join("\n");
    }

    function buildSiteCss() {
        const out = [];
        st.faces.forEach((f, lower) => {
            if (!cfg.baseKeys.has(lower)) out.push(faceCss(f.name, f.cat));
        });

        st.pageFaces.forEach((pf, key) => {
            if (cfg.baseKeys.has(key)) return;
            const known = st.faces.get(pf.lower);
            const cat = known ? known.cat : (cfg.matchers.manual.get(pf.lower) || cfg.cachedCats.get(pf.lower));
            const variants = isCat(cat) && !cfg.chosenLower.has(pf.lower) && F.fontFaceVariants(cat, cfg.fonts[cat].name, cfg.monoScale, pf);
            if (!variants) return;
            const fam = F.cssQuote(pf.family);
            const addKeys = !pf._keysDone;
            pf._keysDone = true;
            for (let i = 0; i < variants.length; i++) {
                const v = variants[i];
                if (addKeys) st.faceKeys.add(`${pf.lower}|${v.weight}|${v.style}|${v.stretch}`);
                out.push(F.faceRule(fam, v.weight, v.style, v.stretch, v.src, v.scalePct));
            }
        });

        for (let i = 0; i < CATS.length; i++) {
            const cat = CATS[i];
            if (!st.sel[cat].size) continue;
            let selectors = "";
            st.sel[cat].forEach(s => { selectors = selectors ? `${selectors},${s}` : s; });
            out.push(wrap(cat === "mono" ? F.monoRule(selectors, cfg) : `${selectors}{font-family:${familyOf(cat)}!important}`));
        }
        for (let i = 0; i < st.vars.length; i++) out.push(st.vars[i]);

        if (!st.bodyChecked && canLockBodyCat()) {
            st.bodyChecked = true;
            const a = analyze(computedFamily(document.body));
            if (a && isCat(a.cat)) {
                const first = a.names.length ? a.names[0].lower : "";
                const covered = a.firstGeneric || (first && (st.faces.has(first) || cfg.baseKeys.has(first) || cfg.chosenLower.has(first)));
                if (!covered) st.bodyCat = a.cat;
            }
        }
        if (st.bodyCat) out.push(`html,body{font-family:${familyOf(st.bodyCat)}!important}`);
        return out.join("\n");
    }

    function rebuild() {
        const css = buildSiteCss();
        const sig = cssSig(css);
        if (sig !== st.lastCssSig) {
            st.lastCssSig = sig;
            if (st.faces.size || st.pageFaces.size) trackOwnFaces(() => { siteSink.set(css); attach(); });
            else { siteSink.set(css); attach(); }
        }
        else attach();
        syncJsFaces();
    }

    function commit() {
        readPageFaces();
        rebuild();
        deleteFontFaces();
        flushSiteFonts();
    }

    // -----------------------------------------------------------------------------------------------------------------
    // DOM sampling, editor learning & textarea mirror syncing
    // -----------------------------------------------------------------------------------------------------------------

    function nextElement(cursor) {
        while (cursor.walker || cursor.stack.length) {
            if (!cursor.walker) cursor.walker = document.createTreeWalker(cursor.stack.pop(), 1);
            const tw = cursor.walker;
            let el = tw.nextNode();
            while (el && SKIP_SUBTREE.has(el.localName)) {
                let n = tw.nextSibling();
                while (!n && tw.parentNode()) n = tw.nextSibling();
                el = n;
            }
            if (el) {
                if (el.shadowRoot) cursor.stack.push(el.shadowRoot);
                return el;
            }
            cursor.walker = null;
        }
        return null;
    }

    function walkElements(root, limit, fn) {
        const cursor = { stack: [root], walker: null };
        for (let n = 0, el; n < limit && (el = nextElement(cursor)); n++) fn(el);
    }

    let _h1 = 0, _h2 = 0;
    function mixHash(s, cap = 512) {
        const n = s.length < cap ? s.length : cap;
        let h1 = Math.imul(_h1 ^ s.length, 0x01000193);
        let h2 = Math.imul(_h2 ^ s.length, 0x01000193);
        for (let i = 0; i < n; i++) {
            const c = s.charCodeAt(i);
            h1 = Math.imul(h1 ^ c, 0x01000193);
            h2 = Math.imul(h2 ^ c, 0x85ebca6b);
        }
        _h1 = h1;
        _h2 = h2;
    }

    function cssSig(css) {
        _h1 = 0x811c9dc5;
        _h2 = 0x9e3779b9;
        mixHash(css, css.length);
        return `${css.length}:${(_h1 >>> 0) * 2097152 + (_h2 >>> 11)}`;
    }

    function elemHash(el, extra = "", stl = el.getAttribute("style") || "") {
        _h1 = 0x811c9dc5;
        _h2 = 0x9e3779b9;
        mixHash(el.nodeName);
        const cls = typeof el.className === "string" ? el.className : (el.getAttribute("class") || "");
        if (cls) mixHash(cls);
        if (stl) mixHash(stl);
        if (extra) mixHash(extra);
        return (_h1 >>> 0) * 2097152 + (_h2 >>> 11);
    }

    function registerComputed(ff, el, editorState) {
        const a = ff && analyze(ff);
        if (!a) return false;
        const defer = editorState === null ? (hasUnregisteredMono(a) && inEditor(el)) : editorState;
        return registerNames(a, defer);
    }

    function claimSample(el, stl, bypassCache) {
        if (st.sampled.size >= LIMITS.sampled || SKIP_SUBTREE.has(el.localName) || el.namespaceURI === "http://www.w3.org/2000/svg") return false;
        const key = elemHash(el, el.parentElement ? el.parentElement.nodeName : "", stl);
        if (!bypassCache && st.sampled.has(key)) return false;
        st.sampled.add(key);
        return true;
    }

    function sampleElement(el, editorState, bypassCache = false, selector = null) {
        if (!claimSample(el, el.getAttribute("style") || "", bypassCache)) return false;
        const a = analyze(computedFamily(el));
        if (!a) return false;
        const defer = editorState === null ? (hasUnregisteredMono(a) && inEditor(el)) : editorState;
        let added = registerNames(a, defer);
        if (selector && !defer && overridable(a) && safeSelector(selector) && st.sel[a.cat].size < LIMITS.selPerCat &&
            (a.cat === "mono" || !a.names.length || a.firstGeneric)) {
            const safe = F.dropSweeps(selector);
            if (safe && !st.sel[a.cat].has(safe)) {
                st.sel[a.cat].add(safe);
                added = true;
            }
        }
        return added;
    }

    function clearRemeasureTimers() {
        if (page.remeasureTimer) { clearTimeout(page.remeasureTimer); page.remeasureTimer = 0; }
        if (page.remeasureRaf && typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(page.remeasureRaf);
            page.remeasureRaf = 0;
        }
    }

    function requestRemeasure(probeOnly, done) {
        let settled = false, timer = 0;
        const finish = res => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            const valid = res && typeof res.remeasured === "number" && typeof res.unmeasured === "number" ? res : null;
            done(valid);
        };
        try {
            const ret = chrome.runtime.sendMessage({ type: "rme:remeasureEditors", probeOnly: Boolean(probeOnly) }, res => {
                try { void chrome.runtime.lastError; } catch {}
                finish(res);
            });
            if (ret && typeof ret.then === "function") ret.then(finish, () => finish(null));
        }
        catch { finish(null); }
        if (!settled) timer = setTimeout(() => finish(null), 250);
    }

    function scheduleEditorRemeasure() {
        if (!cfg || page.remeasureTimer || page.remeasureRaf) return;
        page.pendingRemeasure = false;
        const exec = () => {
            clearRemeasureTimers();
            if (!cfg) return;
            requestRemeasure(false, res => {
                if (!cfg || !res) return;
                const canLive = res.remeasured > 0 && res.unmeasured === 0;
                if (page.editorCanRemeasure !== canLive) {
                    page.editorCanRemeasure = canLive;
                    if (st) st.lastReport = null;
                }
            });
        };
        if (typeof requestAnimationFrame === "function" && !document.hidden) {
            page.remeasureTimer = setTimeout(exec, 64);
            page.remeasureRaf = requestAnimationFrame(exec);
        }
        else {
            page.remeasureTimer = setTimeout(exec, 16);
        }
    }

    function flushLearn(silent = false) {
        if (!page.learnQueue.size) return;
        const names = [...page.learnQueue].slice(0, LIMITS.learnPerPage);
        page.learnQueue.clear();
        try {
            const msg = { type: "rme:learn", host: location.hostname, names };
            if (silent) msg.silent = true;
            Promise.resolve(chrome.runtime.sendMessage(msg)).catch(() => {});
        }
        catch {}
    }

    function settleLearn() {
        if (!page.learnQueue.size) {
            if (page.pendingRemeasure && cfg && st) scheduleEditorRemeasure();
            return;
        }
        if (page.learnSettling) { page.learnSettleAgain = true; return; }
        page.learnSettling = true;
        const ownerCfg = cfg, ownerSt = st;

        requestRemeasure(true, res => {
            page.learnSettling = false;
            const retry = page.learnSettleAgain;
            page.learnSettleAgain = false;
            if (!cfg || cfg !== ownerCfg || st !== ownerSt) return;

            const canLive = Boolean(res && res.remeasured > 0 && res.unmeasured === 0);
            if (res) page.editorCanRemeasure = canLive;
            else if (page.editorCanRemeasure === null) page.editorCanRemeasure = false;

            if (!canLive) {
                flushLearn(false);
                if (page.pendingRemeasure) scheduleEditorRemeasure();
                if (retry && page.learnQueue.size) settleLearn();
                return;
            }

            const names = [...page.learnQueue].slice(0, LIMITS.learnPerPage);
            let promoted = false;
            for (let i = 0; i < names.length; i++) {
                const name = names[i], lower = norm(name);
                page.lateNames.delete(lower);
                if (registerFace(name, lower, "mono", false)) promoted = true;
            }
            flushLearn(true);
            page.pendingRemeasure = true;
            if (st) st.lastReport = null;
            if (promoted) commit();
            scheduleEditorRemeasure();
            if (retry && page.learnQueue.size) settleLearn();
        });
    }

    function flushSiteFonts() {
        if (!cfg || !st || !st.siteFontsDirty || st.cachedSiteKeys.size >= F.SITE_CACHE_LIMITS.names) return;
        st.siteFontsDirty = false;
        const out = [];
        st.faces.forEach((f, lower) => {
            if (!st.webFaces.has(lower) || out.length >= F.SITE_CACHE_LIMITS.names || cfg.baseKeys.has(lower) || st.cachedSiteKeys.has(lower)) return;
            st.cachedSiteKeys.add(lower);
            out.push([f.name, f.cat]);
        });
        st.pageFaces.forEach((pf, key) => {
            if (out.length >= F.SITE_CACHE_LIMITS.names || cfg.baseKeys.has(key) || st.cachedSiteKeys.has(key)) return;
            if (cfg.chosenLower.has(pf.lower) || page.lateNames.has(pf.lower)) return;
            const known = st.faces.get(pf.lower);
            const cat = known ? known.cat : (cfg.matchers.manual.get(pf.lower) || cfg.cachedCats.get(pf.lower));
            if (!isCat(cat)) return;
            st.cachedSiteKeys.add(key);
            out.push([pf.family, cat, pf.weight, pf.style, pf.stretch]);
        });
        if (!out.length) return;
        try { Promise.resolve(chrome.runtime.sendMessage({ type: "rme:cacheFonts", host: location.hostname, entries: out })).catch(() => {}); }
        catch {}
    }

    function onEditorSeen(e) {
        if (e.animationName !== "rme-seen" || !cfg || !cfg.protectSel) return;
        const target = e.target;
        if (!target || target.nodeType !== 1 || page.lateEditorScans >= LIMITS.lateEditors) return;

        let valid = false;
        try { valid = target.matches(F.EDITOR_PROXY) || inEditor(target); } catch {}
        if (!valid || page.seenEditors.has(target)) return;
        page.seenEditors.add(target);

        let root = target;
        for (let i = 0; i < 2 && root.parentElement && root.parentElement !== document.body && root.parentElement !== document.documentElement; i++) {
            root = root.parentElement;
        }
        if (page.seenEditors.has(root)) return;
        page.seenEditors.add(root);
        page.lateEditorScans++;

        let added = false;
        page.hadEditors = true;
        walkElements(root, 2000, el => {
            if (el.shadowRoot && scanShadowRoot(el.shadowRoot)) added = true;
            if (sampleElement(el, true)) added = true;
        });
        if (added) commit();
        settleLearn();
    }

    const nextFast = typeof MessageChannel === "function"
        ? (() => {
            const ch = new MessageChannel();
            const q = [];
            if (typeof ch.port1.unref === "function") ch.port1.unref();
            if (typeof ch.port2.unref === "function") ch.port2.unref();
            ch.port1.onmessage = () => { const fn = q.shift(); if (fn) fn(); };
            return fn => { q.push(fn); ch.port2.postMessage(null); };
        })()
        : fn => setTimeout(fn, 0);
    const isInputPending = typeof navigator === "object" && navigator.scheduling && typeof navigator.scheduling.isInputPending === "function"
        ? () => navigator.scheduling.isInputPending()
        : () => false;

    function sampleVarSlice(queue, pos, editorState, sliceEnd) {
        while (pos.i < queue.length && st.sampled.size < LIMITS.sampled) {
            if (pos.j === 0) {
                if (pos.steps > 0 && (isInputPending() || performance.now() >= sliceEnd)) return false;
                const end = Math.min(pos.i + 8, queue.length);
                pos.end = end;
                pos.steps++;
                if (end - pos.i > 1) {
                    let joined = queue[pos.i];
                    for (let k = pos.i + 1; k < end; k++) joined += "," + queue[k];
                    let hit = true;
                    try { hit = Boolean(document.querySelector(joined)); } catch {}
                    if (!hit) { pos.i = end; continue; }
                }
                pos.j = pos.i;
            }
            while (pos.j < pos.end && st.sampled.size < LIMITS.sampled) {
                if (pos.steps > 0 && (isInputPending() || performance.now() >= sliceEnd)) return false;
                const sel = queue[pos.j++];
                const fresh = st.newVarSels.has(sel);
                pos.steps++;
                try {
                    const list = document.querySelectorAll(sel);
                    for (let k = 0, lim = Math.min(list.length, 16); k < lim && st.sampled.size < LIMITS.sampled; k++) {
                        if (sampleElement(list[k], editorState, fresh, sel)) pos.added = true;
                    }
                }
                catch {}
            }
            pos.i = pos.end;
            pos.j = 0;
        }
        st.newVarSels.clear();
        return true;
    }

    function sample(varsOnly = false) {
        const ownerSt = st;
        if (!ownerSt) return;
        if (ownerSt.sampling) {
            ownerSt.sampleAgain = true;
            if (!varsOnly) ownerSt.sampleAgainFull = true;
            return;
        }
        if (!document.body || ownerSt.sampled.size >= LIMITS.sampled) return;

        const varQueue = ownerSt.pendingVarSels.size ? [...ownerSt.pendingVarSels] : null;
        if (varQueue) ownerSt.pendingVarSels.clear();
        if (varsOnly && !varQueue && !ownerSt.needsResample) return;

        ownerSt.sampling = true;
        ownerSt.sampledOnce = true;

        const cursor = { stack: [document.body], walker: null };
        const varPos = { i: 0, j: 0, end: 0, steps: 0, added: false };
        let varsDone = !varQueue, visited = varsOnly && !ownerSt.needsResample ? LIMITS.sampleDom : 0, added = false;

        const finish = () => {
            if (st !== ownerSt) return;
            ownerSt.sampling = false;
            if (!varsOnly) ownerSt.needsResample = false;
            if (added) commit();
            settleLearn();
            flushSiteFonts();
            if (ownerSt.sampleAgain) {
                const fullAgain = ownerSt.sampleAgainFull;
                ownerSt.sampleAgain = ownerSt.sampleAgainFull = false;
                sample(!fullAgain);
            }
        };

        const chunk = () => {
            if (!cfg || st !== ownerSt) return;
            resetEditorCaches();
            const editorState = hasEditor() ? null : false;
            const sliceEnd = performance.now() + 8;

            if (!varsDone) {
                varPos.steps = 0;
                const done = sampleVarSlice(varQueue, varPos, editorState, sliceEnd);
                if (varPos.added) added = true;
                if (!done) { nextFast(chunk); return; }
                varsDone = true;
                if (varPos.steps > 0 && (isInputPending() || performance.now() >= sliceEnd)) {
                    if (added) { added = false; commit(); }
                    nextFast(chunk);
                    return;
                }
            }

            const full = ownerSt.hasUnreadable || ownerSt.needsResample || ownerSt.varSelsOverflow;
            let step = 0;

            while (visited < LIMITS.sampleDom && ownerSt.sampled.size < LIMITS.sampled) {
                if ((step & 15) === 0 && step > 0 && (isInputPending() || performance.now() >= sliceEnd || step >= LIMITS.chunk)) {
                    nextFast(chunk);
                    return;
                }
                const el = nextElement(cursor);
                if (!el) break;
                visited++;
                step++;
                if (el.shadowRoot && scanShadowRoot(el.shadowRoot)) added = true;
                const stl = el.getAttribute("style") || "";
                if (stl.includes("font")) {
                    const stInline = el.style;
                    const iff = stInline && stInline.fontFamily;
                    if (iff || (stInline && stInline.font)) {
                        if (claimSample(el, stl, false)) {
                            const ff = !full && iff && !iff.includes("var(") ? iff : computedFamily(el);
                            if (registerComputed(ff, el, editorState)) added = true;
                        }
                        continue;
                    }
                }
                if (full && hasDirectText(el) && claimSample(el, stl, false) && registerComputed(computedFamily(el), el, editorState)) {
                    added = true;
                }
            }

            if (added && (isInputPending() || performance.now() >= sliceEnd - 2)) {
                nextFast(() => { if (cfg && st === ownerSt) finish(); else ownerSt.sampling = false; });
                return;
            }
            finish();
        };
        nextFast(chunk);
    }

    const clearTextareaMirrors = () => {
        try { document.querySelectorAll("[data-rme-mirror]").forEach(el => el.removeAttribute("data-rme-mirror")); } catch {}
    };

    function isMirrorOverlay(el, ta, tr) {
        if (el === ta || el.contains(ta) || el.hasAttribute("data-rme-mirror")) return false;
        if (/^(BUTTON|INPUT|SELECT|SVG)$/.test(el.nodeName)) return false;

        const explicit = el.hasAttribute("animating-caret") || (el.hasAttribute("data-before") && el.hasAttribute("data-after"));
        const passThrough = el.getAttribute("aria-hidden") === "true" || getComputedStyle(el).pointerEvents === "none";
        if (!explicit && !passThrough) return false;

        let er;
        try { er = el.getBoundingClientRect(); } catch { return false; }
        if (Math.abs(er.left - tr.left) > 10 || Math.abs(er.top - tr.top) > 10 ||
            Math.abs(er.width - tr.width) > 24 || Math.abs(er.height - tr.height) > 24) return false;

        return explicit || (!el.querySelector("svg,button,input,select") && PRE_WS.test(getComputedStyle(el).whiteSpace));
    }

    function syncTextareaMirrors(onlyTa) {
        if (!cfg || !cfg.settings.mono.textarea || !document.body) return;
        let list;
        if (onlyTa) list = [onlyTa];
        else { try { list = document.querySelectorAll("textarea"); } catch { return; } }

        for (let i = 0; i < Math.min(list.length, 20); i++) {
            const ta = list[i];
            if (!ta || ta.nodeType !== 1 || inEditor(ta)) continue;
            let tr;
            try { tr = ta.getBoundingClientRect(); } catch { continue; }
            if (!tr || tr.width < 40 || tr.height < 16) continue;

            let scope = ta.parentElement;
            for (let depth = 0; depth < 2 && scope && scope !== document.body && scope !== document.documentElement; depth++, scope = scope.parentElement) {
                for (let child = scope.firstElementChild; child; child = child.nextElementSibling) {
                    if (isMirrorOverlay(child, ta, tr)) child.setAttribute("data-rme-mirror", "");
                }
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Scheduling, lifecycle & popup report
    // -----------------------------------------------------------------------------------------------------------------

    function schedule(delay) {
        if (!cfg || st.timer) return;
        const now = Date.now();
        if (now - st.winStart > 2000) { st.winStart = now; st.winCount = 0; }
        if (document.readyState === "complete" && st.winCount >= 15) delay = Math.max(delay, 500);
        st.timer = setTimeout(() => { st.timer = 0; run(); }, delay);
    }

    function hasPendingSheets() {
        try {
            for (const el of document.querySelectorAll('link[rel~="stylesheet" i]')) {
                if (!el.sheet && !el.disabled && (el.getAttribute("href") || "").trim()) return true;
            }
        }
        catch {}
        return false;
    }

    function canLockBodyCat() {
        return Boolean(document.body) && document.readyState !== "loading" && !st.scanQueue.length && !hasPendingSheets();
    }

    function applyScanResults(changed, forceRebuild) {
        resetEditorCaches();
        if (forceRebuild && cfg.settings.mono.textarea) syncTextareaMirrors();
        if (changed || forceRebuild || st.syncJs) rebuild();
        if (changed && st.faceRules.length) deleteFontFaces();
        settleLearn();
        if (changed) flushSiteFonts();
    }

    function finishCssomStream(ownerSt, scanDelta) {
        const faceDelta = readPageFaces();
        applyScanResults(Boolean(scanDelta || faceDelta), !ownerSt.lastCssSig || (!ownerSt.bodyChecked && canLockBodyCat()));
        const needFull = !ownerSt.sampledOnce || ownerSt.needsResample;
        if (needFull || ownerSt.pendingVarSels.size) sample(!needFull);
        else flushSiteFonts();
    }

    function scheduleCssomStream() {
        const ownerSt = st;
        if (!cfg || !ownerSt || ownerSt.scanStreaming || !ownerSt.scanQueue.length) return;
        ownerSt.scanStreaming = true;
        nextFast(() => {
            if (!cfg || st !== ownerSt) return;
            ownerSt.scanStreaming = false;
            const delta = stepScan(performance.now() + 12, true);
            ownerSt.scanDelta = ownerSt.scanDelta || delta;
            if (ownerSt.scanQueue.length) {
                scheduleCssomStream();
                return;
            }
            const changed = ownerSt.scanDelta;
            ownerSt.scanDelta = false;
            finishCssomStream(ownerSt, changed);
        });
    }

    function run() {
        if (!cfg) return;
        st.winCount++;
        if (st.scanStreaming) { enqueueLists(document); return; }
        resetEditorCaches();
        enqueueLists(document);
        const scanDelta = stepScan(performance.now() + 12, false);
        st.scanDelta = st.scanDelta || scanDelta;
        if (st.scanQueue.length) {
            if (!st.lastCssSig) {
                const first = st.scanDelta | readPageFaces();
                st.scanDelta = false;
                applyScanResults(first, true);
            }
            if (document.body) st.initialDone = true;
            scheduleCssomStream();
            return;
        }
        const changed = st.scanDelta | readPageFaces();
        st.scanDelta = false;
        applyScanResults(changed, !st.lastCssSig || (!st.bodyChecked && canLockBodyCat()));
        if (changed || !st.sampledOnce || st.needsResample) {
            sample(false);
        }
        else flushSiteFonts();
        if (document.body) st.initialDone = true;
    }

    function listen() {
        if (page.listening) return;
        page.listening = true;

        let obsRootsBound = Boolean(document.head && document.body);
        const obs = new MutationObserver(muts => {
            const unlockedBody = !obsRootsBound && document.head && document.body;
            if (unlockedBody) {
                obs.disconnect();
                obs.observe(document.head, { childList: true });
                obs.observe(document.body, { childList: true });
                obsRootsBound = true;
            }
            for (const m of muts) {
                for (const n of m.addedNodes) {
                    if (n.nodeName === "STYLE" || isStyleLink(n)) {
                        if (document.body) schedule(document.readyState === "loading" ? 0 : 150);
                        return;
                    }
                }
            }
            if (unlockedBody && document.styleSheets && document.styleSheets.length) {
                schedule(document.readyState === "loading" ? 0 : 150);
            }
        });
        if (obsRootsBound) {
            obs.observe(document.head, { childList: true });
            obs.observe(document.body, { childList: true });
        }
        else {
            const obsRoot = document.documentElement || document;
            if (obsRoot) obs.observe(obsRoot, { childList: true, subtree: true });
        }

        const onReady = () => {
            if (!obsRootsBound && document.head) {
                obs.disconnect();
                obs.observe(document.head, { childList: true });
                if (document.body) obs.observe(document.body, { childList: true });
                obsRootsBound = Boolean(document.body);
            }
            schedule(0);
        };

        if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", onReady, { once: true });

        document.addEventListener("animationstart", onEditorSeen, true);
        document.addEventListener("focusin", e => {
            if (cfg && cfg.settings.mono.textarea && e.target && e.target.nodeName === "TEXTAREA") syncTextareaMirrors(e.target);
        }, true);
        document.addEventListener("load", e => {
            if (isStyleLink(e.target) && document.body) schedule(document.readyState === "loading" ? 0 : 16);
        }, true);
        if (document.fonts) document.fonts.addEventListener("loadingdone", () => { if (st) { st.fontsDirty = true; schedule(50); } });
        window.addEventListener("load", () => schedule(50), { once: true });

        let lastHref = location.href;
        const onSpaNav = () => {
            if (!cfg || !st || location.href === lastHref) return;
            lastHref = location.href;
            if (st.sampled.size >= LIMITS.sampled / 2) st.sampled.clear();
            st.needsResample = true;
            schedule(80);
        };
        if (self.navigation && typeof self.navigation.addEventListener === "function") {
            self.navigation.addEventListener("navigatesuccess", onSpaNav);
        }
        else {
            window.addEventListener("popstate", onSpaNav);
            window.addEventListener("hashchange", onSpaNav);
        }
    }

    function editorSelector(editors, textareaMono) {
        if (!editors.protect || matchesHosts(editors.offSites) || typeof CSSScopeRule === "undefined") return "";
        const sel = F.editorBoundary(editors.selectors.filter(F.validSelector), !textareaMono);
        return F.validSelector(sel) ? sel : "";
    }

    function turnOff(reason) {
        cfg = null;
        offReason = reason;
        if (st) clearTimeout(st.timer);
        clearRemeasureTimers();
        page.pendingRemeasure = false;
        page.lastEditorSig = "";
        page.editorCanRemeasure = null;
        resetEditorCaches();
        clearJsFaces();
        st = null;
        restoreDeletedFaces(() => true);
        clearTextareaMirrors();
        baseSink.set("");
        siteSink.set("");
        attach();
    }

    function configure(settings, bf, hints, siteFonts) {
        clearJsFaces();
        if (st) clearTimeout(st.timer);
        clearRemeasureTimers();
        resetEditorCaches();
        st = freshState();

        if (!settings.enabled) return turnOff("disabled");
        if (matchesHosts(settings.excludedSites)) return turnOff("excluded");
        offReason = "";
        if (!settings.mono.textarea) clearTextareaMirrors();

        const { fonts, monoSize, monoScale } = F.resolveFonts(settings, bf);
        const matchers = F.buildMatchers(settings);
        const chosenLower = new Set(CATS.map(c => norm(fonts[c].name)));

        restoreDeletedFaces(e =>
            F.classifyName(e.family, matchers) === "icon" ||
            chosenLower.has(e.family) ||
            (Boolean(page.prevManual) && page.prevManual.has(e.family) && !matchers.manual.has(e.family) && !F.classifyName(e.family, matchers))
        );
        page.prevManual = new Map(matchers.manual);

        const protectSel = editorSelector(settings.editors, settings.mono.textarea);
        const editorsOffSite = matchesHosts(settings.editors.offSites);
        if (!protectSel || editorsOffSite) {
            page.lateNames.clear();
            page.learnQueue.clear();
        }

        const host = location.hostname;
        const altHost = host && host.includes(".") && !/^\d[\d.]+$/.test(host) ? (host.startsWith("www.") ? host.slice(4) : `www.${host}`) : "";
        const hostHints = hints ? [
            ...(Object.hasOwn(hints, host) && Array.isArray(hints[host]) ? hints[host] : []),
            ...(altHost && Object.hasOwn(hints, altHost) && Array.isArray(hints[altHost]) ? hints[altHost] : [])
        ] : null;
        const hintNames = F.cleanNameList(hostHints).filter(n => !chosenLower.has(norm(n)) && !page.lateNames.has(norm(n)));
        const baseKeys = new Set(hintNames.map(norm));

        const siteFaces = [], cachedCats = new Map();
        const rawCached = siteFonts ? [
            ...(Object.hasOwn(siteFonts, host) ? F.cleanSiteFaces(siteFonts[host]) : []),
            ...(altHost && Object.hasOwn(siteFonts, altHost) ? F.cleanSiteFaces(siteFonts[altHost]) : [])
        ] : [];
        for (const item of rawCached) {
            const name = item[0], lower = norm(name);
            if (chosenLower.has(lower) || page.lateNames.has(lower)) continue;
            const currentClass = F.classifyName(lower, matchers);
            if (currentClass === "icon") continue;
            const cat = isCat(currentClass) ? currentClass : item[1];
            const key = item.length >= 5 ? `${lower}|${item[2]}|${item[3]}|${item[4]}` : lower;
            if (baseKeys.has(key)) continue;
            baseKeys.add(key);
            cachedCats.set(lower, cat);
            if (item.length >= 5) {
                const desc = { name, lower, cat, weight: item[2], style: item[3], stretch: item[4] };
                const variants = F.fontFaceVariants(cat, fonts[cat].name, monoScale, desc);
                if (variants) {
                    for (let i = 0; i < variants.length; i++) {
                        const vKey = `${lower}|${variants[i].weight}|${variants[i].style}|${variants[i].stretch}`;
                        baseKeys.add(vKey);
                        st.faceKeys.add(vKey);
                    }
                }
                siteFaces.push(desc);
            }
            else siteFaces.push({ name, lower, cat });
        }

        const editorRootSel = [...F.EDITOR_ROOTS, ...settings.editors.selectors.filter(F.validSelector)].join(",");
        if (!page.hadEditors && editorRootSel) {
            try { if (document.querySelector(editorRootSel)) page.hadEditors = true; } catch {}
        }
        const editorSig = `${fonts.sans.name}|${fonts.serif.name}|${fonts.mono.name}|${monoSize}|${monoScale}|${protectSel}|${editorsOffSite ? 1 : 0}|${settings.editors.offSites.join(",")}`;
        const editorChanged = Boolean(page.lastEditorSig) && page.lastEditorSig !== editorSig;
        page.lastEditorSig = editorSig;
        if (editorChanged && page.hadEditors) page.pendingRemeasure = true;

        cfg = {
            settings, fonts, monoSize, monoScale, chosenLower, hintNames, siteFaces, cachedCats, baseKeys, matchers,
            protectSel,
            editorRootSel,
            editorsOffSite
        };

        const applyBase = () => { baseSink.set(buildBaseCss()); attach(); };
        if (hintNames.length || siteFaces.length) trackOwnFaces(applyBase);
        else applyBase();
        listen();
        if (document.readyState !== "loading" || (document.body && document.styleSheets && document.styleSheets.length)) schedule(0);
        else if (page.pendingRemeasure) scheduleEditorRemeasure();
    }

    const load = () => F.storage.load().then(({ settings, bf, hints, siteFonts }) => configure(settings, bf, hints, siteFonts)).catch(() => {});

    function describe(el) {
        const classes = (typeof el.className === "string" ? el.className : "").trim().split(/\s+/).filter(Boolean).slice(0, 2);
        return (el.localName + (el.id ? `#${el.id}` : "") + classes.map(c => `.${c}`).join("")).slice(0, 60);
    }

    function findEditors() {
        const rootSel = cfg.editorRootSel;
        const found = new Map();
        const add = el => {
            const name = describe(el);
            if (found.has(name)) found.get(name).count++; else found.set(name, { sample: name, count: 1 });
        };
        const isMono = el => { const a = el && analyze(computedFamily(el)); return Boolean(a) && a.cat === "mono"; };

        try {
            if (rootSel) document.querySelectorAll(rootSel).forEach(add);
            let n = 0;
            for (const input of document.querySelectorAll(F.EDITOR_PROXY)) {
                if ((!rootSel || !input.closest(rootSel)) && (isMono(input) || isMono(input.parentElement))) add(input.parentElement || input);
                if (++n >= 50) break;
            }
        }
        catch {}
        if (found.size) page.hadEditors = true;
        return [...found.values()].slice(0, 6);
    }

    function hasDirectText(el) {
        for (let n = el.firstChild; n; n = n.nextSibling) {
            if (n.nodeType === 3 && n.length > 0 && /\S/.test(n.nodeValue)) return true;
        }
        const t = el.localName;
        return t === "input" || t === "textarea" || t === "select" || (el.hasAttribute("contenteditable") && el.isContentEditable);
    }

    function findUnknownFonts() {
        const root = document.body || document.documentElement;
        if (!root) return [];
        const counts = new Map(), unknown = new Map(), byShape = new Map();

        walkElements(root, LIMITS.reportDom, el => {
            if (!hasDirectText(el)) return;
            const stl = el.getAttribute("style") || "";
            let ff;
            const iff = stl && stl.includes("font") && el.style && el.style.fontFamily;
            if (iff && !iff.includes("var(")) ff = iff;
            else {
                const cls = typeof el.className === "string" ? el.className : (el.getAttribute("class") || "");
                const key = `${el.nodeName}\0${cls}\0${stl}\0${el.parentElement ? el.parentElement.nodeName : ""}`;
                ff = byShape.get(key);
                if (ff === undefined) {
                    ff = computedFamily(el);
                    byShape.set(key, ff);
                }
            }
            if (ff && ff.length <= LIMITS.valueLen) counts.set(ff, (counts.get(ff) || 0) + 1);
        });
        for (const [ff, count] of counts) {
            const a = analyze(ff);
            const key = a && a.unknown && norm(a.unknown);
            if (!key || cfg.matchers.manual.has(key)) continue;
            const prev = unknown.get(key);
            if (prev) prev.count += count;
            else unknown.set(key, { name: a.unknown, count });
        }
        return [...unknown.values()].sort((a, b) => b.count - a.count).slice(0, 30);
    }

    function buildReport(live = false) {
        const base = {
            host: location.hostname,
            active: Boolean(cfg),
            reason: offReason,
            unknown: [],
            deferred: [],
            editors: [],
            protect: false,
            siteOff: false,
            canLiveRemeasure: page.editorCanRemeasure
        };
        if (!cfg) return base;
        const now = Date.now();
        if (live && st && st.lastReport && now - st.lastReportAt < 900) return st.lastReport;

        if (document.fonts && st && st.fontCount >= 0 && document.fonts.size !== st.fontCount) schedule(0);
        const editors = findEditors();
        const rep = {
            ...base,
            protect: Boolean(cfg.protectSel),
            siteOff: cfg.settings.editors.protect && cfg.editorsOffSite,
            editors,
            deferred: [...page.lateNames.values()],
            unknown: findUnknownFonts(),
            canLiveRemeasure: page.editorCanRemeasure
        };
        if (st) { st.lastReport = rep; st.lastReportAt = now; }
        return rep;
    }

    try {
        if (window === window.top) Promise.resolve(chrome.runtime.sendMessage({ type: "rme:pageStart" })).catch(() => {});
        F.storage.onChange(load);
        chrome.runtime.onMessage.addListener((msg, sender, reply) => {
            if (!msg || msg.type !== "rme:report" || window !== window.top) return;
            const live = Boolean(msg.live);
            const rep = buildReport(live);
            if (!live && rep.active && rep.editors.length && page.editorCanRemeasure === null && !page.learnSettling) {
                let done = false;
                requestRemeasure(true, res => {
                    done = true;
                    if (cfg && res) {
                        const canLive = res.remeasured > 0 && res.unmeasured === 0;
                        if (page.editorCanRemeasure !== canLive) {
                            page.editorCanRemeasure = canLive;
                            rep.canLiveRemeasure = canLive;
                            if (st) st.lastReport = rep;
                        }
                    }
                    reply(rep);
                });
                if (!done) return true;
                return;
            }
            if (live && rep.active && rep.editors.length && page.editorCanRemeasure === null && !page.learnSettling) {
                requestRemeasure(true, res => {
                    if (cfg && res) {
                        page.editorCanRemeasure = res.remeasured > 0 && res.unmeasured === 0;
                        if (st) st.lastReport = null;
                    }
                });
            }
            reply(rep);
        });
    }
    catch {}

    load();
})();

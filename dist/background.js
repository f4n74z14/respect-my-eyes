/*
 * Respect My Eyes - service worker
 *
 * Caches chrome.fontSettings in chrome.storage.local (unavailable to content scripts), migrates legacy keys,
 * and stores late-discovered editor monospace fonts per site alongside per-tab badge and opt-in reload state.
 */
importScripts("common.js");

const { RME: F } = self;
const FONT_KEYS = ["available", "standard", "serif", "sansserif", "fixed", "fixedSize", "defaultSize"];
const MAX_TAB_HOSTS = 8, MAX_TAB_LEARNS = 20, MAX_TRACKED_TABS = 500;
const BADGE_BG = "#EBCB8B";   // Nord nord13 (--warn)
const BADGE_FG = "#2E3440";   // Nord nord0 (--fg)

let refreshTimer;
let learnChain = Promise.resolve();
const tabLearned = new Map();

const attempt = async (call, pick, fallback) => { try { return pick(await call()) || fallback; } catch { return fallback; } };
const callQuiet = (fn, arg) => { if (fn) try { Promise.resolve(fn(arg)).catch(() => {}); } catch {} };
const safeReply = (reply, value) => { if (reply) try { reply(value); } catch {} };

async function readBrowserFonts() {
    const fonts = { available: false, standard: "", serif: "", sansserif: "", fixed: "", fixedSize: 0, defaultSize: 0 };
    const api = chrome.fontSettings;
    if (!api) return fonts;

    const font = genericFamily => attempt(() => api.getFont({ genericFamily }), r => r.fontId, "");
    const size = call => attempt(call, r => r.pixelSize, 0);

    [fonts.standard, fonts.serif, fonts.sansserif, fonts.fixed, fonts.fixedSize, fonts.defaultSize] = await Promise.all([
        font("standard"), font("serif"), font("sansserif"), font("fixed"),
        size(() => api.getDefaultFixedFontSize()), size(() => api.getDefaultFontSize())
    ]);
    fonts.available = Boolean(fonts.serif || fonts.sansserif || fonts.fixed);
    return fonts;
}

async function refresh() {
    const fonts = await readBrowserFonts();
    const cached = (await chrome.storage.local.get(F.KEYS.fonts))[F.KEYS.fonts];
    if (cached && FONT_KEYS.every(k => cached[k] === fonts[k])) return cached;

    await chrome.storage.local.set({ [F.KEYS.fonts]: fonts });
    return fonts;
}

const refreshSoon = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 200);
};

async function migrate() {
    const all = await chrome.storage.local.get([F.KEYS.settings, F.KEYS.fonts, ...F.KEYS.legacy]);
    const [oldSettings, oldFonts] = F.KEYS.legacy.map(k => all[k]);
    const move = {};

    if (oldSettings && !all[F.KEYS.settings]) move[F.KEYS.settings] = oldSettings;
    if (oldFonts && !all[F.KEYS.fonts]) move[F.KEYS.fonts] = oldFonts;

    if (Object.keys(move).length) await chrome.storage.local.set(move);
    if (oldSettings !== undefined || oldFonts !== undefined) await chrome.storage.local.remove(F.KEYS.legacy);
}

async function injectTab(tabId) {
    if (!chrome.scripting || !chrome.scripting.executeScript || tabId == null) return false;
    const run = async allFrames => {
        const target = allFrames ? { tabId, allFrames: true } : { tabId };
        try {
            const probe = await chrome.scripting.executeScript({ target, func: () => Boolean(globalThis.__rmeLoaded) });
            if (probe && probe.length && probe.every(r => r && r.result === true)) return true;
            await chrome.scripting.executeScript({ target, files: ["common.js", "content.js"] });
            return true;
        }
        catch { return false; }
    };
    return (await run(true)) || run(false);
}

async function injectExistingTabs() {
    if (!chrome.tabs || !chrome.tabs.query || !chrome.scripting || !chrome.scripting.executeScript) return;
    let tabs;
    try { tabs = await chrome.tabs.query({}); } catch { return; }
    await Promise.all((tabs || []).filter(t => t && t.id != null && F.isInjectableUrl(t.url)).map(t => injectTab(t.id)));
}

// Executed inside a frame's MAIN world by chrome.scripting.executeScript to re-measure mounted code editors live
function remeasureEditorsInFrame(probeOnly, editorRootSel, editorProxySel) {
    let remeasured = 0, unmeasured = 0;
    const roots = [document];
    const seenShadow = new Set();

    try {
        const collect = (sel, root) => root.querySelectorAll ? root.querySelectorAll(sel) : [];
        const ROOT_SEL = editorRootSel || ".CodeMirror,.cm-editor,.ace_editor,.monaco-editor,.xterm";
        const PROXY_SEL = editorProxySel || ':is(textarea,[contenteditable],[role="textbox"])[autocorrect="off"][spellcheck="false"]';
        // Bound open shadow DOM traversal so web-component-wrapped editors are handled without materializing the whole DOM
        const budget = { left: 1200 };
        const walkShadows = root => {
            if (roots.length >= 16 || budget.left <= 0 || !root || typeof document.createTreeWalker !== "function") return;
            const walker = document.createTreeWalker(root, 1);
            let el;
            while (roots.length < 16 && budget.left > 0 && (el = walker.nextNode())) {
                budget.left--;
                const sr = el.shadowRoot;
                if (sr && !seenShadow.has(sr)) {
                    seenShadow.add(sr);
                    roots.push(sr);
                    walkShadows(sr);
                }
            }
        };
        walkShadows(document);

        let monacosCount = 0;
        for (let rIdx = 0; rIdx < roots.length; rIdx++) {
            const root = roots[rIdx];

            // One DOM pass per root for all editor roots instead of five separate selector queries
            const editorEls = collect(ROOT_SEL, root);
            for (let i = 0; i < editorEls.length; i++) {
                const el = editorEls[i];
                const classes = el.classList;
                if (classes && classes.contains("CodeMirror")) {
                    if (el.CodeMirror && typeof el.CodeMirror.refresh === "function") {
                        if (!probeOnly) el.CodeMirror.refresh();
                        remeasured++;
                    }
                    else unmeasured++;
                }
                if (classes && classes.contains("cm-editor")) {
                    const content = (el.querySelector && el.querySelector(".cm-content")) || (el.matches && el.matches(".cm-content") ? el : null);
                    const view = (content && content.cmView && content.cmView.view) || (el.cmView && el.cmView.view);
                    if (view && typeof view.requestMeasure === "function") {
                        if (!probeOnly) {
                            if (view.viewState) view.viewState.mustMeasureContent = "refresh";
                            view.requestMeasure();
                        }
                        remeasured++;
                    }
                    else unmeasured++;
                }
                if (classes && classes.contains("ace_editor")) {
                    const ed = el.env && el.env.editor;
                    const r = ed && ed.renderer;
                    if (r && typeof r.updateFontSize === "function") {
                        if (!probeOnly) {
                            if (r.$fontMetrics && typeof r.$fontMetrics.checkForSizeChanges === "function") r.$fontMetrics.checkForSizeChanges(true);
                            r.updateFontSize();
                        }
                        remeasured++;
                    }
                    else unmeasured++;
                }
                if (classes && classes.contains("monaco-editor")) monacosCount++;
                if (classes && classes.contains("xterm")) unmeasured++;
            }

            const proxies = collect(PROXY_SEL, root);
            for (let i = 0; i < proxies.length; i++) {
                let inside = false;
                try { inside = Boolean(proxies[i].closest(ROOT_SEL)); } catch {}
                if (!inside) unmeasured++;
            }
        }

        if (monacosCount > 0) {
            let monacoApi = typeof window.monaco === "object" && window.monaco && window.monaco.editor;
            if ((!monacoApi || typeof monacoApi.remeasureFonts !== "function") && typeof window.require === "function") {
                try {
                    const amd = window.require("vs/editor/editor.api");
                    if (amd && amd.editor) monacoApi = amd.editor;
                }
                catch {}
            }
            if (monacoApi && typeof monacoApi.remeasureFonts === "function") {
                if (!probeOnly) monacoApi.remeasureFonts();
                remeasured += monacosCount;
            }
            else unmeasured += monacosCount;
        }
    }
    catch { return null; }

    return { remeasured, unmeasured };
}

async function remeasureTabFrame(tabId, frameId, probeOnly) {
    if (!chrome.scripting || !chrome.scripting.executeScript || tabId == null) return null;
    try {
        const target = frameId != null ? { tabId, frameIds: [frameId] } : { tabId };
        const results = await chrome.scripting.executeScript({
            target,
            world: "MAIN",
            func: remeasureEditorsInFrame,
            args: [Boolean(probeOnly), F.EDITOR_ROOTS.join(","), F.EDITOR_PROXY]
        });
        return results && results[0] && results[0].result ? results[0].result : null;
    }
    catch { return null; }
}

chrome.runtime.onInstalled.addListener(async () => {
    await migrate();
    await F.storage.save((await F.storage.load()).settings);
    await refresh();
    await injectExistingTabs();
});

chrome.runtime.onStartup.addListener(() => migrate().then(refresh).then(injectExistingTabs));

if (chrome.fontSettings) {
    for (const event of ["onFontChanged", "onDefaultFontSizeChanged", "onDefaultFixedFontSizeChanged"]) {
        if (chrome.fontSettings[event]) chrome.fontSettings[event].addListener(refreshSoon);
    }
}

function setBadge(tabId, active) {
    if (tabId == null || !chrome.action) return;
    if (active) {
        callQuiet(chrome.action.setBadgeBackgroundColor, { tabId, color: BADGE_BG });
        callQuiet(chrome.action.setBadgeTextColor, { tabId, color: BADGE_FG });
        callQuiet(chrome.action.setBadgeText, { tabId, text: "!" });
        callQuiet(chrome.action.setTitle, { tabId, title: "Respect My Eyes \u2014 Reload to apply font in editors" });
    }
    else {
        callQuiet(chrome.action.setBadgeText, { tabId, text: "" });
        callQuiet(chrome.action.setTitle, { tabId, title: "Respect My Eyes" });
    }
}

function resetTab(tabId) {
    if (tabId == null) return;
    tabLearned.delete(tabId);
    setBadge(tabId, false);
}

if (chrome.tabs) {
    if (chrome.tabs.onRemoved) chrome.tabs.onRemoved.addListener(tabId => tabLearned.delete(tabId));
    if (chrome.tabs.onUpdated) {
        chrome.tabs.onUpdated.addListener((tabId, info) => { if (info && info.status === "loading") resetTab(tabId); });
    }
}

function verifiedLearnHost(rawHost, sender) {
    const host = F.cleanHostList([rawHost])[0];
    if (!host) return "";
    const originUrl = sender && (sender.origin || sender.url);
    if (typeof originUrl !== "string") return host;
    if (originUrl === "null") return "";
    try {
        const u = new URL(originUrl);
        if (u.protocol !== "http:" && u.protocol !== "https:") return "";
        return F.cleanHostList([u.hostname])[0] === host ? host : "";
    }
    catch { return ""; }
}

function getTabEntry(tabId) {
    let entry = tabLearned.get(tabId);
    if (!entry) {
        if (tabLearned.size >= MAX_TRACKED_TABS) tabLearned.delete(tabLearned.keys().next().value);
        tabLearned.set(tabId, (entry = { hosts: new Set(), names: new Set(), learns: 0, reloaded: false, cacheHosts: new Set(), caches: 0 }));
    }
    return entry;
}

function learn(host, names, tabId, silent = false) {
    if (!names.length) return Promise.resolve();
    const cleanNames = F.cleanNameList(names.filter(n => typeof n === "string").slice(0, 24));
    if (!cleanNames.length) return Promise.resolve();

    learnChain = learnChain.then(async () => {
        const entry = tabId != null ? getTabEntry(tabId) : null;
        if (entry) {
            if (entry.learns >= MAX_TAB_LEARNS || (!entry.hosts.has(host) && entry.hosts.size >= MAX_TAB_HOSTS)) return;
            if (entry.hosts.has(host) && cleanNames.every(n => entry.names.has(n))) return;
            entry.learns++;
            entry.hosts.add(host);
            if (!silent) {
                for (const n of cleanNames) entry.names.add(n);
                setBadge(tabId, entry.names.size > 0);
            }
        }

        const stored = await chrome.storage.local.get([F.KEYS.hints, F.KEYS.settings]);
        const next = F.addHints(stored[F.KEYS.hints], host, cleanNames.slice(0, 20));
        if (next) await chrome.storage.local.set({ [F.KEYS.hints]: next });

        const raw = stored[F.KEYS.settings];
        const ed = raw && typeof raw === "object" && raw.editors && typeof raw.editors === "object" ? raw.editors : null;
        const canReload = !silent && entry && !entry.reloaded && chrome.tabs && chrome.tabs.reload &&
            (!raw || raw.enabled !== false) && ed && ed.protect !== false && ed.autoReload === true &&
            !F.isExcluded(host, F.cleanHostList(ed.offSites));

        if (canReload) {
            entry.reloaded = true;
            setTimeout(() => { if (tabLearned.get(tabId) === entry) callQuiet(chrome.tabs.reload, tabId); }, 120);
        }
    }).catch(() => {});

    return learnChain;
}

function cacheSiteFonts(host, entries, tabId) {
    const cleanEntries = F.cleanSiteFaces(entries);
    if (!cleanEntries.length) return Promise.resolve();

    learnChain = learnChain.then(async () => {
        if (tabId != null) {
            const entry = getTabEntry(tabId);
            if (entry.caches >= MAX_TAB_LEARNS || (!entry.cacheHosts.has(host) && entry.cacheHosts.size >= MAX_TAB_HOSTS)) return;
            entry.caches++;
            entry.cacheHosts.add(host);
        }
        const stored = await chrome.storage.local.get(F.KEYS.siteFonts);
        const next = F.addSiteFaces(stored[F.KEYS.siteFonts], host, cleanEntries);
        if (next) await chrome.storage.local.set({ [F.KEYS.siteFonts]: next });
    }).catch(() => {});

    return learnChain;
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (!msg || typeof msg !== "object") return;
    const tabId = sender && sender.tab ? sender.tab.id : null;
    const isTopFrame = sender && (sender.frameId == null || sender.frameId === 0);

    if (msg.type === "rme:pageStart" && tabId != null && isTopFrame) {
        resetTab(tabId);
        safeReply(reply, true);
    }
    else if (msg.type === "rme:tabState" && !(sender && sender.tab)) {
        const entry = typeof msg.tabId === "number" ? tabLearned.get(msg.tabId) : null;
        safeReply(reply, { learned: entry ? [...entry.names] : [], hosts: entry ? [...entry.hosts] : [] });
    }
    else if (msg.type === "rme:learn" && typeof msg.host === "string" && Array.isArray(msg.names)) {
        const host = verifiedLearnHost(msg.host, sender);
        if (!host) return;
        learn(host, msg.names, tabId, Boolean(msg.silent)).then(() => safeReply(reply, true));
        return true;
    }
    else if (msg.type === "rme:cacheFonts" && typeof msg.host === "string" && Array.isArray(msg.entries)) {
        const host = verifiedLearnHost(msg.host, sender);
        if (!host) return;
        cacheSiteFonts(host, msg.entries, tabId).then(() => safeReply(reply, true));
        return true;
    }
    else if (msg.type === "rme:remeasureEditors" && tabId != null) {
        remeasureTabFrame(tabId, sender.frameId, Boolean(msg.probeOnly)).then(res => safeReply(reply, res), () => safeReply(reply, null));
        return true;
    }
    else if (msg.type === "rme:refresh" && !(sender && sender.tab)) {
        refresh().then(res => safeReply(reply, res), () => safeReply(reply, null));
        return true;
    }
    else if (msg.type === "rme:injectTab" && !(sender && sender.tab) && typeof msg.tabId === "number") {
        const inject = tab => {
            const url = tab && (tab.url || tab.pendingUrl);
            return url && F.isInjectableUrl(url) ? injectTab(msg.tabId) : false;
        };
        const job = chrome.tabs && typeof chrome.tabs.get === "function"
            ? chrome.tabs.get(msg.tabId).then(inject)
            : injectTab(msg.tabId);
        Promise.resolve(job).then(res => safeReply(reply, Boolean(res)), () => safeReply(reply, false));
        return true;
    }
});

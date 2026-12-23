// Run: node tests/background.test.js
const assert = require("assert");
const fs = require("fs"), path = require("path"), vm = require("vm");

const store = { settings: { enabled: false, excludedSites: ["a.com"] }, browserFonts: { available: true, serif: "Old" } };
let installed, onMessage;
const badges = new Map(), titles = new Map(), reloads = [], injectedScripts = [];
const mockOpenTabs = [
  { id: 101, url: "https://example.com/app" },
  { id: 102, url: "chrome://extensions/" },
  { id: 103, url: "https://chromewebstore.google.com/detail/foo" }
];
const ctx = {
  console, setTimeout, clearTimeout, URL,
  importScripts: () => {},
  chrome: {
    storage: { local: {
      get: async keys => { const ks = [].concat(keys); const o = {}; ks.forEach(k => { if (k in store) o[k] = store[k]; }); return o; },
      set: async o => Object.assign(store, o),
      remove: async keys => [].concat(keys).forEach(k => delete store[k]) } },
    action: {
      setBadgeText: ({ tabId, text }) => badges.set(tabId, text),
      setBadgeBackgroundColor: () => {},
      setBadgeTextColor: () => {},
      setTitle: ({ tabId, title }) => titles.set(tabId, title)
    },
    tabs: {
      query: async () => mockOpenTabs,
      get: async tabId => mockOpenTabs.find(t => t.id === tabId) || { id: tabId },
      reload: async tabId => reloads.push(tabId),
      onRemoved: { addListener() {} },
      onUpdated: { addListener() {} }
    },
    scripting: {
      executeScript: async opts => {
        injectedScripts.push(opts);
        return [{ result: { remeasured: 1, unmeasured: 0 } }];
      }
    },
    runtime: { onInstalled: { addListener: fn => (installed = fn) }, onStartup: { addListener() {} }, onMessage: { addListener: fn => (onMessage = fn) } },
    fontSettings: { getFont: async ({ genericFamily }) => ({ fontId: genericFamily + "-font" }), getDefaultFixedFontSize: async () => ({ pixelSize: 14 }), getDefaultFontSize: async () => ({ pixelSize: 16 }) }
  }
};
ctx.self = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../dist/common.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../dist/background.js"), "utf8"), ctx);

(async () => {
  await installed();
  assert.ok(!("settings" in store) && !("browserFonts" in store), "legacy keys removed");
  assert.strictEqual(store.rmeSettings.enabled, false, "user settings survive the migration");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(store.rmeSettings.excludedSites)), ["a.com"]);
  assert.strictEqual(store.rmeBrowserFonts.sansserif, "sansserif-font", "browser fonts refreshed from chrome.fontSettings");
  assert.strictEqual(store.rmeBrowserFonts.fixedSize, 14);
  // editors report late monospace fonts from several frames at once; they are remembered per site, not in the user's list
  const before = JSON.stringify(store.rmeSettings.manualFonts);
  await Promise.all([1, 2, 3].map(() => new Promise(r => onMessage({ type: "rme:learn", host: "Site.Test", names: ["Editor Mono", "Other Mono"] }, { tab: { id: 7 } }, r))));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(store.rmeHints)), { "site.test": ["Editor Mono", "Other Mono"] }, "learned once, no duplicates");
  assert.strictEqual(JSON.stringify(store.rmeSettings.manualFonts), before, "the user's font list is not touched");
  assert.strictEqual(badges.get(7), "!", "sets toolbar badge when a new editor font is learned");
  let tabState;
  onMessage({ type: "rme:tabState", tabId: 7 }, {}, res => (tabState = res));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(tabState)), { learned: ["Editor Mono", "Other Mono"], hosts: ["site.test"] }, "reports subframe/top learned fonts per tab");
  assert.strictEqual(reloads.length, 0, "does not auto-reload when autoReload is false");

  onMessage({ type: "rme:pageStart" }, { tab: { id: 7 } }, () => {});
  assert.strictEqual(badges.get(7), "", "top-frame pageStart clears the badge");
  onMessage({ type: "rme:tabState", tabId: 7 }, {}, res => (tabState = res));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(tabState)), { learned: [], hosts: [] }, "and clears per-tab learned list");

  // opt-in autoReload reloads once per tab navigation when enabled and protection is active
  store.rmeSettings.enabled = true;
  store.rmeSettings.editors.protect = true;
  store.rmeSettings.editors.autoReload = true;
  await new Promise(r => onMessage({ type: "rme:learn", host: "subframe.test", names: ["Iframe Mono"] }, { tab: { id: 9 } }, r));
  await new Promise(r => onMessage({ type: "rme:learn", host: "subframe2.test", names: ["Another Mono"] }, { tab: { id: 9 } }, r));
  await new Promise(r => setTimeout(r, 180));
  assert.deepStrictEqual(reloads, [9], "auto-reloads once for the tab when editors.autoReload is enabled");

  await new Promise(r => onMessage({ type: "rme:learn", host: "b.test", names: ["Other Mono"] }, {}, r));
  assert.deepStrictEqual(Object.keys(store.rmeHints), ["site.test", "subframe.test", "subframe2.test", "b.test"], "each site has its own hints");

  assert.strictEqual(onMessage({ type: "rme:learn", names: ["No Host"] }, {}, () => {}), undefined, "a report without a site is ignored");
  assert.strictEqual(onMessage({ type: "rme:learn", host: "x.test", names: "nope" }, {}, () => {}), undefined);

  // --- Security & anti-overfitting checks --------------------------------------------------------------------------
  let finished = false;
  process.on("beforeExit", () => { if (!finished) { console.error("background.test.js: exited before completion"); process.exit(1); } });

  // 1. Subframe cannot reset top-frame state via rme:pageStart
  const r11 = await new Promise(r => { if (!onMessage({ type: "rme:learn", host: "tab11.test", names: ["Tab11 Mono"] }, { tab: { id: 11 }, origin: "https://tab11.test" }, r)) r("ignored"); });
  assert.strictEqual(r11, true, "matching origin learn succeeds");
  assert.strictEqual(onMessage({ type: "rme:pageStart" }, { tab: { id: 11 }, frameId: 2 }, () => {}), undefined, "subframe pageStart ignored");
  onMessage({ type: "rme:tabState", tabId: 11 }, {}, res => (tabState = res));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(tabState.hosts)), ["tab11.test"], "subframe pageStart did not clear tab state");

  // 2. Content scripts (sender.tab present) cannot read tabState or trigger refresh
  let blockedState = "unset";
  assert.strictEqual(onMessage({ type: "rme:tabState", tabId: 11 }, { tab: { id: 11 } }, r => (blockedState = r)), undefined, "content script cannot query rme:tabState");
  assert.strictEqual(blockedState, "unset");
  assert.strictEqual(onMessage({ type: "rme:refresh" }, { tab: { id: 11 } }, () => {}), undefined, "content script cannot trigger rme:refresh");

  // 3. Compromised frame cannot poison another domain's hints
  const beforePoison = JSON.stringify(store.rmeHints);
  assert.strictEqual(onMessage({ type: "rme:learn", host: "github.com", names: ["Fake Font"] }, { tab: { id: 12 }, origin: "https://evil.test" }, () => {}), undefined, "mismatched sender origin rejected");
  assert.strictEqual(onMessage({ type: "rme:learn", host: "github.com", names: ["Fake Font"] }, { tab: { id: 12 }, origin: "null" }, () => {}), undefined, "opaque sandbox origin rejected");
  assert.strictEqual(JSON.stringify(store.rmeHints), beforePoison, "victim domain hints remain untouched");

  // 4. Single malicious tab with many subdomains cannot evict other domains' hints
  for (let i = 0; i < 15; i++) {
    await new Promise(r => {
      const ret = onMessage({ type: "rme:learn", host: `sub${i}.flood.test`, names: ["Flood Mono"] }, { tab: { id: 13 }, origin: `https://sub${i}.flood.test` }, r);
      if (!ret) r();
    });
  }
  const floodHosts = Object.keys(store.rmeHints).filter(h => h.endsWith(".flood.test"));
  assert.strictEqual(floodHosts.length, 8, "per-tab host quota caps hint pollution from one tab");
  assert.ok("site.test" in store.rmeHints, "legitimate cached hints were not evicted");

  // 5. Silent site font cache stores faces without setting badge, tabState, or triggering autoReload
  await new Promise(r => setTimeout(r, 150));
  const reloadsBeforeCache = reloads.length;
  await new Promise(r => onMessage({ type: "rme:cacheFonts", host: "cache.test", entries: [["Inter", "sans"], ["Termoli", "serif", "1 1000", "normal", "normal"]] }, { tab: { id: 14 }, origin: "https://cache.test" }, r));
  await new Promise(r => setTimeout(r, 150));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(store.rmeSiteFonts["cache.test"])), [["Inter", "sans"], ["Termoli", "serif", "1 1000", "normal", "normal"]]);
  assert.strictEqual(badges.get(14), undefined, "rme:cacheFonts does not set reload badge");
  assert.strictEqual(reloads.length, reloadsBeforeCache, "rme:cacheFonts does not trigger autoReload");
  assert.ok(!reloads.includes(14), "tab 14 is never reloaded by rme:cacheFonts");
  onMessage({ type: "rme:tabState", tabId: 14 }, {}, res => (tabState = res));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(tabState)), { learned: [], hosts: [] }, "rme:cacheFonts stays separate from editor tabState");
  assert.strictEqual(onMessage({ type: "rme:cacheFonts", host: "victim.test", entries: [["X", "sans"]] }, { tab: { id: 14 }, origin: "https://evil.test" }, () => {}), undefined, "cross-origin rme:cacheFonts rejected");

  // 6. onInstalled injects already-open HTTP(S) tabs while skipping browser pages and Web Store
  assert.strictEqual(injectedScripts.filter(s => s.files && s.target.tabId === 101).length, 1, "injects pre-existing web tab on install");
  assert.ok(!injectedScripts.some(s => s.target.tabId === 102 || s.target.tabId === 103), "skips chrome:// and Chrome Web Store tabs");
  // Popup asks the service worker to inject an existing tab; content scripts cannot
  let injectReply = "unset";
  await new Promise(r => onMessage({ type: "rme:injectTab", tabId: 101 }, {}, res => { injectReply = res; r(); }));
  assert.strictEqual(injectReply, true, "extension page can request active-tab injection through the service worker");
  assert.ok(injectedScripts.filter(s => s.files && s.target.tabId === 101).length >= 2, "service worker injects common.js and content.js for the request");
  assert.strictEqual(onMessage({ type: "rme:injectTab", tabId: 101 }, { tab: { id: 101 } }, () => {}), undefined, "content script cannot trigger injection");
  let blockedInject = "unset";
  await new Promise(r => onMessage({ type: "rme:injectTab", tabId: 102 }, {}, res => { blockedInject = res; r(); }));
  assert.strictEqual(blockedInject, false, "non-injectable tabs are rejected");

  // 7. silent: true rme:learn caches hint without setting badge, tabState, or autoReload
  const reloadsBeforeSilent = reloads.length;
  await new Promise(r => onMessage({ type: "rme:learn", host: "silent.test", names: ["Silent Live Mono"], silent: true }, { tab: { id: 15 }, origin: "https://silent.test" }, r));
  await new Promise(r => setTimeout(r, 150));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(store.rmeHints["silent.test"])), ["Silent Live Mono"], "silent learn stores site hint");
  assert.strictEqual(badges.get(15), undefined, "silent learn sets no toolbar badge");
  assert.strictEqual(reloads.length, reloadsBeforeSilent, "silent learn never triggers autoReload");
  onMessage({ type: "rme:tabState", tabId: 15 }, {}, res => (tabState = res));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(tabState.learned)), [], "silent learn adds no pending-reload learned entries");

  // 8. rme:remeasureEditors calls chrome.scripting.executeScript in MAIN world & returns probe/remeasure counts
  let remRes = null;
  await new Promise(r => onMessage({ type: "rme:remeasureEditors", probeOnly: false }, { tab: { id: 16 }, frameId: 3 }, res => { remRes = res; r(); }));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(remRes)), { remeasured: 1, unmeasured: 0 }, "returns MAIN-world remeasure result");
  const lastExec = injectedScripts[injectedScripts.length - 1];
  assert.strictEqual(lastExec.world, "MAIN", "runs remeasureEditorsInFrame in MAIN world");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(lastExec.target)), { tabId: 16, frameIds: [3] }, "targets sender frame");
  assert.strictEqual(typeof lastExec.func, "function", "passes self-contained remeasure func");

  finished = true;
  console.log("background.test.js: migration + refresh + site hints + badge/autoReload + scripting + security ok");
})().catch(e => { console.error(e); process.exit(1); });

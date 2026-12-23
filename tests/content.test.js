// Run: node tests/content.test.js   (needs jsdom: npm i jsdom)
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { JSDOM } = require(process.env.JSDOM_PATH || "jsdom");

const dist = path.join(__dirname, "..", "dist");
const common = fs.readFileSync(path.join(dist, "common.js"), "utf8");
const content = fs.readFileSync(path.join(dist, "content.js"), "utf8");

const PAGE_CSS = `
  @font-face { font-family: "Open Sans"; src: url(x.woff2); font-weight: 400; }
  @font-face { font-family: "FontAwesome"; src: url(fa.woff2); }
  @font-face { font-family: "Brand Face"; src: url(b.woff2); }
  :root { --font-body: "Inter", system-ui, sans-serif; --font-mono: SFMono-Regular, Menlo, monospace; --font-size: 16px; --brand: red; }
  body { font-family: "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
  h1 { font-family: "Open Sans", sans-serif; }
  .fa { font-family: FontAwesome, sans-serif; }
  code.hl { font: 12px/1.2 "Fira Code", monospace; }
  .brandy { font-family: "Brand Face"; }
  .plain { font-family: sans-serif; }
  .sys { font-family: system-ui, sans-serif; }
  .serifish { font-family: Georgia, "Times New Roman", serif; }
  .wh { font-family: Whitney; }
  .mce-container, .mce-container * { font-family: Arial, sans-serif; }
  .mce-ico { font-family: 'tinymce', Arial; }
  .sweep *, .sys { font-family: system-ui, sans-serif; }
  * { font-family: Arial; }
  @media (min-width: 600px) { .wide { font-family: "Lucida Grande", sans-serif; } }
  @page { font-family: Arial; }
`;

function setup({ settings, bf, hints, siteFonts, fonts = [], editor = false, host = "https://site.test/", beforeEval }) {
  const dom = new JSDOM(`<!doctype html><html><head><style id="s">${PAGE_CSS}</style></head><body>
      <h1>t</h1><div id="inl" style="font-family: Quuxface, serif">q</div><i class="fa"></i><code class="hl">x</code><p class="brandy">b</p><p class="plain">p</p><p class="wh">w</p><p class="wide">w</p></body></html>`,
    { url: host, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  w.self = w;
  if (editor) {   // @scope + selector() support matching real Chromium (top-level comma lists return false), and a Monaco-like element
    w.CSSScopeRule = function () {};
    w.CSS = {
      supports: expr => {
        const m = /^selector\(([\s\S]*)\)$/.exec(String(expr).trim());
        if (!m) return false;
        const inner = m[1].trim();
        let d = 0, q = "";
        for (const ch of inner) {
          if (q) { if (ch === q) q = ""; }
          else if (ch === '"' || ch === "'") q = ch;
          else if ("([".includes(ch)) d++;
          else if (")]".includes(ch)) d--;
          else if (ch === "," && d === 0) return false;
        }
        return d === 0 && !/:::|::before|::after/.test(inner);
      }
    };
    const d = w.document.createElement("div");
    d.className = "monaco-editor";
    d.innerHTML = '<div class="view-lines" style="font-family: \'Editor Only Mono\', monospace">x</div>';
    w.document.body.appendChild(d);
  }

  // constructed stylesheet shim (jsdom has none)
  w.CSSStyleSheet = class { constructor() { this.text = ""; } replaceSync(t) { this.text = t; } };
  let adopted = [];
  Object.defineProperty(w.document, "adoptedStyleSheets", { get: () => adopted, set: v => { adopted = Array.from(v); }, configurable: true });

  w.FontFace = class {
    constructor(family, source, d = {}) {
      this.family = family; this.source = source;
      this.weight = d.weight || "400"; this.style = d.style || "normal"; this.stretch = d.stretch || "normal";
      this.sizeAdjust = d.sizeAdjust; this.status = "loaded"; this.__js = true;
    }
  };

  w.__fonts = fonts;
  w.__fontListeners = {};
  w.__sent = [];
  Object.defineProperty(w.document, "fonts", {
    value: {
      get size() { return w.__fonts.length; },
      forEach: cb => w.__fonts.slice().forEach(cb),
      add: f => { if (!w.__fonts.includes(f)) w.__fonts.push(f); },
      delete: f => {
        if (!f || !f.__js) return false;
        const idx = w.__fonts.indexOf(f);
        if (idx === -1) return false;
        w.__fonts.splice(idx, 1);
        return true;
      },
      addEventListener: (ev, fn) => { (w.__fontListeners[ev] = w.__fontListeners[ev] || []).push(fn); }
    },
    configurable: true
  });

  const store = { settings, browserFonts: bf };
  const listeners = [];
  w.chrome = {
    runtime: { lastError: null, onMessage: { addListener: fn => (w.__onMessage = fn) }, sendMessage: (m, cb) => { w.__sent.push(m); cb && cb(); } },
    storage: {
      local: { get: () => Promise.resolve({ rmeSettings: store.settings, rmeBrowserFonts: store.browserFonts, rmeHints: hints, rmeSiteFonts: siteFonts }) },
      onChanged: { addListener: fn => listeners.push(fn) }
    }
  };
  if (beforeEval) beforeEval(w);
  w.eval(common);
  w.eval(content);
  return { w, store, listeners, sheets: () => adopted.map(s => s.text), adopted: () => adopted };
}

const wait = ms => new Promise(r => setTimeout(r, ms));
const BF = { available: true, standard: "Times New Roman", serif: "Georgia", sansserif: "Verdana", fixed: "Consolas", fixedSize: 13, defaultSize: 16 };

(async () => {
  // --- 0. variable fonts from a blocked stylesheet: descriptors replicated from document.fonts -----------------------
  const ev = setup({ settings: undefined, bf: BF, fonts: [
    { family: '"Google Sans Flex"', weight: "1 1000", style: "normal", stretch: "25% 151%" },
    { family: "Google Sans Code", weight: "300 800", style: "italic", stretch: "100%" },
    { family: "Inter", weight: "500", style: "normal", stretch: "normal" },
    { family: "Inter", weight: "400", style: "normal", stretch: "normal" },
    { family: "Google Symbols", weight: "400", style: "normal", stretch: "normal" },
    { family: "Evil", weight: "400;}body{display:none", style: "normal", stretch: "normal" } ] });
  await wait(400);
  const vs = ev.sheets()[1];
  assert.ok(vs.includes('@font-face{font-family:"Google Sans Flex";font-weight:1 1000;font-style:normal;font-stretch:25% 151%;src:local("Verdana Bold")') === false, "range starts regular");
  assert.ok(/@font-face\{font-family:"Google Sans Flex";font-weight:1 1000;font-style:normal;font-stretch:25% 151%;src:local\("Verdana"\)/.test(vs), "variable face replicated with identical descriptors");
  assert.ok(vs.includes('font-weight:600 1000;font-style:normal;font-stretch:25% 151%;src:local("Verdana Bold")'), "bold half offered");
  assert.ok(/Google Sans Code";font-weight:300 800;font-style:italic;font-stretch:100%;src:local\("Consolas Italic"\)[^}]*size-adjust:81.25%/.test(vs), "mono variable italic face replicated with size-adjust");
  assert.ok(/@font-face\{font-family:"Inter";font-weight:500;font-style:normal;src:local\("Verdana"\)/.test(vs), "page weight 500 replicated");
  assert.ok(!/font-family:"Inter";font-weight:400;font-style:normal;src[^}]*\}[\s\S]*font-family:"Inter";font-weight:400;font-style:normal/.test(vs), "standard weights are not emitted twice");
  assert.ok(!vs.includes("Google Symbols"), "icon font untouched");
  assert.ok(!vs.includes("display:none"), "page-controlled descriptors are validated");

  // --- 1. normal run using browser fonts ------------------------------------------------------------------------
  let env = setup({ settings: undefined, bf: BF });
  await wait(400);
  const [base, site] = env.sheets();

  assert.ok(!base.includes('"Whitney"') && !base.includes('"Poppins"'), "the font list is NOT put into the base sheet");
  assert.ok(site.includes('@font-face{font-family:"Whitney"') && site.includes('local("Verdana")'), "a listed font the page uses is replaced, with the browser sans font");
  assert.ok(!site.includes('"Poppins"') && !site.includes('"Open Sans Condensed"') && !site.includes('"Google Sans"'), "listed fonts the page does not use cost nothing");
  assert.ok(base.includes('pre,code,kbd,samp,pre *,code *{font-family:"Consolas", monospace!important;font-size:13px!important'), "mono defaults from browser, textarea no longer forced");

  assert.ok(site.includes('font-family:"Segoe UI"') && site.includes('local("Verdana")'), "page names overridden");
  assert.ok(site.includes('font-family:"Helvetica Neue"'), "later names in stack overridden too");
  assert.ok(!/@font-face\{font-family:"Verdana"/.test(site), "chosen font is never mapped to itself");
  assert.ok(site.includes('@font-face{font-family:"Georgia"') === false, "chosen serif not re-declared");
  assert.ok(site.includes('font-family:"Times New Roman"'), "other serif names overridden");
  assert.ok(site.includes('font-family:"Fira Code"') && site.includes("size-adjust:81.25%"), "mono face gets size-adjust derived from browser");
  assert.ok(site.includes('"Inter"') === false || site.includes('--font-body:"Verdana", sans-serif!important'), "css var overridden");
  assert.ok(site.includes('--font-mono:"Consolas", monospace!important'), "mono css var overridden");
  assert.ok(!site.includes("--font-size") && !site.includes("--brand"), "non-font custom props untouched");
  assert.ok(!/FontAwesome/i.test(site.replace(/\.fa\b/g, "")), "icon font untouched");
  assert.ok(!/\.fa[{,]/.test(site), "icon selector untouched");
  assert.ok(site.includes("code.hl") && /code\.hl[^}]*font-size:13px!important/.test(site), "mono selector forced with browser size");
  assert.ok(!/\.plain/.test(site), "pure sans-serif stack left to the browser");
  assert.ok(/\.sys/.test(site), "system-ui stack is forced");
  assert.ok(site.includes('@font-face{font-family:"Lucida Grande"'), "rules nested in @media are handled by name");
  assert.ok(!/\.wide/.test(site), "a named stack is replaced by name, its selector is not mirrored");
  assert.ok(!/mce-container|mce-ico/.test(site), "page rules like .mce-container * never clobber descendants that have their own icon font");
  assert.ok(/(^|[}{,\n])\.sys[,{]/.test(site) && !/\.sweep/.test(site), "generic stacks are mirrored, but never as a sweep over every descendant");
  assert.ok(!/(^|,)\*[,{]/.test(site) && !site.includes(":first"), "universal selector and @page skipped");
  assert.ok(site.includes('@font-face{font-family:"Segoe UI"') && site.includes('local("Verdana")'), "body stack fonts are replaced via @font-face");
  assert.ok(!site.includes('html,body{font-family:"Verdana"'), "body stack already covered by face replacement avoids a redundant html,body override");
  assert.ok(!/Brand Face/.test(site), "unknown face without fallback is not guessed");

  const styleEl = env.w.document.getElementById("s");
  const faceNames = Array.from(styleEl.sheet.cssRules).filter(r => r.type === 5).map(r => r.style.getPropertyValue("font-family"));
  assert.ok(!faceNames.some(n => /Open Sans/.test(n)), "page's @font-face for overridden family deleted");
  assert.ok(faceNames.some(n => /FontAwesome/.test(n)) && faceNames.some(n => /Brand Face/.test(n)), "icon + unknown @font-face kept");

  assert.ok(site.includes('font-family:"Quuxface"') || env.sheets()[1].includes('font-family:"Quuxface"'), "inline-style font found via computed styles");

  // --- 2. popup report finds the unclassified font --------------------------------------------------------------
  let resp; env.w.__onMessage({ type: "rme:report" }, {}, r => (resp = r));
  assert.ok(resp && resp.active);
  assert.strictEqual(JSON.stringify(resp.unknown.map(u => u.name)), '["Brand Face"]', "reports only the truly unknown font");

  // --- 3. adding it as a manual font applies live -----------------------------------------------------------------
  const s = JSON.parse(JSON.stringify(env.store.settings || {}));
  s.manualFonts = [{ name: "Brand Face", category: "serif" }];
  env.store.settings = s;
  env.listeners.forEach(fn => fn({ rmeSettings: {} }, "local"));
  await wait(200);
  assert.ok(env.sheets()[1].includes('@font-face{font-family:"Brand Face"') && env.sheets()[1].includes('local("Georgia")'), "font added to the list is applied live, because the page uses it");
  assert.ok(!env.sheets()[0].includes('"Brand Face"'), "without touching the base sheet");

  // --- 4. custom font beats browser, generic-only stacks are forced then --------------------------------------------
  env = setup({ settings: { fonts: { sans: { mode: "custom", custom: "Inter" } }, mono: { sizeMode: "custom", customSize: 15, scaleMode: "off" } }, bf: BF });
  await wait(400);
  const [b2, s2] = env.sheets();
  assert.ok(s2.includes('local("Inter")'), "custom sans used for the families the page uses");
  assert.ok(/\.plain[^{]*\{font-family:"Inter", sans-serif!important/.test(s2), "generic-only stack forced when custom font set");
  assert.ok(b2.includes("font-size:15px") && !s2.includes("size-adjust"), "custom mono size, scaling off");

  // --- 5. disabled / excluded ---------------------------------------------------------------------------------------
  env = setup({ settings: { enabled: false }, bf: BF });
  await wait(300);
  assert.deepStrictEqual(env.sheets().map(x => x.trim()), ["", ""], "disabled produces no CSS");

  env = setup({ settings: { excludedSites: ["site.test"] }, bf: BF });
  await wait(300);
  assert.deepStrictEqual(env.sheets().map(x => x.trim()), ["", ""], "excluded site produces no CSS");
  env.w.__onMessage({ type: "rme:report" }, {}, r => (resp = r));
  assert.strictEqual(resp.reason, "excluded");

  // --- 6. API unavailable falls back to original defaults ------------------------------------------------------------
  env = setup({ settings: undefined, bf: undefined });
  await wait(400);
  assert.ok(env.sheets()[1].includes('local("Arial")'), "fallback sans = Arial");

  // --- 7. stylesheet added after load is picked up --------------------------------------------------------------------
  env = setup({ settings: undefined, bf: BF });
  await wait(400);
  const st = env.w.document.createElement("style");
  st.textContent = ".late { font-family: Tahoma, sans-serif; }";
  env.w.document.head.appendChild(st);
  await wait(500);
  assert.ok(env.sheets()[1].includes('font-family:"Tahoma"'), "late stylesheet processed incrementally");

  // --- 8. editors: found automatically, protected from forced size, late fonts deferred ---------------------------------
  env = setup({ settings: undefined, bf: BF, editor: true });
  await wait(500);
  const [b8, s8] = env.sheets();
  const PROXY = ':is(textarea,[contenteditable],[role="textbox"])[autocorrect="off"][spellcheck="false"]';
  assert.ok(b8.includes("@scope (:root) to (" + PROXY + ",:has(> " + PROXY + ")"), "boundary is the hidden input element, no class names needed");
  assert.ok(/@scope[^{]*\.monaco-editor,\.cm-editor,\.CodeMirror,\.ace_editor,\.xterm\)\{pre,code/.test(b8), "mono defaults are scoped away from editors");
  assert.ok(/@scope[^{]*\{code\.hl[^}]*font-size:13px/.test(s8), "page-derived mono rules are scoped away from editors too");
  assert.ok(b8.includes("@keyframes rme-seen") && b8.includes(PROXY + "{animation:rme-seen .001s}"), "detector for editors that appear later");
  assert.ok(!b8.includes('@font-face'), "nothing is declared up front for a site without hints");
  assert.ok(!b8.includes('@font-face{font-family:"Consolas"'), "the chosen font itself needs no rule");
  assert.ok(!s8.includes('"Editor Only Mono"'), "late monospace font found inside an editor is NOT swapped under it");
  env.w.__onMessage({ type: "rme:report" }, {}, r => (resp = r));
  assert.strictEqual(JSON.stringify(resp.editors), '[{"sample":"div.monaco-editor","count":1}]', "report names the editor element");
  assert.strictEqual(resp.protect, true);
  assert.strictEqual(JSON.stringify(resp.deferred), '["Editor Only Mono"]');
  assert.strictEqual(env.w.__sent[0] && env.w.__sent[0].type, "rme:pageStart", "top frame announces pageStart to reset tab badge/state");
  assert.strictEqual(JSON.stringify(env.w.__sent.filter(m => m.type === "rme:learn")), '[{"type":"rme:learn","host":"site.test","names":["Editor Only Mono"]}]', "late editor font is reported for learning, with its site");

  // changing settings while the editor is open must not swap the font under it either
  env.listeners.forEach(fn => fn({ rmeSettings: {} }, "local"));
  await wait(300);
  assert.ok(!env.sheets()[0].includes('"Editor Only Mono"') && !env.sheets()[1].includes('"Editor Only Mono"'), "still left alone for the rest of this page's life");

  // next visit: the site's hint puts the editor's font into the base sheet, before any page script runs
  env = setup({ settings: undefined, bf: BF, hints: { "site.test": ["Editor Only Mono", "Consolas"] }, editor: true });
  await wait(500);
  assert.ok(env.sheets()[0].includes('@font-face{font-family:"Editor Only Mono"') && env.sheets()[0].includes('local("Consolas")'), "hinted font is applied from the first paint");
  assert.ok(!env.sheets()[0].includes('@font-face{font-family:"Consolas"'), "the chosen font itself needs no rule");
  env.w.__onMessage({ type: "rme:report" }, {}, r => (resp = r));
  assert.strictEqual(resp.deferred.length, 0, "so nothing is left over for the editor");
  assert.strictEqual(env.w.__sent.filter(m => m.type === "rme:learn").length, 0, "and nothing is learned twice");
  env = setup({ settings: undefined, bf: BF, hints: { "other.test": ["Editor Only Mono"] }, editor: true });
  await wait(400);
  assert.ok(!env.sheets()[0].includes('"Editor Only Mono"'), "hints are per site");

  // an editor with NO known class that mounts after load: its hidden input announces it
  env = setup({ settings: undefined, bf: BF, editor: true });
  await wait(400);
  const mount = env.w.document.createElement("div");
  mount.innerHTML = '<div class="a"><div class="b"><div class="lines" style="font-family: \'Brand New Mono\', monospace">x</div><textarea autocorrect="off" spellcheck="false"></textarea></div></div>';
  env.w.document.body.appendChild(mount);
  const ta = mount.querySelector("textarea");
  const seen = new env.w.Event("animationstart", { bubbles: true });
  seen.animationName = "rme-seen";
  ta.dispatchEvent(seen);
  await wait(100);
  assert.ok(env.w.__sent.some(m => m.names && m.names.includes("Brand New Mono")), "unknown editor found through its hidden input, font learned");
  assert.ok(!env.sheets()[1].includes('"Brand New Mono"'), "and not swapped under it");

  // text boxes are not forced unless the user opts in
  env = setup({ settings: { version: 4, mono: { textarea: true } }, bf: BF });
  await wait(300);
  assert.ok(env.sheets()[0].includes("code *,textarea{"), "textarea forcing is opt-in");

  // the base sheet does not grow with the font list: 20 listed fonts or 520, the same
  const many = n => ({ manualFonts: Array.from({ length: n }, (_, i) => ({ name: `Listed Font ${i}`, category: i % 2 ? "mono" : "sans" })) });
  const small = setup({ settings: many(20), bf: BF });
  const large = setup({ settings: many(500), bf: BF });
  await wait(400);
  assert.strictEqual(small.sheets()[0], large.sheets()[0], "base sheet is independent of the list size");
  assert.strictEqual(small.sheets()[1], large.sheets()[1], "and so is the site sheet, as long as the page does not use them");

  // protection switched off for this site, and globally
  env = setup({ settings: { version: 4, editors: { offSites: ["site.test"] } }, bf: BF, editor: true });
  await wait(400);
  assert.ok(!env.sheets()[0].includes("@scope") && !env.sheets()[0].includes("rme-seen"), "site switch turns protection off");
  env.w.__onMessage({ type: "rme:report" }, {}, r => (resp = r));
  assert.strictEqual(resp.siteOff, true);
  env = setup({ settings: { version: 4, editors: { protect: false } }, bf: BF, editor: true });
  await wait(400);
  assert.ok(!env.sheets()[0].includes("@scope"), "global switch turns protection off");

  // custom mono font + editor: comma-separated extra selectors work, Visit 1 protects/learns, Visit 2 applies custom font from base sheet
  env = setup({
    settings: { version: 4, fonts: { mono: { mode: "custom", custom: "JetBrains Mono" } }, editors: { selectors: [".ed-a, .ed-b"] } },
    bf: BF,
    editor: true
  });
  await wait(500);
  assert.ok(env.sheets()[0].includes("@scope (:root) to (") && env.sheets()[0].includes(".ed-a, .ed-b"), "comma-separated protected selector keeps @scope active");
  assert.ok(!env.sheets()[1].includes('"Editor Only Mono"'), "Visit 1 does not swap editor font under running editor");
  assert.ok(env.w.__sent.some(m => m.names && m.names.includes("Editor Only Mono")), "Visit 1 learns editor font");

  // late stylesheet or late FontFace added while an editor is already mounted must also defer mono fonts instead of swapping mid-session
  const lateEdStyle = env.w.document.createElement("style");
  lateEdStyle.textContent = ".late-ed-box { font-family: 'Late Sheet Mono', monospace; }";
  env.w.document.head.appendChild(lateEdStyle);
  env.w.__fonts.push({ family: "Late JS Mono", weight: "400", style: "normal", stretch: "normal" });
  await wait(400);
  assert.ok(!env.sheets()[1].includes('"Late Sheet Mono"') && !env.sheets()[1].includes('"Late JS Mono"'), "late mono stylesheet/FontFace does not swap while editor is mounted");
  assert.ok(env.w.__sent.some(m => m.names && m.names.includes("Late Sheet Mono")) && env.w.__sent.some(m => m.names && m.names.includes("Late JS Mono")), "late mono fonts are learned for next load");

  // Visit 2 with custom mono font applies the learned editor font from base sheet at document_start
  env = setup({
    settings: { version: 4, fonts: { mono: { mode: "custom", custom: "JetBrains Mono" } } },
    bf: BF,
    hints: { "site.test": ["Editor Only Mono"] },
    editor: true
  });
  await wait(500);
  assert.ok(env.sheets()[0].includes('@font-face{font-family:"Editor Only Mono"') && env.sheets()[0].includes('local("JetBrains Mono")') && env.sheets()[0].includes("size-adjust:81.25%"), "Visit 2 applies user custom mono font cleanly from base sheet");

  // --- 9. Security & DoS hardening: CSS prop injection, cyclic @import, spoofed animationstart, large @font-face batch ---
  env = setup({ settings: undefined, bf: BF, editor: true });
  await wait(400);
  // Spoofed rme-seen animationstart on document.body must be ignored
  const fakeDiv = env.w.document.createElement("div");
  fakeDiv.innerHTML = '<div style="font-family: \'Spoofed Body Mono\', monospace">fake</div>';
  env.w.document.body.appendChild(fakeDiv);
  const spoofEv = new env.w.Event("animationstart", { bubbles: true });
  spoofEv.animationName = "rme-seen";
  env.w.document.body.dispatchEvent(spoofEv);
  await wait(100);
  assert.ok(!env.w.__sent.some(m => m.names && m.names.includes("Spoofed Body Mono")), "spoofed rme-seen on document.body is ignored");

  // Escaped CSS custom property name injection (--x{} -> unescaped by CSSStyleDeclaration) must be blocked
  const injStyle = env.w.document.createElement("style");
  injStyle.textContent = ':root { --font-evil\\7b color\\3a red\\7d: "Inter", sans-serif; }';
  env.w.document.head.appendChild(injStyle);
  // Large batch of @font-face rules must be deleted cleanly without quadratic stall
  const manyFaces = env.w.document.createElement("style");
  manyFaces.textContent = Array.from({ length: 200 }, (_, i) => `@font-face { font-family: "Open Sans"; src: url(f${i}.woff2); }`).join("\n");
  env.w.document.head.appendChild(manyFaces);
  // Cyclic @import stylesheets must not hang or overflow stack
  const cycA = { cssRules: [] };
  const cycB = { cssRules: [{ styleSheet: cycA, get type() { return 3; } }] };
  cycA.cssRules.push({ styleSheet: cycB, get type() { return 3; } });
  Object.defineProperty(env.w.document, "adoptedStyleSheets", {
    get: () => [cycA, ...env.adopted()],
    set: () => {},
    configurable: true
  });
  await wait(350);
  assert.ok(!env.sheets()[1].includes("color:red") && !env.sheets()[1].includes("--font-evil"), "escaped custom property CSS injection blocked");
  assert.strictEqual(manyFaces.sheet.cssRules.length, 0, "overridden @font-face batch removed cleanly");

  // --- 10. Reserved system keywords (-apple-system, BlinkMacSystemFont) are never emitted as @font-face rules ---
  const sysStyle = env.w.document.createElement("style");
  sysStyle.textContent = '.apple-btn { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; } .quoted-sys { font-family: "-apple-system", sans-serif; }';
  env.w.document.head.appendChild(sysStyle);
  await wait(350);
  const sysCss = env.sheets()[1];
  assert.ok(!/@font-face\{font-family:"-apple-system"/i.test(sysCss) && !/@font-face\{font-family:"BlinkMacSystemFont"/i.test(sysCss), "no invalid/reserved @font-face generated for -apple-system or BlinkMacSystemFont");
  assert.ok(sysCss.includes(".apple-btn") && sysCss.includes('font-family:"Verdana", sans-serif!important'), "selector starting with -apple-system is mirrored directly");

  // --- 11. Modern CSS Nesting, :where(:root)/:host vars, and open Shadow DOM stylesheet scanning ---
  const modEnv = setup({ settings: undefined, bf: BF });
  await wait(350);
  // Simulate nested CSSStyleRule (rule.cssRules inside a CSSStyleRule) + :where(:root) vars + open shadowRoot sheet
  const mkRule = o => {
    Object.defineProperty(o, "cssRules", { value: o.cssRules || null, configurable: true });
    return Object.setPrototypeOf(o, modEnv.w.CSSStyleRule.prototype);
  };
  const nestedChild = mkRule({
    selectorText: "& .nested-sys",
    style: { fontFamily: "system-ui, sans-serif", length: 0, getPropertyValue: () => "" }
  });
  const nestedNamed = mkRule({
    selectorText: ".nested-card",
    style: { fontFamily: '"Nested Display", sans-serif', length: 0, getPropertyValue: () => "" }
  });
  const parentStyleRule = mkRule({
    selectorText: ".outer",
    style: { fontFamily: "", length: 0, getPropertyValue: () => "" },
    cssRules: [nestedChild, nestedNamed]
  });
  const whereVarRule = mkRule({
    selectorText: ":where(:root)",
    style: { fontFamily: "", 0: "--font-modern", length: 1, getPropertyValue: p => p === "--font-modern" ? '"Modern Sans", sans-serif' : "" }
  });
  const modSheet = { cssRules: [parentStyleRule, whereVarRule] };
  const host = modEnv.w.document.createElement("div");
  const sr = host.attachShadow({ mode: "open" });
  const srRule = mkRule({
    selectorText: ":host",
    style: { fontFamily: "", 0: "--font-shadow", length: 1, getPropertyValue: p => p === "--font-shadow" ? '"Shadow Mono", monospace' : "" }
  });
  const srFace = mkRule({
    selectorText: ".sh",
    style: { fontFamily: '"Shadow Face", sans-serif', length: 0, getPropertyValue: () => "" }
  });
  Object.defineProperty(sr, "styleSheets", { value: [{ cssRules: [srRule, srFace] }], configurable: true });
  modEnv.w.document.body.appendChild(host);
  Object.defineProperty(modEnv.w.document, "adoptedStyleSheets", {
    get: () => [modSheet, ...modEnv.adopted()],
    set: () => {},
    configurable: true
  });
  const trig = modEnv.w.document.createElement("style");
  trig.textContent = ".trig { font-family: Arial; }";
  modEnv.w.document.head.appendChild(trig);
  await wait(350);
  const modCss = modEnv.sheets()[1];
  assert.ok(modCss.includes('font-family:"Nested Display"') && modCss.includes('local("Verdana")'), "nested CSSStyleRule font is extracted and overridden");
  assert.ok(!/(^|[},\n])&\s*\.nested-sys/.test(modCss) && modCss.includes(":is(.outer) .nested-sys"), "nested & selector resolves against parent selector safely");
  assert.ok(modCss.includes('--font-modern:"Verdana", sans-serif!important'), ":where(:root) custom property is overridden");
  assert.ok(modCss.includes('font-family:"Shadow Face"') && modCss.includes('font-family:"Shadow Mono"'), "open shadowRoot stylesheets are scanned and overridden by family name");
  assert.ok(!/(^|[}\n]):host\{/.test(modCss), "inert :host custom property rule is not emitted into document stylesheet");

  // --- 12. Mirrored textareas: protected when mono.textarea is off, synced cleanly when mono.textarea is on ---
  const mirOff = setup({ settings: { version: 4, mono: { textarea: false } }, bf: BF, editor: true });
  await wait(350);
  assert.ok(mirOff.sheets()[0].includes(":has(> textarea):has(> :is([animating-caret],[data-before][data-after]))"), "caret-mirror containers are protected by @scope when textarea forcing is off");

  const mirOn = setup({ settings: { version: 4, mono: { textarea: true } }, bf: BF, editor: true });
  const wrap = mirOn.w.document.createElement("div");
  wrap.innerHTML =
    '<textarea class="ITIRGe"></textarea>' +
    '<div class="CEpIFc" data-before="fff" data-after="fff" aria-hidden="true" animating-caret=""></div>' +
    '<div class="backdrop" aria-hidden="true" style="white-space: pre-wrap;">fff</div>' +
    '<button type="button" aria-hidden="true"><svg></svg></button>';
  mirOn.w.document.body.appendChild(wrap);
  const taEl = wrap.querySelector("textarea");
  const backdrop = wrap.querySelector(".backdrop");
  const iconBtn = wrap.querySelector("button");
  const rect = { left: 10, top: 20, width: 300, height: 24 };
  taEl.getBoundingClientRect = () => rect;
  backdrop.getBoundingClientRect = () => rect;
  iconBtn.getBoundingClientRect = () => rect;
  await wait(350);
  const mirBase = mirOn.sheets()[0];
  assert.ok(mirBase.includes("code *,textarea{") && mirBase.includes("[animating-caret],[data-before][data-after]") && mirBase.includes("font-variant-ligatures:none!important;font-kerning:none!important"), "mono.textarea syncs caret mirrors and disables ligatures/kerning drift");
  assert.ok(!mirBase.includes(":has(> textarea):has(> :is([animating-caret],[data-before][data-after]))"), "caret mirrors are NOT excluded from @scope when mono.textarea is enabled");
  assert.strictEqual(backdrop.hasAttribute("data-rme-mirror"), true, "overlapping pre-wrapped backdrop mirror is tagged for sync");
  assert.strictEqual(iconBtn.hasAttribute("data-rme-mirror"), false, "icon button in the same wrapper is left untouched");

  // --- 13. Programmatic JS FontFace shadowing, quote stripping, loadingdone DOM resample, and turnOff cleanup ---
  const sitePlayfair = { family: '"Playfair Display"', weight: "400", style: "normal", stretch: "normal", status: "loaded", __js: true };
  const siteAleo = { family: "Aleo", weight: "400", style: "normal", stretch: "normal", status: "loading", __js: true };
  const siteIcon = { family: "FontAwesome", weight: "400", style: "normal", stretch: "normal", status: "loaded", __js: true };
  const jsEnv = setup({ settings: undefined, bf: BF, fonts: [sitePlayfair, siteAleo, siteIcon] });
  await wait(400);

  const shadows1 = jsEnv.w.__fonts.filter(f => f.source && String(f.source).startsWith('local("'));
  assert.ok(shadows1.some(f => f.family === "Playfair Display" && f.source.includes('local("Georgia")')), "unquoted JS shadow injected for quoted programmatic FontFace");
  assert.ok(!shadows1.some(f => /FontAwesome/i.test(f.family)), "icon JS FontFace is not shadowed");
  assert.ok(!shadows1.some(f => f.family === "Aleo"), "loading/unclassified JS FontFace waits until loaded and matched to DOM fallback");

  // Late expanded/virtualized specimen appears with inline fallback stack and Aleo finishes loading
  const lateSpec = jsEnv.w.document.createElement("div");
  lateSpec.setAttribute("style", "font-family: Aleo, Georgia, serif");
  lateSpec.textContent = "Specimen";
  jsEnv.w.document.body.appendChild(lateSpec);
  siteAleo.status = "loaded";
  (jsEnv.w.__fontListeners.loadingdone || []).forEach(fn => fn({}));
  await wait(400);

  const shadows2 = jsEnv.w.__fonts.filter(f => f.source && String(f.source).startsWith('local("'));
  assert.ok(shadows2.some(f => f.family === "Aleo" && f.source.includes('local("Georgia")')), "loadingdone triggers resample so unclassified late specimen JS FontFace is shadowed");
  assert.ok(jsEnv.w.__fonts.indexOf(shadows2.find(f => f.family === "Aleo")) > jsEnv.w.__fonts.indexOf(siteAleo), "shadow FontFace sits after the site's JS FontFace");

  // SPA navigation/language switch re-adds a fresh FontFace instance for an already-shadowed family: shadow must move after it
  const reAddedPlayfair = { family: '"Playfair Display"', weight: "400", style: "normal", stretch: "normal", status: "loaded", __js: true };
  jsEnv.w.__fonts.push(reAddedPlayfair);
  (jsEnv.w.__fontListeners.loadingdone || []).forEach(fn => fn({}));
  await wait(250);
  const pfShadow = jsEnv.w.__fonts.find(f => f.family === "Playfair Display" && f.source && String(f.source).startsWith('local("'));
  assert.ok(pfShadow && jsEnv.w.__fonts.indexOf(pfShadow) > jsEnv.w.__fonts.indexOf(reAddedPlayfair), "shadow FontFace is re-promoted after SPA re-added FontFace");

  // Disabling the extension removes our JS FontFace shadows while preserving the site's own FontFace entries
  jsEnv.store.settings = { enabled: false };
  jsEnv.listeners.forEach(fn => fn({ rmeSettings: {} }, "local"));
  await wait(200);
  const remaining = jsEnv.w.__fonts;
  assert.ok(remaining.includes(sitePlayfair) && remaining.includes(siteAleo), "disabling preserves the site's original JS FontFace entries");
  assert.ok(!remaining.some(f => f.source && String(f.source).startsWith('local("')), "disabling removes all injected JS FontFace shadows");

  // --- 14. Live report polling throttles repeated DOM scans while non-live reports compute fresh state ---
  const repEnv = setup({ settings: undefined, bf: BF });
  await wait(400);
  let rLive1, rLive2, rFresh;
  repEnv.w.__onMessage({ type: "rme:report", live: true }, {}, r => (rLive1 = r));
  const probeEl = repEnv.w.document.createElement("div");
  probeEl.setAttribute("style", "font-family: 'Live Probe Display'");
  probeEl.textContent = "probe";
  repEnv.w.document.body.appendChild(probeEl);
  repEnv.w.__onMessage({ type: "rme:report", live: true }, {}, r => (rLive2 = r));
  assert.strictEqual(rLive2, rLive1, "live poll within 900ms returns cached report without re-walking DOM");
  repEnv.w.__onMessage({ type: "rme:report" }, {}, r => (rFresh = r));
  assert.ok(rFresh !== rLive1 && rFresh.unknown.some(u => u.name === "Live Probe Display"), "non-live report recomputes and detects newly added unknown font");

  // Non-stylesheet <link rel="preload"> load events do not schedule CSSOM rescans
  const lazySt = repEnv.w.document.createElement("style");
  lazySt.textContent = ".preload-skip { font-family: Tahoma, sans-serif; }";
  repEnv.w.document.head.appendChild(lazySt);
  const preload = repEnv.w.document.createElement("link");
  preload.rel = "preload";
  preload.as = "script";
  repEnv.w.document.head.appendChild(preload);
  preload.dispatchEvent(new repEnv.w.Event("load", { bubbles: false }));
  await wait(80);
  assert.ok(!repEnv.sheets()[1].includes("Tahoma"), "preload link load does not trigger immediate rescan before MutationObserver");
  await wait(120);
  assert.ok(repEnv.sheets()[1].includes("Tahoma"), "MutationObserver for <style> still picks up the stylesheet afterwards");

  // --- 15. Shorthand `font: ... var(...)` triggers targeted varSels sampling & unknown counts stay accurate ---
  const varEnv = setup({ settings: undefined, bf: BF });
  await wait(400);
  const shRule = {
    selectorText: ".sh-var",
    style: { fontFamily: "", font: "16px var(--sh-f)", length: 0, getPropertyValue: () => "" }
  };
  Object.setPrototypeOf(shRule, varEnv.w.CSSStyleRule.prototype);
  const shSheet = { cssRules: [shRule] };
  Object.defineProperty(varEnv.w.document, "adoptedStyleSheets", {
    get: () => [shSheet, ...varEnv.adopted()],
    set: () => {},
    configurable: true
  });
  const shEl = varEnv.w.document.createElement("p");
  shEl.className = "sh-var";
  shEl.textContent = "shorthand var";
  varEnv.w.document.body.appendChild(shEl);
  // Mock computed style for .sh-var so getComputedStyle sees the resolved custom stack
  const origGCS = varEnv.w.getComputedStyle.bind(varEnv.w);
  varEnv.w.getComputedStyle = el => el === shEl ? { fontFamily: '"ShorthandVarFace", sans-serif' } : origGCS(el);
  const shTrig = varEnv.w.document.createElement("style");
  shTrig.textContent = ".sh-trig { font-family: Arial; }";
  varEnv.w.document.head.appendChild(shTrig);
  await wait(400);
  assert.ok(varEnv.sheets()[1].includes('font-family:"ShorthandVarFace"'), "font shorthand with var() queues selector in varSels for sampling");

  // Repeated unknown elements count accurately while deduplicating getComputedStyle calls
  for (let i = 0; i < 3; i++) {
    const dup = varEnv.w.document.createElement("span");
    dup.className = "unk-dup";
    dup.textContent = `u${i}`;
    varEnv.w.document.body.appendChild(dup);
  }
  const realGCS2 = origGCS;
  let dupCalls = 0;
  varEnv.w.getComputedStyle = el => {
    if (el && el.className === "unk-dup") { dupCalls++; return { fontFamily: '"Dup Unknown"' }; }
    return el === shEl ? { fontFamily: '"ShorthandVarFace", sans-serif' } : realGCS2(el);
  };
  let dupRep;
  varEnv.w.__onMessage({ type: "rme:report" }, {}, r => (dupRep = r));
  const dupEntry = dupRep.unknown.find(u => u.name === "Dup Unknown");
  assert.strictEqual(dupEntry && dupEntry.count, 3, "deduplicated unknown counting preserves total element count");
  assert.strictEqual(dupCalls, 1, "identical sibling elements invoke getComputedStyle only once in findUnknownFonts");

  // --- 16. Pending-substitution `font: var(...)` + unclassified variable @font-face in deep blockquote + trackOwnFaces stability ---
  const pendEnv = setup({ settings: undefined, bf: BF });
  await wait(400);
  const pendHost = pendEnv.w.document.createElement("div");
  pendHost.innerHTML = '<div><div><blockquote class="pend-bq">Quote text</blockquote></div></div>';
  pendEnv.w.document.body.appendChild(pendHost);
  const bqEl = pendHost.querySelector("blockquote.pend-bq");
  const termoliRule = {
    style: { getPropertyValue: p => p === "font-family" ? "Termoli" : "" },
    get type() { return 5; }
  };
  Object.setPrototypeOf(termoliRule, pendEnv.w.CSSFontFaceRule.prototype);
  const bqRule = {
    selectorText: ".pend-bq",
    // Blink pending-substitution shorthand expands to empty longhands with style.length >= 12 and "font-family:" in cssText
    style: { fontFamily: "", font: "", length: 17, cssText: "font-family: ; letter-spacing: normal;", getPropertyValue: () => "" }
  };
  Object.setPrototypeOf(bqRule, pendEnv.w.CSSStyleRule.prototype);
  const pendSheet = { cssRules: [termoliRule, bqRule], deleteRule(i) { this.cssRules.splice(i, 1); } };
  Object.defineProperty(pendEnv.w.document, "adoptedStyleSheets", {
    get: () => [pendSheet, ...pendEnv.adopted()],
    set: () => {},
    configurable: true
  });
  const origPendGCS = pendEnv.w.getComputedStyle.bind(pendEnv.w);
  pendEnv.w.getComputedStyle = el => el === bqEl ? { fontFamily: 'Termoli, "Georgia", serif' } : origPendGCS(el);
  pendEnv.w.__fonts.push(
    { family: "Termoli", weight: "1 1000", style: "normal", stretch: "normal" },
    { family: "Termoli", weight: "1 1000", style: "italic", stretch: "normal" }
  );
  // Trigger rescan + loadingdone
  const pendTrig = pendEnv.w.document.createElement("style");
  pendTrig.textContent = ".pend-trig { font-family: Arial; }";
  pendEnv.w.document.head.appendChild(pendTrig);
  (pendEnv.w.__fontListeners.loadingdone || []).forEach(fn => fn({}));
  await wait(450);

  const pendSite = pendEnv.sheets()[1];
  assert.ok(pendSite.includes('@font-face{font-family:"Termoli";font-weight:1 1000;font-style:normal;src:local("Georgia")'), "unclassified variable face in deep blockquote is discovered via pending font: var(...) and overridden as serif");
  assert.ok(pendSite.includes('@font-face{font-family:"Termoli";font-weight:600 1000;font-style:italic;src:local("Georgia Bold Italic")'), "italic variable bold half replicated cleanly");
  assert.deepStrictEqual(pendSheet.cssRules, [bqRule], "page @font-face rule for Termoli is deleted");

  // Rebuilding siteSink with equal document.fonts count + loadingdone must not duplicate 1 599 / 600 1000 rules
  const trackEnv = setup({ settings: undefined, bf: BF, fonts: [
    { family: "Open Sans", weight: "1 1000", style: "normal", stretch: "normal" }
  ] });
  await wait(350);
  const faceBefore = (trackEnv.sheets()[1].match(/font-weight:1 599/g) || []).length;
  assert.strictEqual(faceBefore, 1, "initial split rule emitted once");
  // Simulate Blink recreating CSSFontFace objects from siteSink during replaceSync without changing document.fonts.size
  const origReplace = trackEnv.adopted()[1].replaceSync.bind(trackEnv.adopted()[1]);
  trackEnv.adopted()[1].replaceSync = css => {
    origReplace(css);
    trackEnv.w.__fonts.splice(0, trackEnv.w.__fonts.length,
      { family: "Open Sans", weight: "1 599", style: "normal", stretch: "normal" }
    );
  };
  const extraSel = trackEnv.w.document.createElement("style");
  extraSel.textContent = ".eq-sel { font-family: system-ui, sans-serif; }";
  trackEnv.w.document.head.appendChild(extraSel);
  await wait(250);
  (trackEnv.w.__fontListeners.loadingdone || []).forEach(fn => fn({}));
  await wait(250);
  const faceAfter = (trackEnv.sheets()[1].match(/font-weight:1 599/g) || []).length;
  assert.strictEqual(faceAfter, 1, "trackOwnFaces marks recreated FontFaces even when fonts.size does not grow");

  // --- 17. Typed OM (styleMap / computedStyleMap) fast paths and SVG subtree skipping ---
  let styleMapChecked = false, csmCalls = 0;
  const omEnv = setup({
    settings: undefined,
    bf: BF,
    beforeEval: w => {
      w.Element.prototype.computedStyleMap = function () {
        csmCalls++;
        const el = this;
        return {
          get: prop => prop === "font-family" && el.classList && el.classList.contains("csm-target")
            ? { toString: () => '"TypedOMFace", sans-serif' }
            : null
        };
      };
    }
  });
  await wait(350);
  const omTarget = omEnv.w.document.createElement("p");
  omTarget.className = "csm-target";
  omTarget.textContent = "typed om";
  const svgTree = omEnv.w.document.createElement("svg");
  svgTree.innerHTML = '<g><text style="font-family: \'SvgHiddenFace\', serif">hi</text></g>';
  omEnv.w.document.body.append(svgTree, omTarget);
  const smRule = {
    selectorText: ".csm-target",
    style: { fontFamily: "", font: "", length: 14, get cssText() { throw new Error("styleMap should avoid cssText"); }, getPropertyValue: () => "" },
    styleMap: { has: prop => { if (prop === "font-family") { styleMapChecked = true; return true; } return false; } }
  };
  Object.setPrototypeOf(smRule, omEnv.w.CSSStyleRule.prototype);
  const smSheet = { cssRules: [smRule] };
  Object.defineProperty(omEnv.w.document, "adoptedStyleSheets", {
    get: () => [smSheet, ...omEnv.adopted()],
    set: () => {},
    configurable: true
  });
  const smTrig = omEnv.w.document.createElement("style");
  smTrig.textContent = ".sm-trig { font-family: Arial; }";
  omEnv.w.document.head.appendChild(smTrig);
  await wait(400);
  assert.strictEqual(styleMapChecked, true, "rule.styleMap.has('font-family') replaces cssText serialization");
  assert.ok(csmCalls > 0 && omEnv.sheets()[1].includes('font-family:"TypedOMFace"'), "computedStyleMap resolves pending var font stacks");
  assert.ok(!omEnv.sheets()[1].includes("SvgHiddenFace"), "SVG subtrees are skipped cleanly");

  // --- 18. Visit-2+ site font pre-declaration in baseSink, non-duplication in siteSink, and icon safeguard ---
  const v2Env = setup({
    settings: { manualFonts: [{ name: "OldIcon", category: "ignore" }] },
    bf: BF,
    hints: { "www.site.test": ["Editor Only Mono"] },
    siteFonts: {
      "www.site.test": [
        ["Whitney", "sans"],
        ["Termoli", "serif", "1 1000", "normal", "normal"],
        ["OldIcon", "sans"]
      ]
    }
  });
  await wait(400);
  const [v2Base, v2Site] = v2Env.sheets();
  assert.ok(v2Base.includes('@font-face{font-family:"Whitney"') && v2Base.includes('local("Verdana")'), "cached site sans font (including www/apex sibling) declared in baseSink at document_start");
  assert.ok(v2Base.includes('@font-face{font-family:"Termoli";font-weight:1 1000;font-style:normal;src:local("Georgia")'), "cached variable font range pre-declared in baseSink");
  assert.ok(v2Base.includes('@font-face{font-family:"Editor Only Mono"') && v2Base.includes('local("Consolas")'), "www/apex sibling editor hint pre-declared in baseSink on first entry");
  assert.ok(!v2Site.includes('@font-face{font-family:"Whitney"'), "siteSink skips duplicating faces already declared in baseSink");
  assert.ok(!v2Base.includes("OldIcon"), "stale cached font now marked Icon/Ignore is excluded from baseSink");
  const cacheMsgs = v2Env.w.__sent.filter(m => m.type === "rme:cacheFonts").flatMap(m => m.entries.map(e => e[0]));
  assert.ok(cacheMsgs.includes("Open Sans"), "Visit 1/uncached webfonts are flushed to rme:cacheFonts");
  assert.ok(!cacheMsgs.includes("Segoe UI") && !cacheMsgs.includes("Times New Roman"), "fallback-only CSS stack names without @font-face are not cached into rmeSiteFonts");

  // Visit 1 pre-DOMContentLoaded interception: once body appears while readyState is loading, <head> CSS scans before DOMContentLoaded
  let dclReady = "loading";
  const v1EarlyEnv = setup({
    settings: undefined,
    bf: BF,
    beforeEval: w => {
      Object.defineProperty(w.document, "readyState", { get: () => dclReady, configurable: true });
      const origBody = w.document.body;
      let curBody = null;
      Object.defineProperty(w.document, "body", { get: () => curBody, configurable: true });
      setTimeout(() => {
        curBody = origBody;
        const tmp = w.document.createElement("div");
        w.document.documentElement.appendChild(tmp);
        tmp.remove();
      }, 25);
    }
  });
  await wait(120);
  assert.ok(v1EarlyEnv.sheets()[1].includes('@font-face{font-family:"Open Sans"'), "Visit 1 scans <head> CSS before DOMContentLoaded once body opens");
  dclReady = "complete";

  // --- 19. Pending stylesheet gating (empty-href placeholders ignored), body <style> observation, and SPA nav resample ---
  let pendingReady = "loading";
  const pendLinkEnv = setup({
    settings: undefined,
    bf: BF,
    beforeEval: w => {
      Object.defineProperty(w.document, "readyState", { get: () => pendingReady, configurable: true });
      // Simulate real external stylesheet still downloading (sheet === null, non-empty href)
      const extLink = w.document.createElement("link");
      extLink.rel = "stylesheet";
      extLink.setAttribute("href", "https://cdn.site.test/app.css");
      w.document.head.appendChild(extLink);
      // Simulate unstyled body returning browser default serif while external CSS is pending
      const origGcs = w.getComputedStyle.bind(w);
      w.getComputedStyle = el => el === w.document.body && pendingReady === "loading"
        ? { fontFamily: '"Times New Roman"' }
        : el === w.document.body ? { fontFamily: "sans-serif" } : origGcs(el);
    }
  });
  await wait(120);
  assert.ok(!pendLinkEnv.sheets()[1].includes("html,body{font-family:\"Georgia\""), "bodyCat does not lock to serif while external <link> stylesheet is pending");

  // External link finishes loading; add an empty-href placeholder link like GitHub uses; body now has sans stack
  const extLink = pendLinkEnv.w.document.querySelector('link[href="https://cdn.site.test/app.css"]');
  Object.defineProperty(extLink, "sheet", { value: { cssRules: [] }, configurable: true });
  const emptyLink = pendLinkEnv.w.document.createElement("link");
  emptyLink.rel = "stylesheet";
  pendLinkEnv.w.document.head.appendChild(emptyLink);
  pendingReady = "interactive";
  extLink.dispatchEvent(new pendLinkEnv.w.Event("load", { bubbles: false }));
  await wait(120);
  assert.ok(pendLinkEnv.sheets()[1].includes('html,body{font-family:"Verdana", sans-serif!important}'), "empty-href placeholder links do not block bodyCat lock once real stylesheets finish");
  pendingReady = "complete";

  // Late JS-injected site CSS before load must not leave bodyCat permanently locked to the browser default serif (fontpair.design case)
  let lateReady = "loading";
  const lateStyleEnv = setup({
    settings: undefined,
    bf: BF,
    beforeEval: w => {
      Object.defineProperty(w.document, "readyState", { get: () => lateReady, configurable: true });
      const origGcs = w.getComputedStyle.bind(w);
      w.getComputedStyle = el => el === w.document.body && lateReady === "loading"
        ? { fontFamily: '"Times New Roman"' }
        : el === w.document.body ? { fontFamily: "sans-serif" } : origGcs(el);
    }
  });
  await wait(120);
  assert.ok(!lateStyleEnv.sheets()[1].includes('html,body{font-family:"Times New Roman"'), "default serif body is not locked during loading");
  const lateSiteStyle = lateStyleEnv.w.document.createElement("style");
  lateSiteStyle.textContent = "body { font-family: Geist, sans-serif; }";
  lateStyleEnv.w.document.head.appendChild(lateSiteStyle);
  lateReady = "interactive";
  lateStyleEnv.w.document.dispatchEvent(new lateStyleEnv.w.Event("DOMContentLoaded"));
  await wait(200);
  assert.ok(lateStyleEnv.sheets()[1].includes('html,body{font-family:"Verdana", sans-serif!important}'), "bodyCat resolves after site CSS and DOMContentLoaded");

  // Direct <style> added inside <body> is observed incrementally, and SPA navigatesuccess resamples newly rendered elements
  const bodyStyle = pendLinkEnv.w.document.createElement("style");
  bodyStyle.textContent = ".body-chunk { font-family: 'BodyChunkSans', sans-serif; }";
  pendLinkEnv.w.document.body.appendChild(bodyStyle);
  await wait(220);
  assert.ok(pendLinkEnv.sheets()[1].includes('font-family:"BodyChunkSans"'), "direct <style> inserted into <body> is picked up");

  // Simulate SPA navigation via Navigation API event (navigatesuccess) without any new <style> in <head>
  let navCb = null;
  const spaEnv = setup({
    settings: undefined,
    bf: BF,
    beforeEval: w => {
      w.navigation = { addEventListener: (ev, fn) => { if (ev === "navigatesuccess") navCb = fn; } };
    }
  });
  await wait(300);
  spaEnv.w.history.pushState({}, "", "/issues");
  const spaNode = spaEnv.w.document.createElement("p");
  spaNode.textContent = "SPA route content";
  const origSpaGcs = spaEnv.w.getComputedStyle.bind(spaEnv.w);
  spaEnv.w.getComputedStyle = el => el === spaNode ? { fontFamily: '"SpaRouteFont", sans-serif' } : origSpaGcs(el);
  spaEnv.w.document.body.appendChild(spaNode);
  assert.ok(typeof navCb === "function", "listens to Navigation API navigatesuccess for SPA routes");
  navCb();
  await wait(220);
  assert.ok(spaEnv.sheets()[1].includes('font-family:"SpaRouteFont"'), "SPA route transition resamples new route DOM");

  // --- 20. Reversible @font-face deletion restores original & icon fonts live without reload ---
  const revEnv = setup({ settings: undefined, bf: BF });
  await wait(350);
  const revStyle = revEnv.w.document.getElementById("s");
  const getFaceFamilies = () => Array.from(revStyle.sheet.cssRules).filter(r => r.type === 5).map(r => r.style.getPropertyValue("font-family"));
  assert.ok(!getFaceFamilies().some(f => /Open Sans/.test(f)), "Open Sans page @font-face removed while active");
  assert.ok(getFaceFamilies().some(f => /Brand Face/.test(f)), "unknown Brand Face @font-face kept initially");

  // Classify Brand Face as serif -> overridden and deleted; then reclassify as ignore (Icon) -> restored live
  revEnv.store.settings = { manualFonts: [{ name: "Brand Face", category: "serif" }] };
  revEnv.listeners.forEach(fn => fn({ rmeSettings: {} }, "local"));
  await wait(200);
  assert.ok(!getFaceFamilies().some(f => /Brand Face/.test(f)), "manual serif classification removes page @font-face");
  revEnv.store.settings = { manualFonts: [{ name: "Brand Face", category: "ignore" }] };
  revEnv.listeners.forEach(fn => fn({ rmeSettings: {} }, "local"));
  await wait(200);
  assert.ok(getFaceFamilies().some(f => /Brand Face/.test(f)) && !revEnv.sheets()[1].includes('"Brand Face"'), "reclassifying to ignore (Icon) restores original @font-face live");

  // Global disable & site exclude restore all deleted page @font-face rules cleanly, and re-enabling overrides again
  revEnv.store.settings = { enabled: false };
  revEnv.listeners.forEach(fn => fn({ rmeSettings: {} }, "local"));
  await wait(200);
  assert.ok(getFaceFamilies().some(f => /Open Sans/.test(f)), "disabling restores deleted page @font-face rules");
  assert.deepStrictEqual(revEnv.sheets().map(x => x.trim()), ["", ""], "extension CSS cleared on disable");

  revEnv.store.settings = { enabled: true };
  revEnv.listeners.forEach(fn => fn({ rmeSettings: {} }, "local"));
  await wait(200);
  assert.ok(!getFaceFamilies().some(f => /Open Sans/.test(f)) && revEnv.sheets()[1].includes('font-family:"Open Sans"'), "re-enabling overrides and deletes page @font-face again");

  revEnv.store.settings = { excludedSites: ["site.test"] };
  revEnv.listeners.forEach(fn => fn({ rmeSettings: {} }, "local"));
  await wait(200);
  assert.ok(getFaceFamilies().some(f => /Open Sans/.test(f)), "excluding site restores deleted page @font-face rules");

  // --- 21. Live-remeasurable editor promotes late mono font immediately, saves silent hint, and schedules remeasure ---
  const liveEdEnv = setup({
    settings: undefined,
    bf: BF,
    editor: true,
    beforeEval: w => {
      const origSend = w.chrome.runtime.sendMessage;
      w.chrome.runtime.sendMessage = (m, cb) => {
        w.__sent.push(m);
        if (m && m.type === "rme:remeasureEditors") {
          cb && cb({ remeasured: 1, unmeasured: 0 });
          return;
        }
        if (m && m.type !== "rme:remeasureEditors" && cb) cb();
      };
      void origSend;
    }
  });
  await wait(450);
  assert.ok(liveEdEnv.sheets()[1].includes('@font-face{font-family:"Editor Only Mono"') && liveEdEnv.sheets()[1].includes('local("Consolas")'), "live-remeasurable editor applies replacement mono font immediately on Visit 1");
  const liveLearns = liveEdEnv.w.__sent.filter(m => m.type === "rme:learn");
  assert.strictEqual(liveLearns.length, 1, "learns editor font for Visit 2+");
  assert.strictEqual(liveLearns[0].silent, true, "learns silently without triggering reload badge");
  assert.ok(liveEdEnv.w.__sent.some(m => m.type === "rme:remeasureEditors" && m.probeOnly === false), "schedules MAIN-world remeasure pass after updating styles");
  let liveEdRep; liveEdEnv.w.__onMessage({ type: "rme:report" }, {}, r => (liveEdRep = r));
  assert.strictEqual(liveEdRep.deferred.length, 0, "no deferred editor fonts left over");
  assert.strictEqual(liveEdRep.canLiveRemeasure, true, "reports live-remeasure capability");

  // --- 22. Turning off editor protection (edSwitch) clears deferred fonts and applies immediately ---
  const edOffEnv = setup({ settings: undefined, bf: BF, editor: true });
  await wait(450);
  assert.ok(!edOffEnv.sheets()[1].includes('"Editor Only Mono"'), "initially deferred when MAIN remeasure unavailable");
  edOffEnv.store.settings = { version: 4, editors: { offSites: ["site.test"] } };
  edOffEnv.listeners.forEach(fn => fn({ rmeSettings: {} }, "local"));
  await wait(300);
  assert.ok(edOffEnv.sheets()[1].includes('font-family:"Editor Only Mono"'), "turning editor protection off applies deferred font live without reload");

  // --- 23. Variable-resolved generic/system-ui stacks are mirrored to the chosen font ---
  const varGenEnv = setup({ settings: undefined, bf: BF });
  const vgHeading = varGenEnv.w.document.createElement("h2");
  vgHeading.className = "sys-var";
  vgHeading.textContent = "Heading";
  varGenEnv.w.document.body.appendChild(vgHeading);
  const origVgGcs = varGenEnv.w.getComputedStyle.bind(varGenEnv.w);
  varGenEnv.w.getComputedStyle = el => el === vgHeading ? { fontFamily: "system-ui, ui-sans-serif, sans-serif" } : origVgGcs(el);
  const vgStyle = varGenEnv.w.document.createElement("style");
  vgStyle.textContent = ".sys-var { font-family: var(--sys-stack); }";
  varGenEnv.w.document.head.appendChild(vgStyle);
  await wait(400);
  assert.ok(varGenEnv.sheets()[1].includes('.sys-var{font-family:"Verdana", sans-serif!important}'), "var-resolved system-ui stack is forced to the chosen sans font");

  console.log("content.test.js: all checks passed");
})().catch(e => { console.error(e); process.exit(1); });

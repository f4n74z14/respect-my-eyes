# Design snapshot

What the extension does, how, and what each decision costs. Behaviour is covered by the tests in `tests/`. UI layout, toggle placement, spacing tokens, and heavy-site bounds are specified in `UI.md`.

## Components

| File | Role |
| --- | --- |
| `dist/manifest.json` | Manifest V3. Permissions: `storage`, `fontSettings`, `activeTab`, `scripting`, plus `<all_urls>` `host_permissions`. One content script on all URLs and frames, at `document_start`. |
| `dist/background.js` | Service worker. Reads `chrome.fontSettings`, caches it, migrates old storage keys, injects existing open web tabs on install/update via `chrome.scripting.executeScript`, runs `MAIN`-world live editor remeasurement (`rme:remeasureEditors`), stores late-discovered editor monospace fonts per site (silently when live-remeasured, or with a `"!"` badge + opt-in one-shot `editors.autoReload` when unmeasurable). |
| `dist/content.js` | Page script. Pre-declares cached site faces (`rmeSiteFonts`) and editor hints (`rmeHints`, including canonical `www.` / apex siblings) into `baseSink` at `document_start`; preserves deleted page `@font-face` rules (`deletedFaces`) so disabling, excluding a site, or reclassifying an unknown font to `"ignore"` (Icon) restores original fonts live without reload; coordinates with `background.js` (`rme:remeasureEditors`) to promote and live-remeasure editors (`CodeMirror 5`, `CodeMirror 6`, `Ace`, global/AMD `Monaco`) on Visit 1 and live settings toggles while safely deferring only unmeasurable editors (`xterm.js`, closure ESM `Monaco`, or CSP-blocked `MAIN` frames); syncs textarea mirrors; sends `rme:pageStart`, `rme:learn`, `rme:cacheFonts`, and `rme:remeasureEditors`. |
| `dist/common.js` | Shared pure logic: classification, settings (`editors.autoReload` included), per-site hint & font-face cache validators/LRU (`addHints`, `cleanSiteFaces`, `addSiteFaces`), CSS & `FontFace` descriptor builders (`jsFontFaceSpecs`), unified selector-list scanning (`scanSelectorList`). Touches `chrome.*` only in `RME.storage` (serialized write queue). |
| `dist/ui.js` | DOM helpers shared by the popup and settings page, including `refreshBrowserFonts()`. Applies the user's sans and mono fonts to those pages via `--font-ui` / `--font-mono` plus `local()` `@font-face` aliases (`__rme_ui_sans`, `__rme_ui_mono`) so local/PostScript font names resolve too. Without a browser or custom font the system stack stays. |
| `dist/popup.*`, `dist/options.*` | Popup and settings page following `UI.md`. Both keep fonts and controls in sync on `storage.onChanged`, guard against stale own-write echoes, flush pending debounced writes on `pagehide`, refresh missing browser fonts, and expose the `editors.autoReload` toggle; the popup injects `common.js` + `content.js` automatically into pre-existing tabs via `activeTab`/`scripting`, omits reload banners when disabling/excluding/restoring icons or toggling protection on live-remeasurable editors (`canLiveRemeasure: true`), and keeps any residual reload banner interactive above `#app.off`. |
| `dist/ui.css` | Shared styles (Nord palette, light and dark) and radius/layout tokens (`UI.md`), applying `--font-ui` and `--font-mono` across controls and monospace elements (`code`, `pre`, `kbd`, `samp`, `textarea`). Page-specific styles are in `popup.css` and `options.css`. |

Storage (`chrome.storage.local`): `rmeSettings` (user settings), `rmeBrowserFonts` (cache of the browser's font preferences, written by the service worker), `rmeHints` (monospace fonts that editors used, per site) and `rmeSiteFonts` (per-site discovered standard and variable non-editor face descriptors, up to 200 hosts / 32 entries per host, pre-declared at `document_start` on repeat visits). Keys from older builds (`settings`, `browserFonts`) are migrated on update.

## Reading the browser's fonts

Content scripts cannot call `chrome.fontSettings`, so the service worker reads the standard, serif, sans-serif and fixed-width families plus the fixed and default sizes, and caches them. It refreshes on `onFontChanged` and the size events, and skips the write when nothing changed, so tabs are not woken for nothing. Content scripts listen to storage and re-apply live.

Without the API, fallback fonts apply (Arial, Georgia, Courier New).

## Finding font names

Three independent sources, so a font is found however a site declares it:

1. **Stylesheets**, walked through the CSSOM: `@media`, `@supports`, `@layer`, `@import`, CSS Nesting (`CSSStyleRule.cssRules`), open `shadowRoot` stylesheets, and font stacks in custom properties defined on `:root`, `:host`, `:where(:root)`, `html` and `body`. Scanning is incremental per sheet.
2. **Computed styles** of elements, sampled via micro-sliced `MessageChannel` chunks (`setTimeout` fallback) and de-duplicated by tag, class and inline style hash. Covers `var(--x)`, inline styles, open shadow DOM and CORS-blocked stylesheets.
3. **`document.fonts`**, which exposes descriptors even for blocked stylesheets and includes fonts created in JavaScript.

Each family name is classified on its own (icon / sans / serif / mono) by keyword. A name without a keyword inherits the category of the stack's generic fallback. A stack with no generic fallback and an unknown name is reported to the popup as unclassified.

## Replacing fonts

- A family name is overridden with `@font-face { src: local("<your font>") }`: four rules per family (regular, bold, italic, bold italic). The override is by name, so it also covers text the page styles from places we cannot see.
- A page's own `@font-face` rule for a replaced family is deleted where its sheet is readable; each deleted rule's `{ parent, family, cssText }` is kept in `deletedFaces` and re-inserted via `insertRule()` if the extension is disabled, the site is excluded, the user picks that family themselves, or an unknown family is marked `"ignore"` (`Icon`) so original fonts restore live without reload.
- Where it cannot be deleted (blocked sheet), the browser merges faces with identical descriptors and the later one wins. So the descriptors the page declared (`font-weight: 1 1000`, `font-stretch: 25% 151%`...) are read from `document.fonts` and copied into our rules. This is what makes variable fonts replaceable.
- Selectors are mirrored (`!important` rule with the chosen font) only where a name cannot be replaced: stacks made of generic families such as `system-ui`, and monospace stacks (for the forced size). A named stack is replaced by name, which keeps the page's cascade intact; mirroring its selector would reorder the cascade and clobber descendants that set their own icon font (a page rule like `.mce-container *` is the classic case). Selectors ending in `*` are never mirrored. A stack that is purely `sans-serif`, `serif` or `monospace` is skipped, since it already follows the browser (unless a custom font is set).
- `html, body` follow the category detected on the body.
- **JS-created `FontFace` shadowing.** Programmatic `new FontFace(...)` + `document.fonts.add(...)` entries outrank CSS `@font-face` rules in Chromium's font cascade. `content.js` probes each unseen `document.fonts` entry once via `delete()` + re-`add()` (CSS-backed entries return `false`, JS-added entries return `true`), strips stray outer quotes, and injects matching `new FontFace(family, local(...), descriptors)` shadows after them in `document.fonts` (skipping the user's chosen fonts and deferred editor fonts). When an SPA re-adds a fresh JS `FontFace` for an already-shadowed key (for example across route or language switches), `readPageFaces()` immediately re-promotes the existing shadow `FontFace` entries to the end of `document.fonts` without extra allocations. When a newly settled unknown `FontFace` appears, `loadingdone` schedules a rescan and flags a DOM resample so dynamically rendered/virtualized specimens using inline fallback stacks (e.g. `style="font-family: Aleo, Georgia, serif"`) are discovered and shadowed too. All injected `FontFace` shadows are removed cleanly when disabled or excluded.
- All output lives in two constructed stylesheets (a base sheet applied at `document_start` and a site sheet rebuilt on change) plus any tracked JS `FontFace` shadows. They are exempt from page CSP and cheap to replace. A `<style>` fallback exists.

## Code editors

Editors measure the width of a character and cache it, then place the cursor from it. Anything that changes their font or size afterwards moves the cursor away from the text.

**Detection.** Every mainstream editor routes keyboard input through a hidden element with browser "magic" switched off (`autocorrect="off"`, `spellcheck="false"`): a `<textarea>` in Ace, xterm.js, CodeMirror 5 and classic Monaco; a `role="textbox"` element in CodeMirror 6 and Monaco's `EditContext` mode (default since 0.57). Checked against the sources of monaco-editor 0.57, @codemirror/view 6.43, codemirror 5.65, ace-builds 1.45 and @xterm/xterm 6.0. That element and its two nearest ancestors form the boundary, written as one CSS selector list (with `:has()`), plus a fallback list of well-known roots. No class names, no polling, and editors mounted late are covered.

**A late editor** announces itself: its hidden input runs a 1 ms no-op animation from the base sheet, and `animationstart` triggers a look at the fonts inside it (walking open shadow roots up to 2,000 elements).

**Protection.**
- Selector validation splits comma-separated lists and validates each item inside `:is(...)` (Chromium's `CSS.supports("selector(...)")` rejects top-level commas, and `:is(...)` rejects pseudo-elements unsuitable for `@scope` limits).
- Forced monospace size and letter-spacing never reach inside the boundary (`@scope (:root) to (...)`).
- **Live editor remeasurement vs. safe deferral.** When deferred editor fonts appear on Visit 1 (or when editor protection / monospace font settings change live), `content.js` asks `background.js` (`rme:remeasureEditors`) to probe `MAIN` world via `chrome.scripting.executeScript`. If every detected editor exposes a live remeasure hook (`CodeMirror 5` `el.CodeMirror.refresh()`, `CodeMirror 6` `cmView.view.requestMeasure()`, `Ace` `el.env.editor.renderer.$fontMetrics.checkForSizeChanges(true)` + `updateFontSize()`, or global/AMD `Monaco` `editor.remeasureFonts()`), `content.js` immediately promotes the deferred font rules, saves `rmeHints` silently (`silent: true`, no `"!"` badge or reload), and schedules `remeasureEditorsInFrame(false)` on the next animation frame. Only when an un-introspectable editor (`xterm.js` fixed-atlas canvas/WebGL, closure-bundled ESM `Monaco` without globals) or strict CSP blocking `MAIN` world is present does it keep deferral active, set the `"!"` badge / expose `rme:tabState`, or trigger opt-in `editors.autoReload` (~120 ms settle).
- The fonts a site's editor used are stored as a **hint for that site** (at most 300 sites, 12 names each, oldest dropped first). They are in the base sheet and therefore replaced before any page script runs, on that site only.
- A per-site switch and a *Protected areas* field (any selector; all selector-based rules stay out of it) cover misdetection and widgets that look wrong.

## Performance

- No bundled CSS parser. The CSSOM is read directly.
- **The font list is free until used.** A listed font is declared only when the page uses it (found by the sources above), so the cost per tab depends on the page, not on the list. The base sheet holds only the site's hints and a few fixed rules.
- Sheets are scanned incrementally via an iterative stack cursor (`stepScan` over `st.scanQueue`, up to 20,000 rules / 200 sheets per pass) with a `12 ms` synchronous head slice in `run()` and `<= 12 ms` `MessageChannel` slices (`scheduleCssomStream`, yielding on `isInputPending()` without `setTimeout` 4ms clamp or `requestIdleCallback` hydration starvation, coalescing re-entrant stylesheet loads mid-stream). The first head slice commits once if no site CSS exists yet so first paint is not delayed; remaining streaming chunks accumulate `scanDelta` and commit once in `finishCssomStream`, avoiding repeated `replaceSync()` reparses and style recalculations on heavy sites. Inside `onStyleRule`, Chromium's `rule.styleMap.has("font-family")` gates `rule.style` wrapper creation so ~95–99% of non-font rules never allocate `rule.style` (and non-`VAR_SCOPE` selectors skip `overrideCustomProps`), a first-character guard avoids the `VAR_SCOPE` regex on ordinary class/id selectors, `selectorText` stays lazy, `editorRoots` containment caches `document.querySelectorAll(cfg.protectSel)` per slice, `<link>` load / direct `<head>`+`<body>` observers ignore preloads/icons/alternates (`16 ms` coalesce without load-time 500ms throttling), and `navigation.navigatesuccess` triggers SPA route resamples.
- `bodyCat` locks only after `DOMContentLoaded` (`readyState !== "loading"`) and no pending stylesheets, preventing late JS-injected CSS (as on fontpair.design) from freezing the browser default serif on the page body. A body stack already covered by scanned `@font-face`/base/hint faces skips the redundant `html,body` rule (saving a late style recalculation on sites like Notion); variable-resolved `system-ui`/generic stacks sampled through `varSels` also add their selector mirror.
- Generated `@font-face` rules reuse cached 4-variant `local()` `src` tuples (`srcTuple`) and per-family cached CSS rules, `fontFaceCss`/`faceRule` build strings without intermediate arrays, `rebuild()` hashes the emitted CSS (`cssSig`) instead of retaining full CSS strings in memory and invokes `trackOwnFaces()` (reusing a single scratch `Set`) only when CSS changes and declares `@font-face` rules, and `deleteFontFaces()` short-circuits cleanly, groups matching rules by parent using their scanned indices (falling back to identity lookup only if the CSSOM shifted), and deletes in descending index order without rescanning whole stylesheets.
- Site-font caching (`flushSiteFonts`) is dirty-flagged when new faces, web faces or descriptor variants arrive, so unchanged scans and samples skip both map walks and IPC; `html`/`body`/variable custom properties are only inspected on matching `VAR_SCOPE` selectors, and MAIN-world editor remeasurement walks open shadow roots with a budgeted `TreeWalker` plus one combined editor-root query per root instead of materializing `querySelectorAll("*")` and five separate selector passes. Editors are remeasured only when deferred fonts are promoted or relevant editor/font settings change live (not proactively on first page load); `syncJsFaces()` early-exits when nothing dirty, and editor-root caches reset per run/commit rather than every CSSOM slice.
- `document.fonts` is re-read only when its size changes or `loadingdone` fires; extension-injected `FontFace` instances (`ourFaces`) are skipped without `fonts.delete()` probing, standard non-JS faces avoid descriptor/key allocations (`isStdDesc`), and already-inspected unclassified families (`checkedUnknownFaces`) avoid redundant DOM resamples.
- `common.js` is shared by content scripts, the service worker and extension pages; `isInjectableUrl`, `setHostExcluded`, and script injection belong to a single implementation (`background.injectTab` probes the isolated-world `__rmeLoaded` sentinel before injecting, and the popup requests injection over `rme:injectTab` instead of duplicating `chrome.scripting` logic). `common.js` avoids intermediate token arrays and closures in stack analysis (`forEachFamily` / `analyzeStack`), skips `\s+/g` regex replacement on clean family names (`norm`), memoizes family classification per matcher set (`classifyName` cache, bounded), fast-paths `*`-free selectors (`dropSweeps`), and constructs `normalizeSettings()` defaults directly without `structuredClone`.
- Sampling uses an allocation-free `TreeWalker` cursor (`nextElement`) that prunes inert subtrees (`svg`, `script`, `style`, `noscript`, `template`, `head`) at tree-walker level, skips `el.style` instantiation unless inline `style` contains `"font"`, checks `hasDirectText()` and element hash deduplication (`elemHash` via scalar rolling integers) cleanly without maintaining a redundant tag-skip list, pre-filters pending `var(...)` selectors in 8-selector `document.querySelector()` batches inside a resumable cursor (committing discovered `var(--...)` fonts immediately before yielding to DOM walks), reads `el.computedStyleMap()` (falling back to `getComputedStyle`), and slices work into `<= 8 ms` `MessageChannel` chunks with `navigator.scheduling.isInputPending()`.
- Popup live polling (`popup.js`) reuses cached `manualKeys` / `unknownByKey` structures, shared IPC message objects, and an early-exit guard in `renderEditors()` so 1.2s polls allocate minimally when idle; `turnOff()` drops all page scan maps/sets. Page scripts (`common.js` + `content.js`) are ~101 KB total (`32 KB` + `70 KB`); extension pages and the service worker reuse the same `common.js`.

## Real-site checks (Chromium headless, extension freshly installed, default browser fonts)

Measured with a fresh profile per run; performance timings vary with network and page hydration. Live-state checks used `chrome.storage.local` changes without reloading the page and verified a main-world marker survived.

| Site | Extension state | Notable before/after (baseline vs extension) |
| --- | --- | --- |
| `fonts.google.com` | 102 rules / 98 faces applied; no deferred fonts; live off/on/custom works | TBT long tasks 4/691 ms vs 4/686 ms; script 0.83 s vs 0.88 s; body serif preserved, UI/h1/h2 replaced; `gf_* variant0` specimen fonts reported as unknown |
| `www.notion.com` | 141 rules / 136 faces; `h2` and `body` stacks covered; no deferred fonts | Script +0.13 s; style recalc 0.53 s vs 1.48 s and long tasks 1/151 ms vs 10/923 ms from changing font metrics across the hydrated page; heap comparable |
| `fontpair.design` | 96 rules / 91 faces; body/h1/h2 replaced with Arial sans (fixed late-CSS bodyCat bug); live custom switch works | Long tasks 0 vs 0; script +0.03 s; recalc 0.025 s vs 0.035 s; heap +1.2 MB; no page errors |
| `developers.google.com` | 37 rules / 33 faces; `Material Icons` preserved untouched; live custom switch works | Script +0.02 s; recalc +0.09 s; long tasks 1/55 ms vs 1/106 ms; heap +1.9 MB; load comparable |

The popup/service-worker path was also verified in Chromium: the isolated-world `__rmeLoaded` probe returns `true` on loaded tabs, storage changes clear and restore adopted sheets live (0 rules while off), custom sans changes `local("Arial")` to `local("Verdana")` without navigation, and the background test covers `rme:injectTab` injection.

## Trade-offs

| Decision | Benefit | Cost |
| --- | --- | --- |
| Mirror selectors only for generic stacks | Page cascade and icon fonts stay intact | A generic `system-ui` rule needs a mirror, so sweeps over descendants are skipped there |
| Replace by family name with `local()` | Covers text styled anywhere, consistent with what the page measures | A font that is not installed falls back to the page's next font |
| Copy descriptors from `document.fonts` | Beats unremovable page faces, including variable fonts | A split regular/bold range is approximated with two extra rules |
| Constructed stylesheets | Immune to page CSP, cheap to update | A page that reassigns `adoptedStyleSheets` can drop them until the next rescan |
| Hidden-input detection of editors | No class lists, works for new editors | The boundary includes two ancestors of the hidden input, so a few unrelated code blocks next to a search box lose forced sizing |
| Learn editor fonts per site + badge notification | Fixed after one reload, works across iframes, no setup, the user's list is not touched | On the first visit to a site, the editor keeps its original font until reloaded (flagged with a `"!"` badge and popup banner) |
| Opt-in one-shot auto-reload (`editors.autoReload`) | Applies the user's font in newly discovered editors on Visit 1 without manual reload | Causes one brief automatic reload on the first visit to a new editor site; kept off by default |
| Declare listed fonts on demand + Visit-1 pre-DCL `<head>` scan + Visit-2+ / sibling `document_start` cache | Cost stays independent of the list length; first visits scan `<head>` CSS and delete page `@font-face` rules before `DOMContentLoaded` as soon as `<body>` opens, while repeat visits and `www.`/apex sibling entries pre-declare real webfonts (from `document.fonts` / `@font-face`, without fallback bloat) in `baseSink` before paint | Browser `<link rel="preload" as="font">` hints can still fetch eagerly before CSS cascade applies, and Visit 1 cross-origin stylesheets without CORS remain deferred until `document.fonts` settles |
| `@scope` and `:has()` for protection | Pure CSS, no DOM changes | Needs Chromium 118+ |
| Text boxes are not forced to monospace | No drift on mirrored text boxes by default | Users who want it must switch it on; when enabled, paired DOM mirrors (`[animating-caret]`, `[data-before][data-after]`, and overlapping pre-wrapped overlays) are synchronized automatically |
| Four static faces per family | Small CSS | Other weights rely on the browser's nearest match unless the page declares them |
| Undo instead of confirm dialogs | Faster, safer editing | Changes apply before they are confirmed |

## Known limitations

- Pseudo-element-only fonts and closed shadow roots are not inspected directly (their names are still replaced when used or declared elsewhere).
- `system-ui` cannot be replaced by `@font-face`; it is handled with selector rules.
- If a script creates a JS `FontFace` synchronously and renders without triggering `loadingdone` or DOM stylesheet mutations, it waits for the next scheduled scan (`load` or idle/timeout).

## Tests

| File | Covers |
| --- | --- |
| `tests/common.test.js` | Classification, settings validation and migration, list parsing, CSS builders |
| `tests/background.test.js` | Storage migration, font cache, editor-font learning |
| `tests/content.test.js` | The real content script on a simulated page: overrides, variable fonts, editors, switches |
| `tests/ui.test.js` | Popup and settings page behaviour |
| `bench.js` | Zero-dependency Chromium live & synthetic weak-spot, CSSOM getter (`rule.style`/`selectorText`/`styleMap`), 10k-rule streaming, and allocation stress benchmark (`RMEBench.runLive`, `runWeakSpots`, `runReportStress`, `runAllocStress`, `runLargeCssStress`) tracking CSSOM, DOM walk, chunk timings, style recalc, and V8 heap allocations |

The content and UI tests use jsdom, which has no layout or constructed stylesheets, so they verify logic, not rendering; Chromium rendering/timing characteristics are benchmarked via `bench.js`.

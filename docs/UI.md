# UI Architecture & Consistency Rules

Concrete layout, alignment, color-role, typography, and resilience rules for the popup and settings pages (`dist/ui.css`, `dist/popup.*`, `dist/options.*`). Referenced from `DESIGN.md`.

## 1. Shell & Fixed Chrome

- **Popup (`popup.html` / `popup.css`)** uses a `flex-direction: column` viewport shell (`body { width: 360px; min-height: 180px; max-height: 590px; overflow: hidden; padding: 0; }`):
  - `<header>` is pinned at the top (`flex: none; padding: 12px 14px;`) and pairs the brand with a `.header-right` cluster holding the visible state label `#enabledState` (`On` / `Off`) and the master `#enabled` switch.
  - `<div id="banner">` sits outside `#app` (`flex: none; margin: 0 14px 10px; pointer-events: auto;`) so disabling the extension never dims or blocks Reload.
  - `<div id="app">` is the **only** scroll container in the popup (`flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; padding: 0 14px 14px;`); `#unknown` and `#editors` flow directly inside `#app` without nested scrollbars. When globally disabled, `#app.off` dims to MD3 disabled `38%` and `#app.inert` removes all controls from focus and pointer interaction while `#enabled` and `#banner` stay usable.
  - `<footer>` is pinned at the bottom (`flex: none; padding: 10px 14px 12px; border-top: 1px solid var(--md-outline-variant); background: var(--md-surface);`) and holds one full-width tonal `#options` button with a Material sliders icon so `Settings` never shifts or scrolls out of sight when lists expand or collapse.
- **Settings (`options.html` / `options.css`)** uses a sticky `<div class="topbar">` (`z-index: 10`) whose `.topbar-in` stretches to `max-width: 1000px` above a centered `main` (`max-width: 840px`). At `<= 720px`, the topbar wraps and `#nav` wraps to a full-width row instead of hiding sections behind horizontal scroll. Active links set `aria-current="location"` in `options.js`.

## 2. Toggle Switch Placement (Two Levels Only)

Every `<label class="switch">` must follow one of these two placements—never place switches inside `<h2>` rows or unboxed divs with custom padding:

1. **Shell header switch**: Only the global `#enabled` master switch lives in `<header>`, aligned to the outer shell padding (`14px`).
2. **Card setting row (`.card > .setting`)**: Every toggle inside the body (`#siteOn`, `#edSwitch`, `#edAutoReload`, and all settings toggles) lives inside a `.card > .setting` flex row (`justify-content: space-between`), so every in-body switch aligns to the exact same vertical edge (`card` padding-inline: `12px` in popup, `20px` in options).

## 3. Color, Shape, Elevation & Spacing

- **MD3 color roles (`ui.css`)**: The Nord palette maps onto Material Design 3 semantic roles; components reference roles, never raw palette values.
  - Surfaces: `--md-surface`, `--md-surface-container-low` (cards), `--md-surface-container` (inset groups/preview), `--md-surface-container-high` (dialogs, neutral badges), `--md-surface-container-highest` (filled text fields, switch off-track).
  - Content and borders: `--md-on-surface`, `--md-on-surface-variant`, `--md-outline`, `--md-outline-variant`.
  - Accents and status: `--md-primary` / `--md-on-primary`, `--md-primary-container` / `--md-on-primary-container`, `--md-secondary-container` / `--md-on-secondary-container`, `--md-error` / `--md-error-container` / `--md-on-error-container`, `--md-success`, `--md-warning`, `--md-scrim`, and `--md-inverse-surface` / `--md-inverse-on-surface` / `--md-inverse-primary`.
  - Verified light and dark text/container contrast pairs are >= 4.5:1 (smallest margin: light primary-container 4.73:1).
- **MD3 Expressive shape scale (`ui.css`)**:
  - `--radius-xs` (`4px`): inline `<code>`, inner connected-button-group corners.
  - `--radius-sm` (`8px`): inputs/selects, pressed-state morph target for buttons and segments.
  - `--radius` (`12px`): popup cards, rows (`.font-item`, `.card2`, `.ed`), banners, lists, toasts, preview box.
  - `--radius-lg` (`16px`): desktop cards (`options.css`) and warning banner.
  - `--radius-xl` (`28px`): modal `<dialog>` container shape.
  - `--radius-pill` (`24px`): full-radius pill for buttons, switches, connected button groups (`.seg`), badges, nav links, status chip. Use a finite radius rather than `999px`: spatial springs overshoot past `1.0`, and interpolating from `999px` to `8px` goes negative (clamping corners to `0px` mid-press).
- **MD3 elevation (`ui.css`)**: `--shadow-sm` (cards), `--shadow-md` (toasts), `--shadow-lg` (dialog), all derived from `--md-shadow`; cards also use a `1px` `--md-outline-variant` border for dark-mode separation.
- **State layers (`ui.css`)**: MD3 opacities `--state-hover` (`8%`), `--state-focus` (`10%`), `--state-press` (`10%`), and `--state-drag` (`16%`) applied with `color-mix(...)`; focus-visible uses a `3px` primary indicator.
- **Padding & spacing**:
  - Popup cards and rows (`.card`, `#note`, `.font-item`, `.card2`, `.ed`) use `12px` horizontal padding.
  - Options cards (`.card`, `.card.pad`) use `20px` horizontal padding; `.card.pad > .card-footer:last-child` trims extra bottom padding.
  - Flex `gap` replaces per-item bottom margins across lists (`#fonts`, `#unknown`, `#editors`, `#app`, options sections).
  - Body backdrop uses a subtle top primary tint gradient over `--md-surface`.

## 4. Typography (MD3 Expressive)

Use the Material 3 Expressive type scale tokens in `ui.css` (`--md-sys-typescale-<role>-size`, `-line-height`, `-weight`, `-tracking`, plus `-emphasized-weight` / `-emphasized-tracking`). UI text always uses `font-family: var(--font-ui)` (or `var(--font-mono)` for code/textarea) so replaced browser fonts flow into extension pages; never use the `font:` shorthand for UI text, which resets tokenized family/weight/letter-spacing.

| Role | Size / line-height | Weight (emphasized) | Tracking (emphasized) | Used by |
| --- | --- | --- | --- | --- |
| `headline-medium` | `28 / 36px` | `500` | `0` | Options page `h1` |
| `headline-small` | `24 / 32px` | `500` | `0` | Dialog `h3` |
| `title-medium` | `16 / 24px` | `700` | `.15px` | Brand, options section `h2` |
| `title-small` | `14 / 20px` | `500` (`700`) | `.1px` (`.1px`) | Setting titles, font-row labels, site host and card titles (emphasized) |
| `body-large` | `16 / 24px` | `400` (`500`) | `.5px` (`.15px`) | Options intro, preview samples, popup font faces (emphasized) |
| `body-medium` | `14 / 20px` | `400` | `.2px` | Base body, inputs, banners, notes, toasts, dialog supporting text, empty states |
| `body-small` | `12 / 16px` | `400` | `.4px` | Hints, status lines, counts, code/textarea (mono, tracking `0`) |
| `label-large` | `14 / 20px` | `500` (`700`) | `.1px` (`.1px`) | Buttons, nav links, `<summary>`, header state, primary button emphasized |
| `label-medium` | `12 / 16px` | `500` (`700`) | `.5px` | Badges, font kind labels, `#saved`, small buttons, popup segments |
| `label-small` | `11 / 16px` | `500` | `.5px` | Compact badges and preview tags |

- Emphasized weights follow M3E: display/headline/title-large/body roles step to `500`; title-medium/title-small/label roles step to `700`. Only tokens referenced by CSS are defined.

## 5. Truncation & Heavy-Site Bounds

Pages near content-script caps (hundreds of fonts, long obfuscated names, or dozens of unknown/editor items) must never stretch the popup or freeze the UI:

- **Overflow protection**: Long text slots (`.name`, `.host`, `.face`, `.ed code`) must carry `min-width: 0`, ellipsis truncation, and a `title` tooltip with the full string. Badges, switches, and counts must set `flex: none; white-space: nowrap;` and `font-variant-numeric: tabular-nums`.
- **Bounded scroll, progressive disclosure & live anti-spam updates**: `.list` (`max-height: 320px; overflow-y: auto; overflow-x: hidden;`) keeps the 500-entry Extra fonts list compact with `overscroll-behavior: contain` and `scrollbar-width: thin`, while `#unknown`/`#editors` flow inside `#app` and `#impPreview` flows inside `.dlg-body` (`max-height: none; overflow: visible;`) so neither the popup nor the import dialog shows nested scrollbars. When a site reports many unclassified fonts (`Needs your input`), `#unknown` shows the top `4` by element count with a live count (`#unknownCount`), a `Show N more` / `Show fewer` tonal toggle (`#unknownMore`), and a search filter (`#unknownFilter`) from `6+` fonts so downstream sections like `Code editors` stay accessible. While open, the popup polls live tab state (`1200ms`, paused when hidden, stopped on `pagehide`), merging new unknown fonts append-only while reusing existing card DOM nodes (preventing order shifting, selection loss, or font disappearance) and capping total live unknown entries at `30`.
- **Rendering & input limits**: Use `content-visibility: auto` on list rows (`.list-row`, `.card2`, `.ed`), `contain: layout style` on `.list`, `.switch`, and options `section`s, cap rendered import preview rows (`200` valid, `100` invalid), cap invalid selector error lists, and check storage limits (e.g., 500 `manualFonts`) before showing positive confirmation toasts.
- **Responsive options layout**: At `<= 560px`, `.font-row` stacks to one column (hidden `.fade.hide` inputs use `display: none` so no blank row remains), `.preview .tag` narrows, `.toolbar` wraps, `#addForm` wraps its input to a full row, and `.card-footer` wraps.

## 6. Components, Motion & Interaction

All UI transitions follow **Material Design 3 Expressive** motion physics—separating **spatial** springs (underdamped, subtle overshoot for position/size/shape) from **effects** springs (critically damped, zero overshoot for opacity/color/shadow)—and stay symmetric between open/show and close/hide without trapping users behind leftover delays:

- **Components**:
  - **Buttons**: 40dp minimum height, symmetric `16px` inset, `--radius-pill` round shape morphing to `--radius-sm` (`8px`) on press with `--spatial-fast-*` rebound; variants: outlined (default, primary label/border), filled (`.primary`), tonal (`.tonal`), text (`.ghost`), icon (`.icon`, 36px circular). `.sm` uses the 32dp XS size and `label-medium`.
  - **Switches**: MD3 `52×32px` track with `2px` inset outline, handle `16px` unchecked / `24px` checked / `28px` pressed (MD3 per-state sizes), `40px` state-layer halo, unchecked track `--md-surface-container-highest` + `--md-outline`, checked track `--md-primary` + `--md-on-primary` handle, checked pressed handle `--md-primary-container`.
  - **Connected button groups (`.seg`)**: `--radius-xs` inner corners, `--radius-pill` outer corners and selected pill; selection uses `--md-primary`/`--md-on-primary` without changing font weight or width, so adjacent buttons never shift. Selected buttons still morph to `--radius-sm` on `:active` (active rules follow `[aria-checked=true]` rules).
  - **Dialogs**: `min(560px, 92vw)` width, `--radius-xl` (`28px`) container, `--md-surface-container-high` background, `24px` padding, `headline-small` title, `8px` action gap; fields inside dialogs use `--md-surface-container-low` with `--md-outline`.
  - **Badges / banner / status chip**: Tonal pill badges (green-tinted browser, primary-container custom), warning banner with circular `!` indicator and `--radius-lg` shape, options status line rendered as a tonal pill with status dot.
  - **Toasts**: `--md-inverse-surface` / `--md-inverse-on-surface` snackbar with `--md-inverse-primary` emphasized action label; pause dismissal timer while hovered or focused.
- **Spring motion tokens (`ui.css`)**:
  - **Spatial springs** (upgraded with spring-sampled `linear()` inside `@supports (transition-timing-function: linear(0, 1))`, with `cubic-bezier` fallbacks):
    - `--spatial-fast-dur` / `--spatial-fast-ease` (damping `0.6`, stiffness `800`, `360ms`): switch thumbs/halo, button/nav press morphs, connected button group corners, toast lift.
    - `--spatial-default-dur` / `--spatial-default-ease` (damping `0.8`, stiffness `380`, `430ms`): dialog open, reveal expand, `<details>` accordion, list card entry.
  - **Effects springs** (damping `1.0`, zero overshoot):
    - `--effects-fast-dur` / `--effects-fast-ease` (`150ms`): hover/focus state layers, text/border color, opacity fade-in/out.
    - `--effects-default-dur` / `--effects-default-ease` (`220ms`): switch track tint, dialog fade, status transitions.
    - `--effects-slow-dur` / `--effects-slow-ease` (`320ms`): backdrop scrim, status dot, row flash.
  - **Press & exit tokens**: `--press-dur` (`90ms`) for crisp tactile press compression, and `--exit-dur` (`150ms`) / `--exit-ease` (`cubic-bezier(.3, 0, .8, .15)`) for clean non-bouncy dismissals.
- **Symmetric open + close**:
  - Top-layer `<dialog>` and `dialog::backdrop` animate opening (spatial/effects springs) and closing (`--exit-*`) via `@starting-style` and `transition-behavior: allow-discrete`.
  - `.banner[hidden]` pairs `[hidden] { display: none !important; }` with `allow-discrete` + `@starting-style` so both showing and dismissing animate cleanly while `.hidden` stays synchronous in JS.
  - `<details class="adv">` uses progressive `interpolate-size: allow-keywords` + `::details-content` transitions and a rotating CSS chevron for smooth expand and collapse.
  - `.fade` (open) resets `visibility` delay to `0s` while `.fade.hide` (close) delays `visibility: hidden` by `--effects-fast-dur`, ensuring opacity fades smoothly in both directions.
  - JS-removed items (`.toast.out`, `.list-row.removing`, `.card2.gone`) must match `--exit-dur` (`150ms`) with a `160ms` timeout via `F.ui.animDelay(160)` so exit animations are never clipped.
- **Interaction & accessibility UX**:
  - Segmented controls (`.seg`) implement roving `tabindex` and `ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown`/`Home`/`End` selection in `F.ui.segmented()`.
  - Options nav tracks visible section via `IntersectionObserver`; modal import dialog uses native `<dialog>` focus management and backdrop close.
  - Popup global disable dims and inerts `#app`, updates `On`/`Off`, and keeps header switch, banner Reload, and footer Settings usable.
  - Popup requests active-tab injection from the service worker (`rme:injectTab` → `injectTab` with `__rmeLoaded` sentinel) instead of duplicating `chrome.scripting` logic, and retries the report with short backoff after injection. The service worker also injects already-open tabs on install/update and startup. Reload banners for deferred editor fonts appear only when live remeasurement is unavailable (`canLiveRemeasure !== true`) or fonts were learned in frames that need the next load; live-remeasurable editors are promoted silently.
- **`prefers-reduced-motion: reduce`**:
  - CSS zeroes `transition-duration`, `transition-delay`, `animation-duration`, and `animation-delay` (`.001ms` / `0s`) and sets `html { scroll-behavior: auto; }` so hidden/delayed states resolve immediately.
  - JS exit timers use `F.ui.animDelay()`, returning `0` under `prefers-reduced-motion: reduce` to remove dismissed elements immediately without phantom waits.

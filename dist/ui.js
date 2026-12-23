/* Respect My Eyes - DOM helpers shared by the options page and the popup (RME.ui) */
(() => {
    "use strict";

    const F = self.RME;
    const $ = id => document.getElementById(id);

    // Properties are assigned, everything else (aria-*, list, type...) goes through attributes
    const PROPS = new Set(["value", "checked", "disabled", "hidden"]);

    // el("button", "primary", "Add", { type: "button", onclick: fn })
    function el(tag, cls, text, attrs) {
        const node = document.createElement(tag);

        if (cls) node.className = cls;
        if (text != null) node.textContent = text;

        if (attrs) {
            for (const [key, value] of Object.entries(attrs)) {
                if (key.startsWith("on") || PROPS.has(key)) node[key] = value;
                else node.setAttribute(key, value);
            }
        }
        return node;
    }

    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

    // select([[value, label], ...], current)
    function select(options, value, attrs) {
        const node = el("select", "", null, attrs);

        for (const [v, label] of options) node.append(el("option", "", label, { value: v }));
        node.value = value;
        return node;
    }

    // Segmented control: buttons with role=radio inside `box` (roving tabindex + arrow keys)
    function segmented(box, options, value, onChange) {
        const valueOf = new Map();
        const buttons = options.map(([v, label]) => {
            const button = el("button", "", label, {
                type: "button",
                role: "radio",
                onclick(e) { pick(e.currentTarget); },
                onkeydown(e) {
                    const index = buttons.indexOf(e.currentTarget);
                    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1
                        : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
                    const next = step ? buttons[(index + step + buttons.length) % buttons.length]
                        : e.key === "Home" ? buttons[0] : e.key === "End" ? buttons[buttons.length - 1] : null;
                    if (!next) return;
                    e.preventDefault();
                    next.focus();
                    pick(next);
                }
            });
            valueOf.set(button, v);
            return button;
        });

        function pick(button) {
            for (const b of buttons) {
                const on = b === button;
                b.setAttribute("aria-checked", String(on));
                b.tabIndex = on ? 0 : -1;
            }
            onChange(valueOf.get(button));
        }

        for (const b of buttons) b.setAttribute("aria-checked", "false");
        const checked = buttons.find(b => valueOf.get(b) === value) || buttons[0];
        if (checked) checked.setAttribute("aria-checked", "true");
        for (const b of buttons) b.tabIndex = b === checked ? 0 : -1;
        box.replaceChildren(...buttons);
    }

    const bindSwitch = (id, value, onChange) => {
        $(id).checked = value;
        $(id).onchange = () => onChange($(id).checked);
    };

    const bindNumber = (id, value, fallback, onChange) => {
        $(id).value = value;
        $(id).oninput = () => onChange(parseFloat($(id).value) || fallback);
    };

    // A textarea holding one item per line
    const bindLines = (id, lines, onChange) => {
        $(id).value = lines.join("\n");
        $(id).oninput = () => onChange($(id).value.split(/\r?\n/));
    };

    const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const animDelay = (ms = 160) => reducedMotion() ? 0 : ms;

    // Short message, optionally with an Undo button, in the #toasts container
    function toast(message, undo) {
        const box = $("toasts");
        const node = el("div", "toast", null, { role: "status" });
        let timer = 0, closed = false, paused = false, deadline = 0, remaining = undo ? 8000 : 2600;

        function schedule() {
            deadline = Date.now() + remaining;
            clearTimeout(timer);
            timer = setTimeout(close, remaining);
        }
        function pause() {
            if (closed || paused) return;
            paused = true;
            clearTimeout(timer);
            remaining = Math.max(0, deadline - Date.now());
        }
        function resume() {
            if (closed || !paused) return;
            paused = false;
            if (!remaining) { close(); return; }
            schedule();
        }
        function close() {
            if (closed) return;
            closed = true;
            clearTimeout(timer);
            const delay = animDelay(160);
            if (!delay) { node.remove(); return; }
            node.classList.add("out");
            setTimeout(() => node.remove(), delay);
        }

        node.append(el("span", "", message));
        if (undo) node.append(el("button", "", "Undo", { type: "button", onclick: () => { undo(); close(); } }));
        node.addEventListener("mouseenter", pause);
        node.addEventListener("mouseleave", resume);
        node.addEventListener("focusin", pause);
        node.addEventListener("focusout", resume);

        while (box.children.length >= 3) box.firstChild.remove();
        box.append(node);
        schedule();
    }

    let uiSheet = null, uiStyleEl = null, lastUiCss = "";

    function setUiFaces(css) {
        if (css === lastUiCss && (uiSheet || uiStyleEl)) return;
        lastUiCss = css;
        if (!uiSheet && !uiStyleEl) {
            try {
                uiSheet = new CSSStyleSheet();
                document.adoptedStyleSheets = [...document.adoptedStyleSheets, uiSheet];
            } catch {
                uiSheet = null;
                uiStyleEl = document.createElement("style");
                uiStyleEl.setAttribute("data-rme-ui", "");
                (document.head || document.documentElement).appendChild(uiStyleEl);
            }
        }
        if (uiSheet) {
            try { uiSheet.replaceSync(css); return; } catch { uiSheet = null; }
        }
        if (uiStyleEl) uiStyleEl.textContent = css;
    }

    /*
     * The extension follows its own rule: its pages use your fonts too. Content scripts do not run on chrome-extension://
     * pages, so the fonts are applied here. Without a browser or custom font the system stack stays.
     */
    function applyFonts(settings, bf) {
        const { fonts } = F.resolveFonts(settings, bf);
        const root = document.documentElement;
        let css = "";

        const setUiVar = (prop, cat, alias, fb) => {
            if (fonts[cat].source === "default") {
                root.style.removeProperty(prop);
                return;
            }
            const face = F.fontFaceCss(alias, cat, fonts[cat].name, null);
            css = css ? `${css}\n${face}` : face;
            root.style.setProperty(prop, `${F.cssQuote(fonts[cat].name)}, ${F.cssQuote(alias)}, ${fb}`);
        };
        setUiVar("--font-ui", "sans", "__rme_ui_sans", "sans-serif");
        setUiVar("--font-mono", "mono", "__rme_ui_mono", "monospace");
        setUiFaces(css);
        root.classList.add("ready");
    }

    // Never leave a page invisible if the settings fail to load
    setTimeout(() => document.documentElement.classList.add("ready"), 800);

    const send = msg => chrome.runtime.sendMessage(msg);

    async function refreshBrowserFonts() {
        try {
            const fresh = await send({ type: "rme:refresh" });
            return fresh && typeof fresh === "object" && "available" in fresh ? fresh : null;
        }
        catch { return null; }
    }

    self.RME.ui = { applyFonts, $, el, plural, select, segmented, bindSwitch, bindNumber, bindLines, toast, send, refreshBrowserFonts, animDelay };
})();

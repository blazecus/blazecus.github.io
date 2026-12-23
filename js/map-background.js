"use strict";
const BACKGROUND_CENTER = [40.714, -73.874];
const BACKGROUND_SPAN_KM = 11;
const BACKGROUND_DIM_COLOR = [20, 20, 22, 255];
const BACKGROUND_DIM_AMOUNT = 0.65;
const BACKGROUND_STARS_DIM_AMOUNT = 0.55;
const BACKGROUND_SCENE_DIM_AMOUNT = 0;
const BACKGROUND_SCENE_ZOOM = 0.8;
const BACKGROUND_SCENE_SCRIPTS = ["gpu-timer.js", "holographic-rc.js", "reciprocal-hrc.js", "hrc-scene.js"];
const BACKGROUND_STORAGE_KEY = "siteBackground";
const BACKGROUND_MAP_SCRIPTS = ["nyc-subway.js", "nyc-bus.js", "subway-map.js", "map-trains.js", "map-buses.js", "map-flights.js", "map-renderer.js", "map-time.js"];
const BACKGROUND_STAR_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5l1.9 4 4.4.5-3.3 3 .9 4.3L8 11.1l-3.9 2.2.9-4.3-3.3-3 4.4-.5z"/></svg>';
const BACKGROUND_SCENE_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="6.5" r="3.5"/><path d="M6.5 12.5h3M7 14.5h2M8 1v.5M2.5 6.5H3M13 6.5h.5"/></svg>';
const BACKGROUND_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M1.5 11l4-4 3 3 2-2 4 4"/><circle cx="10.5" cy="6" r="1"/></svg>';
(() => {
    const here = document.currentScript?.src ?? new URL("js/map-background.js", location.href).href;
    const load = (name) => new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = new URL(name, here).href;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error(`couldn't load ${name}`));
        document.head.append(s);
    });
    const loaded = new Map();
    const loadOnce = (name) => {
        let p = loaded.get(name);
        if (!p) {
            p = load(name);
            p.catch(() => loaded.delete(name));
            loaded.set(name, p);
        }
        return p;
    };
    const loseContext = (canvas) => canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
    const BACKGROUNDS = [
        { kind: "transit", name: "New York Public Transit", dim: BACKGROUND_DIM_AMOUNT },
        { kind: "stars", name: "Star Trails", dim: BACKGROUND_STARS_DIM_AMOUNT },
        { kind: "scene", name: "HRC Scene", dim: BACKGROUND_SCENE_DIM_AMOUNT, resetDim: true },
    ];
    const dimKey = `${BACKGROUND_STORAGE_KEY}Dim`;
    const zoomKey = `${BACKGROUND_STORAGE_KEY}SceneZoom`;
    let sceneZoom = BACKGROUND_SCENE_ZOOM;
    let kind = "scene";
    const dims = Object.fromEntries(BACKGROUNDS.map((b) => [b.kind, b.dim]));
    try {
        const savedKind = localStorage.getItem(BACKGROUND_STORAGE_KEY);
        if (BACKGROUNDS.some((b) => b.kind === savedKind))
            kind = savedKind;
        const saved = JSON.parse(localStorage.getItem(dimKey) ?? "null");
        for (const b of BACKGROUNDS)
            if (!b.resetDim && saved && Number.isFinite(saved[b.kind]))
                dims[b.kind] = Math.min(Math.max(saved[b.kind], 0), 1);
        const savedZoom = Number(localStorage.getItem(zoomKey));
        if (savedZoom > 0)
            sceneZoom = Math.min(Math.max(savedZoom, 0.5), 1.5);
    }
    catch {
    }
    const save = () => {
        try {
            localStorage.setItem(BACKGROUND_STORAGE_KEY, kind);
            localStorage.setItem(dimKey, JSON.stringify(dims));
        }
        catch {
        }
    };
    let running = null;
    let extras = [];
    let showing = 0;
    const controls = document.createElement("div");
    controls.className = "bg-controls";
    const panel = document.createElement("div");
    panel.className = "bg-panel";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "bg-toggle";
    toggle.setAttribute("aria-controls", "bg-panel-body");
    toggle.setAttribute("aria-expanded", "false");
    toggle.innerHTML = BACKGROUND_ICON;
    const toggleText = document.createElement("span");
    toggleText.id = "bg-panel-title";
    toggleText.textContent = "Background";
    toggle.append(toggleText);
    const body = document.createElement("div");
    body.className = "bg-panel-body";
    body.id = "bg-panel-body";
    body.hidden = true;
    body.setAttribute("role", "group");
    body.setAttribute("aria-labelledby", toggleText.id);
    const select = document.createElement("select");
    select.setAttribute("aria-labelledby", toggleText.id);
    for (const b of BACKGROUNDS)
        select.add(new Option(b.name, b.kind));
    const dimRow = document.createElement("label");
    dimRow.className = "bg-panel-row";
    const dimLabel = document.createElement("span");
    dimLabel.textContent = "Dim";
    const dimSlider = document.createElement("input");
    dimSlider.type = "range";
    dimSlider.min = "0";
    dimSlider.max = "1";
    dimSlider.step = "0.01";
    const dimOutput = document.createElement("output");
    dimRow.append(dimLabel, dimSlider, dimOutput);
    body.append(select, dimRow);
    panel.append(toggle, body);
    document.body.append(panel, controls);
    const updatePanel = () => {
        select.value = kind;
        dimSlider.value = String(dims[kind]);
        dimOutput.textContent = `${Math.round(dims[kind] * 100)}%`;
    };
    function dropdown(box, button, content) {
        const setOpen = (open) => {
            content.hidden = !open;
            button.setAttribute("aria-expanded", String(open));
            box.classList.toggle("open", open);
        };
        const isOpen = () => box.classList.contains("open");
        const detach = () => {
            document.removeEventListener("pointerdown", onPointer, true);
            document.removeEventListener("keydown", onKey);
        };
        const onPointer = (e) => {
            if (!box.isConnected)
                return detach();
            if (isOpen() && !box.contains(e.target))
                setOpen(false);
        };
        const onKey = (e) => {
            if (!box.isConnected)
                return detach();
            if (e.key === "Escape" && isOpen()) {
                setOpen(false);
                button.focus();
            }
        };
        button.addEventListener("click", () => setOpen(!isOpen()));
        document.addEventListener("pointerdown", onPointer, true);
        document.addEventListener("keydown", onKey);
        return setOpen;
    }
    dropdown(panel, toggle, body);
    function optionsDropdown(name, title, icon) {
        const box = document.createElement("div");
        box.className = "bg-options";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "bg-toggle";
        button.setAttribute("aria-controls", `bg-${name}-body`);
        button.setAttribute("aria-expanded", "false");
        button.innerHTML = icon;
        const text = document.createElement("span");
        text.id = `bg-${name}-title`;
        text.textContent = title;
        button.append(text);
        const content = document.createElement("div");
        content.className = "bg-options-body st-controls";
        content.id = `bg-${name}-body`;
        content.hidden = true;
        content.setAttribute("role", "group");
        content.setAttribute("aria-labelledby", text.id);
        box.append(button, content);
        return { box, body: content, setOpen: dropdown(box, button, content) };
    }
    select.addEventListener("change", () => {
        kind = select.value;
        const chosen = BACKGROUNDS.find((b) => b.kind === kind);
        if (chosen.resetDim)
            dims[kind] = chosen.dim;
        save();
        show(kind);
    });
    dimSlider.addEventListener("input", () => {
        dims[kind] = Number(dimSlider.value);
        save();
        updatePanel();
        running?.setDim(dims[kind]);
    });
    async function show(next) {
        const id = ++showing;
        running?.stop();
        running = null;
        document.getElementById("bg")?.remove();
        extras.forEach((e) => e.remove());
        extras = [];
        kind = next;
        updatePanel();
        const canvas = document.createElement("canvas");
        canvas.id = "bg";
        canvas.setAttribute("aria-hidden", "true");
        document.body.prepend(canvas);
        const credit = document.createElement("div");
        credit.className = "map-credit";
        try {
            if (next === "stars") {
                await loadOnce("star-trails.js");
                const { box: starBox, body: starBody, setOpen: setStarsOpen } = optionsDropdown("stars", "Star trails", BACKGROUND_STAR_ICON);
                const stars = await StarTrails.start(canvas, {
                    interactive: false,
                    panel: starBody,
                    onHide: () => setStarsOpen(false),
                    dim: { color: BACKGROUND_DIM_COLOR, amount: dims.stars },
                });
                if (id !== showing)
                    return stars.stop();
                controls.append(starBox);
                extras.push(starBox);
                running = {
                    stop: () => stars.stop(),
                    setDim: (amount) => stars.setDim({ color: BACKGROUND_DIM_COLOR, amount }),
                };
                credit.innerHTML = 'Stars: <a href="https://github.com/astronexus/HYG-Database">HYG database</a> (CC BY-SA 4.0)';
            }
            else if (next === "scene") {
                for (const name of BACKGROUND_SCENE_SCRIPTS)
                    await loadOnce(name);
                if (id !== showing)
                    return;
                const { box, body: sceneBody } = optionsDropdown("scene", "Scene", BACKGROUND_SCENE_ICON);
                const scene = HrcScene.start(canvas, {
                    panel: sceneBody,
                    interactive: false,
                    cover: true,
                    zoom: sceneZoom,
                    onZoom: (z) => {
                        sceneZoom = z;
                        try {
                            localStorage.setItem(zoomKey, String(z));
                        }
                        catch {
                        }
                    },
                    dim: { color: BACKGROUND_DIM_COLOR, amount: dims.scene },
                });
                controls.append(box);
                extras.push(box);
                running = {
                    stop: () => scene.stop(),
                    setDim: (amount) => scene.setDim({ color: BACKGROUND_DIM_COLOR, amount }),
                };
            }
            else {
                for (const name of BACKGROUND_MAP_SCRIPTS)
                    await loadOnce(name);
                const map = await SubwayMap.start(canvas, {
                    interactive: false,
                    center: BACKGROUND_CENTER,
                    spanKm: BACKGROUND_SPAN_KM,
                    dim: { color: BACKGROUND_DIM_COLOR, amount: dims.transit },
                    redrawMs: matchMedia("(prefers-reduced-motion: reduce)").matches ? 30000 : 0,
                });
                const stop = () => {
                    map.stop();
                    loseContext(canvas);
                };
                if (id !== showing)
                    return stop();
                running = {
                    stop,
                    setDim: (amount) => (map.renderer.dim = { color: BACKGROUND_DIM_COLOR, amount }),
                };
                extras.push(SubwayMap.addTimeControls(map, controls));
                credit.innerHTML = 'Map: MTA, <a href="https://www.openstreetmap.org/copyright">&copy; OpenStreetMap contributors</a>, flights <a href="https://adsb.lol">adsb.lol</a> (ODbL)';
            }
            if (credit.innerHTML) {
                document.body.append(credit);
                extras.push(credit);
            }
        }
        catch (err) {
            console.warn("Background unavailable:", err);
            if (id === showing)
                canvas.remove();
        }
    }
    show(kind);
    const stylesheets = (doc, base) => [...doc.querySelectorAll('link[rel="stylesheet"]')].map((l) => new URL(l.getAttribute("href") ?? "", base).href).join(" ");
    const ownStylesheets = stylesheets(document, location.href);
    function swappable(doc, url) {
        const site = doc.querySelector(".site");
        if (!site || !document.querySelector(".site"))
            return null;
        const scripts = [...doc.querySelectorAll("script")].filter((s) => !/^(https:\/\/static\.cloudflareinsights\.com\/|\/cdn-cgi\/)/.test(s.getAttribute("src") ?? ""));
        if (scripts.length !== 1 || !(scripts[0].getAttribute("src") ?? "").endsWith("map-background.js"))
            return null;
        if (doc.querySelector("head style, base") || stylesheets(doc, url) !== ownStylesheets)
            return null;
        return site;
    }
    let navigation = 0;
    let shownPage = location.pathname + location.search;
    history.scrollRestoration = "manual";
    async function go(url, push, scrollY = 0) {
        const id = ++navigation;
        try {
            const res = await fetch(url.href);
            if (!res.ok)
                throw new Error(`HTTP ${res.status}`);
            const doc = new DOMParser().parseFromString(await res.text(), "text/html");
            if (id !== navigation)
                return;
            const site = swappable(doc, url.href);
            if (!site)
                throw new Error("needs a full page load");
            if (push) {
                history.replaceState({ scrollY: window.scrollY }, "");
                history.pushState({ scrollY: 0 }, "", url.href);
            }
            shownPage = url.pathname + url.search;
            document.title = doc.title;
            document.querySelector(".site").replaceWith(document.importNode(site, true));
            const anchor = url.hash ? document.getElementById(decodeURIComponent(url.hash.slice(1))) : null;
            if (anchor)
                anchor.scrollIntoView();
            else
                window.scrollTo(0, scrollY);
        }
        catch {
            if (id !== navigation)
                return;
            if (push)
                location.href = url.href;
            else
                location.reload();
        }
    }
    document.addEventListener("click", (e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
            return;
        const a = e.target?.closest?.("a");
        if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download"))
            return;
        const url = new URL(a.href, location.href);
        if (url.origin !== location.origin || !/(\.html|\/|\/[^./]+)$/.test(url.pathname))
            return;
        if (url.pathname + url.search === shownPage) {
            if (!url.hash) {
                e.preventDefault();
                window.scrollTo(0, 0);
            }
            return;
        }
        e.preventDefault();
        go(url, true);
    });
    window.addEventListener("popstate", (e) => {
        const url = new URL(location.href);
        if (url.pathname + url.search === shownPage)
            return;
        go(url, false, e.state?.scrollY ?? 0);
    });
})();

"use strict";
const BACKGROUND_CENTER = [40.714, -73.874];
const BACKGROUND_SPAN_KM = 11;
const BACKGROUND_DIM_COLOR = [20, 20, 22, 255];
const BACKGROUND_DIM_AMOUNT = 0.65;
(() => {
    const here = document.currentScript?.src ?? new URL("js/map-background.js", location.href).href;
    const load = (name) => new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = new URL(name, here).href;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error(`couldn't load ${name}`));
        document.head.append(s);
    });
    async function start() {
        const canvas = document.createElement("canvas");
        canvas.id = "bg";
        canvas.setAttribute("aria-hidden", "true");
        document.body.prepend(canvas);
        try {
            for (const name of ["nyc-subway.js", "nyc-bus.js", "subway-map.js", "map-trains.js", "map-buses.js", "map-flights.js", "map-renderer.js", "map-time.js"])
                await load(name);
            const map = await SubwayMap.start(canvas, {
                interactive: false,
                center: BACKGROUND_CENTER,
                spanKm: BACKGROUND_SPAN_KM,
                dim: { color: BACKGROUND_DIM_COLOR, amount: BACKGROUND_DIM_AMOUNT },
                redrawMs: matchMedia("(prefers-reduced-motion: reduce)").matches ? 30000 : 0,
            });
            SubwayMap.addTimeControls(map);
            const credit = document.createElement("div");
            credit.className = "map-credit";
            credit.innerHTML = 'Map: MTA, <a href="https://www.openstreetmap.org/copyright">&copy; OpenStreetMap contributors</a>, flights <a href="https://adsb.lol">adsb.lol</a> (ODbL)';
            document.body.append(credit);
        }
        catch (err) {
            console.warn("Map background unavailable:", err);
            canvas.remove();
        }
    }
    start();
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

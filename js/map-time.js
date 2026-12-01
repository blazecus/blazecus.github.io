"use strict";
var SubwayMap;
(function (SubwayMap) {
    SubwayMap.MIN_REPLAY_SPEED = 1;
    SubwayMap.MAX_REPLAY_SPEED = 64;
    SubwayMap.DEFAULT_REPLAY_SPEED = 16;
    SubwayMap.REPLAY_MIN_POLL_MS = 1000;
    SubwayMap.CLOCK_STORAGE_KEY = "nycMapReplay";
    class MapClock {
        constructor(storageKey = SubwayMap.CLOCK_STORAGE_KEY) {
            this.storageKey = storageKey;
            this.live = false;
            this.speed = SubwayMap.DEFAULT_REPLAY_SPEED;
            this.simAt = Date.now() / 1000;
            this.realAt = this.simAt;
            this.paused = false;
            try {
                const saved = storageKey ? JSON.parse(localStorage.getItem(storageKey) ?? "null") : null;
                if (saved && Number.isFinite(saved.simAt) && Number.isFinite(saved.realAt)) {
                    this.live = saved.live === true;
                    if (saved.speed >= SubwayMap.MIN_REPLAY_SPEED && saved.speed <= SubwayMap.MAX_REPLAY_SPEED)
                        this.speed = saved.speed;
                    this.simAt = saved.simAt;
                    this.realAt = saved.realAt;
                }
            }
            catch {
            }
        }
        now() {
            const real = Date.now() / 1000;
            if (this.live)
                return real;
            return this.paused ? this.simAt : this.simAt + (real - this.realAt) * this.speed;
        }
        pause() {
            if (this.paused || this.live)
                return;
            this.set(false);
            this.paused = true;
        }
        resume() {
            if (!this.paused)
                return;
            this.realAt = Date.now() / 1000;
            this.paused = false;
            this.set(this.live);
        }
        set(live, speed = this.speed) {
            this.simAt = this.now();
            this.realAt = Date.now() / 1000;
            this.live = live;
            this.speed = speed;
            this.paused = false;
            try {
                if (this.storageKey)
                    localStorage.setItem(this.storageKey, JSON.stringify({ live, speed, simAt: this.simAt, realAt: this.realAt }));
            }
            catch {
                // nothing for now
            }
        }
    }
    SubwayMap.MapClock = MapClock;
    const TIME_CONTROLS_CSS = `
.map-time {
  position: fixed; right: 8px; top: 8px; z-index: 2; display: flex; gap: 4px;
  font: 14px/1.2 "Titillium Web", "Segoe UI", sans-serif; color: var(--text, #e6e6e6);
}
.map-time-toggle, .map-time-live, .map-time-body {
  background: var(--panel, #313031); border: 1px solid var(--border, #000); border-radius: var(--radius, 4px);
  box-shadow: inset 2px 2px 0 #4a494a, inset -2px -2px 0 #1a1a1a;
}
.map-time-toggle, .map-time-live { padding: 5px 9px; font: inherit; color: inherit; cursor: pointer; }
.map-time-toggle { display: flex; align-items: center; gap: 6px; font-variant-numeric: tabular-nums; }
.map-time-toggle svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; }
.map-time-toggle:hover, .map-time.open .map-time-toggle { color: var(--heading, #c9b8e8); }
.map-time-toggle.off span { opacity: 0.4; }
.map-time-live:hover, .map-time-live[aria-pressed="true"] { background: var(--link, #a066ff); color: var(--on-accent, #1f1f1f); box-shadow: none; }
.map-time-body { position: absolute; right: 0; top: calc(100% + 4px); padding: 4px 10px 6px; white-space: nowrap; }
.map-time-body[hidden] { display: none; }
.map-time-title { display: block; color: var(--heading, #c9b8e8); font-weight: 600; }
.map-time-row { display: flex; align-items: center; gap: 10px; }
.map-time-speed { display: flex; align-items: center; gap: 8px; }
.map-time-speed input { width: 120px; height: 14px; margin: 0; accent-color: var(--link, #a066ff); cursor: pointer; }
.map-time-speed output { min-width: 2.6em; text-align: right; font-variant-numeric: tabular-nums; }
.map-time-speed.off { opacity: 0.4; }
.map-time-speed.off input { cursor: default; }
`;
    const formatSpeed = (speed) => `${speed < 9.95 ? speed.toFixed(1).replace(/\.0$/, "") : Math.round(speed)}x`;
    function addTimeControls(map, parent = document.body) {
        if (!document.getElementById("map-time-style")) {
            const style = document.createElement("style");
            style.id = "map-time-style";
            style.textContent = TIME_CONTROLS_CSS;
            document.head.append(style);
        }
        const box = document.createElement("div");
        box.className = "map-time";
        const body = document.createElement("div");
        body.className = "map-time-body";
        body.id = "map-time-body";
        body.hidden = true;
        body.setAttribute("role", "group");
        const title = document.createElement("span");
        title.className = "map-time-title";
        title.id = "map-time-title";
        title.textContent = "Transit map replay speed";
        body.setAttribute("aria-labelledby", title.id);
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "map-time-toggle";
        toggle.title = "Transit map replay speed";
        toggle.setAttribute("aria-controls", body.id);
        toggle.setAttribute("aria-expanded", "false");
        toggle.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><path d="M8 4.5V8l2.5 1.5"/></svg>';
        const toggleText = document.createElement("span");
        toggle.append(toggleText);
        const speedBox = document.createElement("span");
        speedBox.className = "map-time-speed";
        const slider = document.createElement("input");
        slider.type = "range";
        slider.min = String(Math.log2(SubwayMap.MIN_REPLAY_SPEED));
        slider.max = String(Math.log2(SubwayMap.MAX_REPLAY_SPEED));
        slider.step = "any";
        slider.setAttribute("aria-labelledby", title.id);
        const shown = document.createElement("output");
        speedBox.append(slider, shown);
        const live = document.createElement("button");
        live.type = "button";
        live.className = "map-time-live";
        live.textContent = "Live";
        live.title = "Show live data (press again to go back to the replay)";
        const row = document.createElement("div");
        row.className = "map-time-row";
        row.append(speedBox);
        body.append(title, row);
        box.append(toggle, live, body);
        const setOpen = (open) => {
            body.hidden = !open;
            toggle.setAttribute("aria-expanded", String(open));
            box.classList.toggle("open", open);
        };
        const isOpen = () => box.classList.contains("open");
        toggle.addEventListener("click", () => setOpen(!isOpen()));
        document.addEventListener("pointerdown", (e) => {
            if (isOpen() && !box.contains(e.target))
                setOpen(false);
        }, true);
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && isOpen()) {
                setOpen(false);
                toggle.focus();
            }
        });
        const update = () => {
            const { live: isLive, speed } = map.clock;
            slider.value = String(Math.log2(speed));
            slider.disabled = isLive;
            slider.setAttribute("aria-valuetext", formatSpeed(speed));
            shown.textContent = formatSpeed(speed);
            toggleText.textContent = formatSpeed(speed);
            toggle.classList.toggle("off", isLive);
            speedBox.classList.toggle("off", isLive);
            live.setAttribute("aria-pressed", String(isLive));
        };
        slider.addEventListener("input", () => {
            map.setTime(false, Math.min(SubwayMap.MAX_REPLAY_SPEED, Math.max(SubwayMap.MIN_REPLAY_SPEED, 2 ** Number(slider.value))));
            update();
        });
        live.addEventListener("click", () => {
            map.setTime(!map.clock.live);
            update();
        });
        update();
        parent.append(box);
        return box;
    }
    SubwayMap.addTimeControls = addTimeControls;
})(SubwayMap || (SubwayMap = {}));

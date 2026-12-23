// Open Peach's own buttons inside Sniffies' bottom bar. Runs in Peach's script world, after the bridge.
(function () {
  if (!globalThis.__openPeach || globalThis.__openPeachBar) return;
  globalThis.__openPeachBar = true;

  const MIN = 0.7, MAX = 1.2, STEP = 0.1;
  const send = (command, value = null) => {
    try { window.webkit.messageHandlers.peachStore.postMessage(JSON.stringify(["openPeach:" + command, value])); } catch (_) {}
  };
  // Peach buzzes on hold gestures; iPhone pages have no vibrate, the app does.
  if (!navigator.vibrate) {
    try { Object.defineProperty(navigator, "vibrate", { configurable: true, value: () => { send("buzz"); return true; } }); } catch (_) {}
  }

  // Alerts need the server this login lives on. Peach keeps it here once a chat list has loaded from it.
  let host = "";
  function shareHost() {
    let live = "";
    try { live = sessionStorage.getItem("peach_sniffies_api_host_v1") || ""; } catch (_) {}
    if (live && live !== host) { host = live; send("host", live); }
  }

  let zoom = Number(GM_getValue("openpeach_zoom", 1)) || 1;
  let panel = null;
  let announced = false;

  const line = (body) => `<svg viewBox="0 0 28 28" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICONS = {
    home: line('<path d="M8 8.5 2.5 14 8 19.5"/><path d="M18.5 9.5c-2.3-2-7.5-1-7.5 5 0 5 4.5 8 7.5 9 3-1 7.5-4 7.5-9 0-6-5.2-7-7.5-5Z"/><path d="M18.5 9.5c0-3 1.5-5 4.5-5.5"/>'),
    zoom: line('<circle cx="12" cy="12" r="8"/><path d="m18 18 6.5 6.5M8.5 12h7"/>'),
  };
  const CSS = `
    #lower-nav-zone .nav.bottom:has(> [data-open-peach]) { grid-template: none !important; grid-auto-flow: column !important; grid-auto-columns: minmax(0, 1fr) !important; }
    #lower-nav-zone .nav.bottom:has(> [data-open-peach]) > .nav-button { grid-area: auto !important; width: 100% !important; }
    [data-open-peach="home"] { order: -1; }
    [data-open-peach] > button { width: 100% !important; height: 50px; padding: 0; border: 0; background: transparent; color: #d4d9e4; display: flex; align-items: center; justify-content: center; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
    [data-open-peach] > button:active, [data-open-peach] > button[aria-expanded="true"] { color: var(--accent, #4b84e6); }
    #open-peach-zoom { position: fixed; right: 8px; z-index: 2147483000; display: flex; align-items: center; padding: 4px; border-radius: 28px; background: #131e33; border: 1px solid #2b3d63; box-shadow: 0 6px 24px rgba(0, 0, 0, .5); color: #fff; font: 600 16px/1 Roboto, -apple-system, sans-serif; -webkit-user-select: none; user-select: none; }
    #open-peach-zoom button { min-width: 48px; height: 48px; padding: 0 6px; border: 0; border-radius: 24px; background: transparent; color: inherit; font: inherit; touch-action: manipulation; }
    #open-peach-zoom button:active { background: #2b3d63; }
    #open-peach-zoom button:disabled { opacity: .3; }
    #open-peach-zoom [data-do="out"], #open-peach-zoom [data-do="in"] { font-size: 26px; font-weight: 400; }
    #open-peach-zoom [data-do="reset"] { min-width: 60px; }
    #open-peach-zoom [data-do="reload"] { padding: 0 14px; border-left: 1px solid #2b3d63; border-radius: 0 24px 24px 0; }`;

  function style() {
    if (document.getElementById("open-peach-bar-style")) return;
    const node = document.createElement("style");
    node.id = "open-peach-bar-style";
    node.textContent = CSS;
    (document.head || document.documentElement).append(node);
  }

  function place() {
    const bar = document.querySelector("#lower-nav-zone .nav.bottom");
    if (panel && bar) panel.style.bottom = Math.max(8, window.innerHeight - bar.getBoundingClientRect().top + 8) + "px";
  }

  function paint() {
    if (!panel) return;
    panel.querySelector('[data-do="reset"]').textContent = Math.round(zoom * 100) + "%";
    panel.querySelector('[data-do="out"]').disabled = zoom <= MIN + 0.001;
    panel.querySelector('[data-do="in"]').disabled = zoom >= MAX - 0.001;
  }

  function closePanel() {
    panel?.remove();
    panel = null;
    document.querySelector('[data-open-peach="zoom"] > button')?.setAttribute("aria-expanded", "false");
  }

  function setZoom(next) {
    zoom = Math.min(MAX, Math.max(MIN, Math.round(next * 10) / 10));
    send("zoom", zoom);
    paint();
  }

  function openPanel() {
    panel = document.createElement("div");
    panel.id = "open-peach-zoom";
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-label", "Page size");
    panel.innerHTML = '<button type="button" data-do="out" aria-label="Zoom out">−</button><button type="button" data-do="reset" aria-label="Reset zoom"></button><button type="button" data-do="in" aria-label="Zoom in">+</button><button type="button" data-do="reload">Reload</button>';
    panel.addEventListener("click", (event) => {
      event.stopPropagation();
      const action = event.target.closest("[data-do]")?.dataset.do;
      if (action === "out") setZoom(zoom - STEP);
      else if (action === "in") setZoom(zoom + STEP);
      else if (action === "reset") setZoom(1);
      else if (action === "reload") { closePanel(); send("reload"); }
    });
    document.body.append(panel);
    document.querySelector('[data-open-peach="zoom"] > button')?.setAttribute("aria-expanded", "true");
    paint();
    place();
  }

  function slot(name, label, act) {
    const cell = document.createElement("div");
    cell.className = "nav-button";
    cell.dataset.openPeach = name;
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label", label);
    button.innerHTML = ICONS[name];
    button.addEventListener("click", (event) => { event.stopPropagation(); act(); });
    cell.append(button);
    return cell;
  }

  function onScreen(cell) {
    const box = cell.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    return cell.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  }

  // Sniffies rebuilds this bar when it likes, so keep checking that the buttons are still in it.
  function sync() {
    shareHost();
    const bar = document.querySelector("#lower-nav-zone .nav.bottom");
    if (!bar) { if (panel) closePanel(); return; }
    style();
    if (!bar.querySelector(':scope > [data-open-peach="home"]')) bar.append(slot("home", "Back to Open Peach", () => { closePanel(); send("home"); }));
    if (!bar.querySelector(':scope > [data-open-peach="zoom"]')) bar.append(slot("zoom", "Zoom and reload", () => { if (panel) closePanel(); else openPanel(); }));
    if (!announced && onScreen(bar.querySelector(':scope > [data-open-peach="home"]'))) { announced = true; send("bar"); }
  }

  document.addEventListener("pointerdown", (event) => {
    if (panel && !panel.contains(event.target) && !event.target.closest?.('[data-open-peach="zoom"]')) closePanel();
  }, true);
  window.addEventListener("resize", () => requestAnimationFrame(place));
  setInterval(sync, 1000);
  sync();
})();

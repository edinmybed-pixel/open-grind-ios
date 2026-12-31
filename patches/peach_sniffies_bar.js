// Runs in the same isolated WKContentWorld as Peach's userscript.
(function () {
  if (!globalThis.__openPeach || globalThis.__peachSplitBar) return;

  const send = (command, value = null) => {
    try {
      window.webkit.messageHandlers.peachStore.postMessage(JSON.stringify(["openPeach:" + command, value]));
    } catch (_) {}
  };

  // iPhone pages have no vibrate. Keep Peach's existing hold gestures.
  if (!navigator.vibrate) {
    try {
      Object.defineProperty(navigator, "vibrate", { configurable: true, value: () => { send("buzz"); return true; } });
    } catch (_) {}
  }

  const lowerNav = "#lower-nav-zone .nav.bottom";
  const mapControls = "app-map-controls #map-controls-container";
  const editable = "textarea, input:not([type=button]):not([type=checkbox]):not([type=radio]), [contenteditable=true]";
  const svg = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const searchIcon = svg('<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>');
  const tabs = [
    ["grindr", "Grindr", '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'],
    ["rightNow", "Right Now", '<path d="M12 3c-2 4-4 6-4 9a4 4 0 0 0 8 0c0-3-2-5-4-9ZM4 14l-1 3m17-3 1 3m-9 2v2"/>'],
    ["interest", "Interest", '<path d="M12 2c1 5 6 6 6 12a6 6 0 1 1-12 0c0-2 1-4 3-6 0 3 2 3 2 3s2-4 1-9Z"/>'],
    ["inbox", "Inbox", '<path d="M3 13l3-8h12l3 8v6H3Z"/><path d="M3 13h5l2 3h4l2-3h5"/>'],
    ["chat", "Chat", '<path d="M17 10a7 7 0 0 1-7 7H4l1-3a7 7 0 1 1 12-4Z"/><path d="M15 20h6l-1-3a6 6 0 0 0-1-8"/>'],
    ["map", "Sniffies", '<path d="m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2Zm6-2v16m6-14v16"/>'],
    ["people", "People", '<circle cx="12" cy="8" r="3"/><path d="M6 21v-2a6 6 0 0 1 12 0v2M4 7a2 2 0 0 0 0 4m16-4a2 2 0 0 1 0 4M3 15a4 4 0 0 0-2 4m20-4a4 4 0 0 1 2 4"/>'],
    ["settings", "Settings", '<circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3m10-10h-3M5 12H2m17-7-2 2M7 17l-2 2m14 0-2-2M7 7 5 5"/><circle cx="12" cy="12" r="7"/>'],
  ];

  const bar = document.createElement("nav");
  bar.className = "peach-split-bar peach-bottom-bar";
  bar.setAttribute("aria-label", "Navigation");
  const buttons = new Map(tabs.map(([tab, label, icon]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "peach-split-tab peach-tab";
    button.dataset.group = ["chat", "map", "people"].includes(tab) ? "sniffies" :
      ["rightNow", "inbox", "settings"].includes(tab) ? "unified" : "grindr";
    button.innerHTML = `${svg(icon)}<span>${label}</span>`;
    button.addEventListener("click", () => {
      if (tab === "chat" || tab === "map" || tab === "people") select(tab);
      else send("grindr", tab);
    });
    bar.append(button);
    return [tab, button];
  }));

  const sheet = document.createElement("style");
  sheet.textContent = __SPLIT_BAR_CSS__ + `
    app-global-chat #tray-container[data-peach-clearance] {
      translate: 0 var(--peach-tray-shift) !important;
    }
    [data-peach-lift] { translate: 0 var(--peach-lift) !important; }
    [data-peach-trim] { clip-path: inset(0 0 var(--peach-trim) 0) !important; }
    #lower-nav-zone:has(.peach-split-bar) {
      padding-bottom: env(safe-area-inset-bottom) !important;
      background: var(--peach-bar-surface) !important;
    }
    #lower-nav-zone .nav.bottom:has(> .peach-split-bar) {
      display: block !important;
      padding: 0 !important;
      border: 0 !important;
      background: var(--peach-bar-surface) !important;
    }
    #lower-nav-zone .nav.bottom:has(> .peach-split-bar) > :not(.peach-split-bar) {
      display: none !important;
    }
    #lower-nav-zone .peach-split-bar {
      zoom: var(--peach-inverse-zoom, 1);
      padding-inline: max(env(safe-area-inset-left), env(safe-area-inset-right));
    }
    #lower-nav-zone .peach-split-bar[hidden] { display: none !important; }
    ${mapControls} [data-peach-search-replaced] { display: none !important; }
    ${mapControls} .peach-map-search {
      display: grid;
      place-items: center;
      width: 44px;
      height: 44px;
      padding: 0;
      margin-inline: auto;
      border: 0;
      border-radius: 50%;
      background: #0f1e35;
      color: #d4d9e4;
      cursor: pointer;
    }
    .peach-map-search svg { width: 26px; height: 26px; }
  `;

  let pending = null;
  let skin = "open-peach";
  let oldPath = "";
  let announced;
  let unread;
  let host = "";
  let frame = 0;
  let crosshair;
  let toolbar;

  const peopleTray = "app-global-chat #tray-container";
  let tray;
  const sizes = new ResizeObserver(schedule);
  sizes.observe(bar);
  function resetTray() {
    tray?.removeAttribute("data-peach-clearance");
    tray?.style.removeProperty("--peach-tray-shift");
  }
  function clearNavigation() {
    const next = document.querySelector(peopleTray);
    if (next !== tray) {
      resetTray();
      if (tray) sizes.unobserve(tray);
      tray = next;
      if (tray) sizes.observe(tray);
    }
    if (!tray) return;
    resetTray();
    if (!bar.isConnected || bar.hidden || !bar.offsetHeight || !tray.offsetHeight) return;
    const rect = tray.getBoundingClientRect();
    const nav = bar.getBoundingClientRect();
    if (rect.right <= nav.left || rect.left >= nav.right || rect.top >= nav.bottom) return;
    // Preserve the site's own transforms and only lift the overlapping portion.
    const overlap = Math.min(rect.bottom - nav.top, rect.top - (visualViewport?.offsetTop || 0));
    if (overlap <= 0 || getComputedStyle(tray).translate !== "none") return;
    const scale = rect.height / tray.offsetHeight;
    if (!(scale > 0)) return;
    tray.style.setProperty("--peach-tray-shift", -Math.ceil(overlap / scale) + "px");
    tray.setAttribute("data-peach-clearance", "");
  }

  // Sniffies places some panels (the Cruising Update composer on People) for its own,
  // shorter bottom bar, so their lower edge lands on top of Peach's taller bar as a
  // strip. Find what paints over the bar's top edge and lift it clear, or trim it
  // where it can't move. Panels meant to cover the bar run to the screen's bottom
  // edge (sheets, photo viewers, dialogs) and are left alone.
  const raised = new Set();
  function resetRaised() {
    for (const el of raised) {
      el.removeAttribute("data-peach-lift");
      el.removeAttribute("data-peach-trim");
      el.style.removeProperty("--peach-lift");
      el.style.removeProperty("--peach-trim");
    }
    raised.clear();
  }
  function clearStrips() {
    resetRaised();
    if (!bar.isConnected || bar.hidden || !bar.offsetHeight) return;
    const nav = bar.getBoundingClientRect();
    if (!(nav.width > 0)) return;
    const endsInBar = (r) => r.bottom > nav.top + 0.5 && r.bottom < nav.bottom - 1 && r.top < nav.top;
    const modal = "dialog, [role=dialog], [aria-modal=true], .cdk-overlay-container";
    const targets = new Set();
    for (const f of [0.08, 0.3, 0.5, 0.7, 0.92]) {
      const x = nav.left + nav.width * f;
      for (const el of document.elementsFromPoint(x, nav.top + 1)) {
        if (el === bar || bar.contains(el) || el.contains(bar)) break;
        if (el.closest(modal) || !endsInBar(el.getBoundingClientRect())) continue;
        let top = el;
        for (let up = el.parentElement; up && up !== document.body && !up.contains(bar) &&
          endsInBar(up.getBoundingClientRect()); up = up.parentElement) top = up;
        // An open chat covers the bar, and its text box also ends down here. Only a
        // strip with the bar showing right below it is in the way.
        const below = (top.getBoundingClientRect().bottom + nav.bottom) / 2;
        if (bar.contains(document.elementFromPoint(x, below))) targets.add(top);
      }
    }
    for (const el of targets) {
      const rect = el.getBoundingClientRect();
      const scale = el.offsetHeight ? rect.height / el.offsetHeight : 1;
      if (!(scale > 0)) continue;
      const overlap = rect.bottom - nav.top;
      const style = getComputedStyle(el);
      const room = rect.top - (visualViewport?.offsetTop || 0);
      if (/^(fixed|sticky)$/.test(style.position) && style.translate === "none" && room >= overlap) {
        el.style.setProperty("--peach-lift", -Math.ceil(overlap / scale) + "px");
        el.setAttribute("data-peach-lift", "");
      } else {
        el.style.setProperty("--peach-trim", Math.ceil(overlap / scale) + "px");
        el.setAttribute("data-peach-trim", "");
      }
      raised.add(el);
    }
  }

  function setZoom(zoom) {
    schedule();
    bar.style.setProperty("--peach-inverse-zoom", String(1 / Math.min(1.2, Math.max(0.7, zoom))));
  }

  function badge(tab, visible, label) {
    const button = buttons.get(tab);
    const current = button.querySelector(".peach-split-dot");
    if (visible && !current) {
      const dot = document.createElement("span");
      dot.className = "peach-split-dot";
      dot.setAttribute("role", "img");
      dot.setAttribute("aria-label", label);
      button.append(dot);
    } else if (!visible) current?.remove();
  }

  const hostKey = "peach_sniffies_api_host_v1";
  function updateHost() {
    let live = "";
    try { live = sessionStorage.getItem(hostKey) || ""; } catch (_) {}
    if (live && live !== host) {
      host = live;
      send("host", live);
    }
  }

  function nativeTabs() {
    toolbar = document.querySelector(lowerNav);
    if (!toolbar) return null;
    const chat = toolbar.querySelector('button[data-testid="chatButtonIcon"]');
    const people = toolbar.querySelector('button[data-testid="globalChatIcon"]');
    return chat && people ? { chat, people } : null;
  }

  function activeTab(path) {
    if (/^\/chat(?:\/|$)|^\/profile\/[^/]+\/chat(?:\/|$)/.test(path)) return "chat";
    if (/^\/global-chat(?:\/|$)/.test(path)) return "people";
    return "map";
  }

  function select(tab) {
    if (tab !== "chat" && tab !== "map" && tab !== "people") return;
    pending = tab;
    schedule();
  }

  function goToTab(native) {
    if (!pending || !native) return;
    const tab = pending;
    const path = location.pathname;
    const current = activeTab(path);
    const target = tab === "map" ? native[current] : native[tab];
    if (target?.disabled) return;
    pending = null;
    if ((tab === "chat" && path !== "/chat") || (tab === "people" && current !== "people")) {
      target.click();
    } else if (tab === "map" && path !== "/") {
      if (target?.classList.contains("active")) target.click();
      else {
        // The map is the Angular root route and has no lower-nav button.
        // Angular handles browser popstate in the already loaded document.
        history.pushState(null, "", "/");
        window.dispatchEvent(new PopStateEvent("popstate"));
      }
    }
  }

  const search = document.createElement("button");
  search.type = "button";
  search.className = "peach-map-search lower-map-icon";
  search.setAttribute("aria-label", "Search");
  search.innerHTML = searchIcon;
  search.addEventListener("click", () => globalThis.PeachSearch?.open?.());

  function syncSearch() {
    const target = document.querySelector(`${mapControls} [data-testid="crosshairsIcon"]`)?.closest(".find-on-map");
    const next = typeof globalThis.PeachSearch?.open === "function" ? target : null;
    if (crosshair !== next) {
      crosshair?.removeAttribute("data-peach-search-replaced");
      search.remove();
      crosshair = next;
    }
    if (crosshair && !search.isConnected) {
      crosshair.after(search);
      crosshair.setAttribute("data-peach-search-replaced", "");
    }
  }

  function sync() {
    frame = 0;
    if (!document.head) return;
    if (!sheet.isConnected) document.head.append(sheet);
    if (document.documentElement.dataset.peachSkin !== skin) document.documentElement.dataset.peachSkin = skin;
    updateHost();

    const native = nativeTabs();
    if (native) {
      const nextUnread = Boolean(native.chat.querySelector('[data-testid="chatListNewMsgDot"]'));
      if (unread !== nextUnread) {
        unread = nextUnread;
        badge("chat", unread, "Unread Sniffies messages");
        send("unread", unread);
      }
    }
    goToTab(native);
    oldPath = location.pathname;
    const usable = Boolean(native && !native.chat.disabled && !native.people.disabled);
    if (usable && bar.parentElement !== toolbar) toolbar.append(bar);
    if (!usable) bar.remove();
    if (announced !== usable) {
      announced = usable;
      send("bar", usable);
    }
    const current = activeTab(oldPath);
    for (const [tab, button] of buttons) {
      button.classList.toggle("is-active", tab === current);
      if (tab === current) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    const keyboard = window.visualViewport;
    bar.hidden = Boolean(document.activeElement?.matches(editable) && keyboard &&
      innerHeight - keyboard.height * keyboard.scale > 100);
    clearNavigation();
    clearStrips();
    syncSearch();
    globalThis.__peachSniffiesBridge?.schedule();
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(sync);
  }

  function relevant(records) {
    if (oldPath !== location.pathname) return true;
    const zones = "#lower-nav-zone, app-map-controls, app-global-chat, #tray-container, app-chat-list, app-profile";
    return records.some(({ target, addedNodes, removedNodes }) => {
      if (bar.contains(target)) return false;
      if (target instanceof Element && target.closest(zones)) return true;
      return [...addedNodes, ...removedNodes].some((node) =>
        node instanceof Element && (node.matches(zones) || node.querySelector(zones)));
    });
  }

  globalThis.__peachSplitBar = {
    select,
    setZoom,
    setSkin(value) { skin = value; schedule(); },
    setGrindrUnread: (value) => badge("inbox", value, "Unread Grindr messages"),
  };
  const savedZoom = Number(GM_getValue("openpeach_zoom", 1)) || 1;
  setZoom(Math.round(savedZoom * 10) / 10);

  new MutationObserver((records) => {
    if (relevant(records)) schedule();
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled"] });
  // The userscript writes the host from its API response, which need not also
  // change a nav element. Observe its exact storage write without a timer.
  try {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      setItem.call(this, key, value);
      if (key === hostKey && this === sessionStorage) updateHost();
    };
  } catch (_) {}

  document.addEventListener("DOMContentLoaded", schedule);
  window.addEventListener("resize", schedule);
  document.addEventListener("transitionend", event => {
    if (event.target === tray || event.target === toolbar) schedule();
  });
  window.addEventListener("popstate", schedule);
  window.addEventListener("pageshow", schedule);
  window.visualViewport?.addEventListener("resize", schedule);
  document.addEventListener("focusin", schedule);
  document.addEventListener("focusout", schedule);
  send("ready");
  schedule();
})();

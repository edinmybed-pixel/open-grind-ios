// Runs in the isolated Peach content world. Only the three relevant lists are observed.
(function () {
  if (!globalThis.__openPeach || globalThis.__peachSniffiesBridge) return;

  const key = "peach.sniffies.profileCache.v1";
  const ttl = 3 * 60 * 60 * 1000;
  const idPattern = /^[a-f0-9]{24}$/i;
  const text = (root, selector) => root.querySelector(selector)?.textContent?.replace(/\s+/g, " ").trim().slice(0, 700) || undefined;
  const test = (name) => `[data-testid="${name}"]`;
  const profileSelector = "app-profile";
  const chatsSelector = "app-chat-list";
  const feedSelector = "app-global-chat #tray-container";
  let profileCache = {};
  try {
    profileCache = Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem(key) || "{}"))
      .filter(([id, entry]) => idPattern.test(id) && Date.now() - entry?.cachedAt < ttl));
  } catch (_) {}

  function photoUrl(value) {
    try {
      const url = new URL(value);
      const allowed = ["profile.sniffiesassets.com", "chat.sniffiesassets.com", "site.sniffiesassets.com"];
      if (url.protocol === "https:" && allowed.includes(url.hostname) &&
          !/^\/(default|halloween)-avatars\//i.test(url.pathname)) return url.href;
    } catch (_) {}
    return null;
  }

  function extractCssBgUrl(el) {
    if (!el) return null;
    const raw = el.style.backgroundImage || getComputedStyle(el).backgroundImage;
    const match = raw.match(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)]*?))\s*\)/i);
    return match ? photoUrl(match[1] || match[2] || match[3]) : null;
  }

  function avatar(root) {
    return extractCssBgUrl(root.querySelector(test("avatarImage"))) ||
      photoUrl(root.querySelector(`${test("userProfileImage")} img.hidden-img`)?.getAttribute("src"));
  }

  const estimates = new WeakMap();
  function timestamp(root, selector, fingerprint, fallback = 0) {
    const value = root.querySelector(`time[datetime], ${selector}[title]`);
    const stamp = Date.parse(value?.getAttribute("datetime") || value?.getAttribute("title") || "");
    if (Number.isFinite(stamp)) return stamp;
    const prior = estimates.get(root);
    if (prior?.fingerprint === fingerprint) return prior.stamp;
    const relative = text(root, selector) || "";
    const elapsed = relative.match(/^(\d+)\s*(s(?:ec(?:ond)?s?)?|m(?:in(?:ute)?s?)?|h(?:ours?|rs?)?|d(?:ays?)?)(?:\s+ago)?$/i);
    const factor = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
    const estimated = elapsed ? Date.now() - Number(elapsed[1]) * factor[elapsed[2][0].toLowerCase()] :
      /^(?:now|just now)$/i.test(relative) ? Date.now() : /^(?:yesterday)$/i.test(relative) ? Date.now() - factor.d : fallback;
    estimates.set(root, { fingerprint, stamp: estimated });
    return estimated;
  }

  function scrapeSniffiesChatList(root) {
    return [...root.querySelectorAll("chat-list-vertical-item[id]")].slice(0, 300).flatMap((host, index) => {
      if (!idPattern.test(host.id)) return [];
      const avatarUrl = avatar(host);
      const preview = host.querySelector(test("msgConversationPreview"));
      const mine = Boolean(preview?.querySelector('i.fa-reply[title="Sent By You"]'));
      const badge = host.querySelector(test("messageNewBadgeCount"));
      const unreadCount = badge ? parseInt(badge.textContent.trim(), 10) || 1 : 0;
      const account = host.querySelector(".content-icons i.before-text")?.title || "";
      const previewText = text(host, test("msgConversationPreview")) || "";
      return [{
        profileId: host.id.toLowerCase(), avatarUrl,
        isOnline: Boolean(host.querySelector(test("onlineStatus"))),
        accountType: /verified/i.test(account) ? "Verified" : /anonymous/i.test(account) ? "Anonymous" : "Registered",
        lastSenderIsMe: preview ? mine : null,
        unreadByMe: !mine && (unreadCount > 0 || Boolean(host.querySelector('[data-testid="textBold"], .bold'))),
        unreadCount, previewText,
        isMediaPreview: Boolean(preview?.querySelector("i.fa-image, i.fa-images, .sent-photo-preview")),
        relativeTime: text(host, ".content-timestamp") || "",
        timestampMs: timestamp(host, ".content-timestamp", `${host.id}:${mine}:${previewText}`, Date.now() - index * 1000),
      }];
    });
  }

  function scrapeActiveSniffiesProfile(root, profileId) {
    const names = {
      displayName: "cruiserNameLabel", profileLabel: "cruiserProfileLabel", age: "ageStat",
      position: "attitudeStat", body: "bodyStat", endowment: "endowmentStat", weight: "weightInKgStat",
      headline: "profileHeadlineTableContainer", hosting: "profilePlaceAndTimeComponent",
      distance: "distanceButton", lastSeen: "connectionStatus",
    };
    const details = Object.fromEntries(Object.entries(names).map(([field, name]) => [field, text(root, test(name))]));
    const avatarUrl = avatar(root);
    if (!details.displayName && !details.profileLabel && !details.age && !details.position && !avatarUrl) return;
    const matchedTags = [...root.querySelectorAll(`${test("profileCruiserFullStatsContainer")} .has-match[data-testid]`)]
      .map((tag) => tag.getAttribute("data-testid"));
    const next = { ...details, profileId, avatarUrl, hasPhoto: Boolean(avatarUrl), matchedTags };
    const previous = profileCache[profileId];
    const { cachedAt, ...fields } = previous || {};
    if (Date.now() - cachedAt < ttl && JSON.stringify(fields) === JSON.stringify(next)) return;
    profileCache[profileId] = { ...next, cachedAt: Date.now() };
    for (const [id, entry] of Object.entries(profileCache)) {
      if (Date.now() - entry.cachedAt >= ttl) delete profileCache[id];
    }
    try { localStorage.setItem(key, JSON.stringify(profileCache)); } catch (_) {}
  }

  function scrapeCruisingUpdates(root) {
    return [...root.querySelectorAll('app-global-chat-user-container [data-testid="globalChat-message"][id]')]
      .slice(0, 150).flatMap((row) => {
        if (!idPattern.test(row.id) || row.querySelector(".flagged, .me")) return [];
        const hosting = text(row, "app-global-chat-user-hosting-status");
        const latest = [...row.querySelectorAll("app-global-chat-user-message")].at(-1);
        const headline = (latest && text(latest, test("globalChatMsgBodyText"))) ||
          text(row, "app-global-chat-user-place-status") || hosting;
        const img = latest?.querySelector("img");
        const photo = img && photoUrl(img.currentSrc || img.src);
        // Respect the site's content gating by using only post content rendered in the tray.
        if (!headline && !photo) return [];
        return [{
          profileId: row.id.toLowerCase(), stats: text(row, test("userStats")) || "",
          headline: headline || "", photoUrl: photo || null, avatarUrl: avatar(row),
          isOnline: Boolean(row.querySelector(test("onlineStatus"))), isHosting: Boolean(hosting),
          distanceText: text(row, ".chat-distance") || "",
          relativeTime: text(row, test("messageTimestamp")) || "",
          timestampMs: timestamp(row, test("messageTimestamp"), `${row.id}:${headline}:${photo}`),
        }];
      });
  }

  function scrapeActiveSniffiesMessages(limit = 30) {
    const nodes = document.querySelectorAll('#chat-profile-messages-container .chat-message[id^="message-"], #chat-profile-messages-container .chat-photo-message[id^="message-"]');
    return [...nodes].slice(-Math.max(1, Math.min(100, limit))).map((node) => {
      const direction = node.classList.contains("sent_message") ? "outgoing" : "incoming";
      const media_present = node.matches(".chat-photo-message") || Boolean(node.querySelector(test("chatSentImage")));
      const clone = node.cloneNode(true);
      clone.querySelectorAll("chat-message-reactions, .chat-message-reactions").forEach((reaction) => reaction.remove());
      return { direction, message_id: node.id.slice("message-".length),
        text: media_present ? "" : clone.textContent.replace(/\s+/g, " ").trim().slice(0, 700), media_present };
    });
  }

  let chats;
  let posts;
  let published = "";
  let frame = 0;
  let profileRoot;
  let profilePath;
  const roots = new Map();
  const observer = new MutationObserver(schedule);
  const selectors = [profileSelector, chatsSelector, feedSelector];

  function scan() {
    frame = 0;
    for (const selector of selectors) {
      const next = document.querySelector(selector);
      if (next === roots.get(selector)) continue;
      roots.set(selector, next);
      observer.disconnect();
      for (const root of roots.values()) {
        if (root) observer.observe(root, { childList: true, subtree: true, characterData: true,
          attributes: true, attributeFilter: ["id", "class", "style", "src", "title", "datetime"] });
      }
    }
    const profile = roots.get(profileSelector);
    const id = location.pathname.match(/^\/profile\/([a-f0-9]{24})\/?$/i)?.[1]?.toLowerCase();
    // Angular can keep the old profile in place briefly while a new route loads.
    if (id && profile && (profile !== profileRoot || profilePath === id)) {
      profileRoot = profile;
      profilePath = id;
      scrapeActiveSniffiesProfile(profile, id);
    }
    const chatList = roots.get(chatsSelector);
    if (chatList) chats = scrapeSniffiesChatList(chatList);
    const tray = roots.get(feedSelector);
    if (tray && /^\/global-chat(?:\/|$)/.test(location.pathname)) posts = scrapeCruisingUpdates(tray);

    const profiles = Object.values(profileCache).filter((entry) => Date.now() - entry.cachedAt < ttl)
      .slice(-300).map(({ profileId, displayName, profileLabel, age, position, hosting, distance, avatarUrl, hasPhoto, cachedAt }) =>
        ({ profileId, displayName, profileLabel, age, position, hosting, distance, avatarUrl, hasPhoto, matchedTags: [], cachedAt }));
    const snapshot = JSON.stringify({ chats, posts, profiles });
    if (snapshot === published) return;
    try {
      window.webkit.messageHandlers.peachStore.postMessage(JSON.stringify(["openPeach:inboxSnapshot", snapshot]));
      published = snapshot;
    } catch (_) {}
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(scan);
  }

  globalThis.__peachSniffiesBridge = { schedule, scrapeActiveSniffiesMessages };
  schedule();
})();

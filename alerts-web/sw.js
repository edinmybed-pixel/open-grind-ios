// Shows Sniffies' own push alerts. Nothing leaves the phone: the last alert is kept here only so a tap can find its chat.
const BOX = "peach-alerts";
const TEXT = {
  NEW_MESSAGE_TEXT_TITLE: "New message", NEW_MESSAGE_TEXT_BODY: "Someone sent you a message",
  NEW_MESSAGE_PHOTO_TITLE: "Photo received", NEW_MESSAGE_PHOTO_BODY: "Someone sent you a photo",
  NEW_CONVERSATION_TITLE: "New conversation 💬", NEW_CONVERSATION_TEXT_BODY: "Someone started a conversation with you",
};
// Sniffies sends names of phrases, not phrases. Unknown ones become readable words.
const say = (value, fallback) => {
  if (typeof value !== "string" || !value) return fallback;
  if (TEXT[value]) return TEXT[value];
  if (/^NEW_[A-Z_]+_BODY$/.test(value)) return "Someone posted in your group";
  if (/^NEW_[A-Z_]+_TITLE$/.test(value)) return "New group message";
  return value;
};

function profileIn(data) {
  const paths = [data?.targetPath, data?.onActionClick?.default?.url];
  for (const path of paths) {
    const found = typeof path === "string" && path.match(/\/profile\/([0-9a-f]{24})(?:[/?#]|$)/i);
    if (found) return found[1].toLowerCase();
  }
  return "";
}

async function keep(name, value) {
  const box = await caches.open(BOX);
  await box.put("/_" + name, new Response(JSON.stringify(value)));
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let sent = null;
  try { sent = event.data?.json()?.notification ?? null; } catch (_) {}
  const data = sent?.data && typeof sent.data === "object" ? sent.data : {};
  const profile = profileIn(data);
  // iOS cancels the signup if a push shows nothing, so always show something.
  event.waitUntil(Promise.all([
    self.registration.showNotification(say(sent?.title, "Sniffies"), {
      body: say(sent?.body, "Something new on Sniffies"),
      icon: "/icon-180.png",
      tag: typeof sent?.tag === "string" && sent.tag ? sent.tag : profile || undefined,
      data: { profile },
    }),
    keep("last", { at: Date.now(), chat: !!profile }),
  ]));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const profile = event.notification.data?.profile || "";
  event.waitUntil((async () => {
    // iOS sometimes opens the start page instead of the address asked for, so leave the target here too.
    await keep("tapped", { at: Date.now(), profile });
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (open.length) {
      open[0].postMessage("tapped");
      return open[0].focus();
    }
    return self.clients.openWindow("/");
  })());
});

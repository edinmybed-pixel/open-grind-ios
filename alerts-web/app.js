// Sniffies' public push key, from sniffies.com. Alerts only arrive if they are signed with it.
const SNIFFIES_KEY = "BKsIBrZgxMyCBGQyAXt9DoxfnSpCndb1sqO-kjK21NEBkPKG9enTHr8xKB_pzoJwdxlLlTtsJGy6LxmK0kDOQls";
const APP = "peachapp://";
const TAP_LASTS_MS = 60_000;
const $ = (id) => document.getElementById(id);
const screens = ["install", "start", "connect", "going"];
const show = (name) => screens.forEach((id) => { $(id).hidden = id !== name; });
const problem = (text) => { $("problem").textContent = text; $("problem").hidden = !text; };

const keyBytes = () => {
  const raw = atob(SNIFFIES_KEY.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
const pack = (value) => btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function take(name, forget) {
  const box = await caches.open("peach-alerts");
  const found = await box.match("/_" + name);
  if (!found) return null;
  if (forget) await box.delete("/_" + name);
  return found.json();
}

async function keep(name, value) {
  const box = await caches.open("peach-alerts");
  await box.put("/_" + name, new Response(JSON.stringify(value)));
}

const standalone = () => navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;

async function refresh() {
  if (!standalone()) return show("install");
  if (!("PushManager" in window)) { show("start"); $("turn-on").disabled = true; return problem("This iPhone needs iOS 16.4 or later."); }
  const worker = await navigator.serviceWorker.ready;
  const signup = await worker.pushManager.getSubscription();
  if (!signup || Notification.permission !== "granted") return show("start");
  $("to-peach").href = APP + "push?s=" + pack(signup.toJSON());
  const last = await take("last", false);
  const asked = await take("asked", false);
  // Peach can't report back here, so only an alert that really arrived counts as connected.
  $("state").textContent = last ? "Sniffies alerts are working on this phone."
    : asked ? "If Peach said alerts are on, you're set. This changes when the first one arrives."
    : "This phone is ready. Connect it to your Sniffies login in Peach.";
  $("to-peach").textContent = last || asked ? "Connect again" : "Connect to Peach";
  $("to-peach").classList.toggle("main", !last);
  $("last").textContent = last
    ? "Last Sniffies alert: " + new Date(last.at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) + (last.chat ? "" : " (it didn't say which chat)")
    : "No Sniffies alerts yet.";
  show("connect");
}

// A tapped alert: straight on to Peach. iOS may want a tap first, so the button stays.
async function follow() {
  const tapped = await take("tapped", true);
  if (!tapped || Date.now() - tapped.at > TAP_LASTS_MS) return false;
  const link = APP + "sniffies" + (/^[0-9a-f]{24}$/.test(tapped.profile) ? "?profile=" + tapped.profile : "");
  $("go").href = link;
  $("go").textContent = tapped.profile ? "Open his chat in Peach" : "Open Sniffies in Peach";
  show("going");
  location.href = link;
  return true;
}

async function look() {
  problem("");
  try { if (!(await follow())) await refresh(); } catch (error) { problem("Something broke: " + error.message); }
}

$("turn-on").addEventListener("click", async () => {
  problem("");
  try {
    if ((await Notification.requestPermission()) !== "granted") return problem("Notifications are off for Peach Alerts. Turn them on in iPhone Settings, Notifications, Peach Alerts.");
    const worker = await navigator.serviceWorker.ready;
    await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes() });
    await refresh();
  } catch (error) { problem("Couldn't turn on alerts: " + error.message); }
});
$("test").addEventListener("click", async () => {
  const worker = await navigator.serviceWorker.ready;
  await worker.showNotification("Test alert", { body: "Tap me. Peach should open on Sniffies.", icon: "/icon-180.png", data: { profile: "" } });
});
$("off").addEventListener("click", async () => {
  const worker = await navigator.serviceWorker.ready;
  await (await worker.pushManager.getSubscription())?.unsubscribe();
  await take("asked", true);
  await take("last", true);
  await refresh();
});
$("to-peach").addEventListener("click", () => { keep("asked", { at: Date.now() }); });
$("back").addEventListener("click", () => refresh());
// Still here a moment after tapping: no app on this phone knows the link, so it is a Peach from before alerts.
for (const id of ["to-peach", "go"]) $(id).addEventListener("click", () => {
  problem("");
  setTimeout(() => { if (!document.hidden) problem("Did Safari say the address is invalid? This Peach is too old for alerts. Install the new build, then tap again."); }, 2500);
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js");
  navigator.serviceWorker.addEventListener("message", (event) => { if (event.data === "tapped") look(); });
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) look(); });
look();

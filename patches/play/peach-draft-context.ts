// Pure context for Peach reply requests. Device local time, not server UTC.
export type DraftTurn = { direction: string; text: string; media_present?: boolean; timestamp?: number };

const normalize = (text: string) => text.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/[.!]+$/g, "").trim();
const gratitude = /^(?:(?:thank(?:s| you| u)|thx|ty)(?: (?:man|dude|bro|though|so much|a lot))?|much appreciated)$/;
const courtesy = /^(?:yw|y w|you're welcome|youre welcome|ur welcome|you are welcome|no problem|np|no worries|anytime|of course)$/;

// Only a proven courtesy exchange closes automatically. A question, new media,
// or an explicit manual request is never suppressed.
export function closedCourtesyTurn(messages: DraftTurn[]): boolean {
  const last = messages.at(-1), before = messages.at(-2);
  return !!last && !!before && last.direction === "incoming" && before.direction === "outgoing" &&
    !last.media_present && gratitude.test(normalize(before.text)) && courtesy.test(normalize(last.text));
}

export function localClock(now = new Date()): string {
  return now.toLocaleString("en-US", {weekday:"short", month:"short", day:"numeric", hour:"numeric", minute:"2-digit"});
}

export function messageAge(timestamp?: number, now = Date.now()): string {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp <= 0 || timestamp > now) return "";
  const mins = Math.floor((now - timestamp) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return mins + (mins === 1 ? " minute ago" : " minutes ago");
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + (hours === 1 ? " hour ago" : " hours ago");
  const days = Math.floor(hours / 24);
  return days + (days === 1 ? " day ago" : " days ago");
}

// Reject recognizably present-tense small-talk greetings, not future plans.
export function wrongTimeGreeting(reply: string, now = new Date()): boolean {
  const s = normalize(reply);
  return now.getHours() < 18 && now.getHours() >= 5 &&
    /^(?:hey[, ]+)?(?:how(?:'s| is) (?:your|ur) night(?: going| been)?|how(?:'s| is) (?:your|ur) evening(?: going)?|good evening)[?!. ]*$/.test(s);
}

import test from "node:test";
import assert from "node:assert/strict";
import { isBare, mergeInbox, profileBasics, profilePhotoUrls, sharedPhotos, sniffiesRows, withBasics } from "./peach-sniffies-rows.ts";
import { initials, pickDecoy } from "./peach-decoy-names.ts";
const id = (n) => String(n).padStart(24, "a");
const me = id(1);
const chat = (n, minute, extra = {}) => ({ _id: "c" + n, author1: me, author2: id(n), unreadCount: 0,
  lastSentMessage: { author: id(n), body: "hey " + n, createdAt: `2026-12-30T10:${String(minute).padStart(2, "0")}:00.000Z` }, ...extra });
const him = (n, age = 34) => ({ _id: id(n), distance: 1.2, data: { profile: { images: [{ path: "b.jpg" }, { path: "a.jpg", isPrimary: true }], extended: { stats: { age }, sexuality: { attitude: "Vers Top" } } } } });
const answer = (conversations, people, pinned = []) => ({ conversationData: { conversations, pinnedConversations: pinned }, partialVisitorData: people });

test("a Sniffies chat becomes a row for the other guy, main photo first", () => {
  const [row] = sniffiesRows(answer([chat(2, 5, { unreadCount: 2 }), chat(3, 1)], [him(2), him(3)]));
  assert.equal(row.profileId, id(2)); assert.equal(row.unread, 2); assert.equal(row.mine, false);
  assert.equal(row.age, 34); assert.equal(row.position, "vers top"); assert.equal(row.miles, 1.2);
  assert.deepEqual(row.photos, ["a.jpg", "b.jpg"].map((f) => `https://profile.sniffiesassets.com/${id(2)}/${f}`));
});
test("one lone chat still finds the right guy, and an unclear one is left out", () => {
  assert.equal(sniffiesRows(answer([chat(2, 5)], [him(2)]))[0].profileId, id(2));
  assert.deepEqual(sniffiesRows(answer([chat(2, 5)], [])), []);
  assert.equal(sniffiesRows(answer([chat(2, 5), chat(3, 4), chat(4, 6, { participants: [id(9)] })], [him(2), him(3)])).length, 2);
});
test("missing or bad details are dropped, never guessed", () => {
  const [row] = sniffiesRows(answer([chat(2, 5), chat(3, 1)], [him(2, 17), him(3)]));
  assert.equal(row.age, null);
  assert.deepEqual(sniffiesRows(null), []); assert.deepEqual(sniffiesRows({ conversationData: 4 }), []);
});
test("photo addresses only come from plain file names, and vanishing pics are skipped", () => {
  const withPic = (file, extra = {}) => sniffiesRows(answer([chat(2, 5, { lastSentMessage: { author: id(2), file, createdAt: "2026-12-30T10:05:00.000Z", ...extra } }), chat(3, 1)], [him(2), him(3)]))[0].lastPic;
  assert.equal(withPic("x-chat-pic.jpg"), `https://chat.sniffiesassets.com/${id(2)}/x-chat-pic.jpg`);
  assert.equal(withPic("../evil"), null); assert.equal(withPic("https://evil.example/x.jpg"), null);
  assert.equal(withPic("x.jpg", { embed: { expireAt: "2027-01-01" } }), null);
  assert.deepEqual(sharedPhotos(id(2), { items: [{ file: "a.jpg" }, { file: "a/b" }], nextCursor: "n" }), { urls: [`https://chat.sniffiesassets.com/${id(2)}/a.jpg`], next: "n" });
});
test("both apps merge by time, pinned stay up, older Sniffies chats wait for Grindr's pages", () => {
  const entries = [{ id: "p", t: 1, pin: true }, { id: "a", t: 100 }, { id: "b", t: 50 }];
  const row = (n, at) => ({ conversationId: n, at, pinned: false });
  const merge = (complete) => mergeInbox({ entries, rows: [row("x", 120), row("y", 70), row("z", 10)], complete, timeOf: (e) => e.t, pinnedOf: (e) => !!e.pin, keyOf: (e) => e.id }).map((i) => i.key).join(" ");
  assert.equal(merge(false), "g:p s:x g:a s:y g:b");
  assert.equal(merge(true), "g:p s:x g:a s:y g:b s:z");
});
test("decoy names never repeat", () => {
  const taken = new Set();
  for (let i = 0; i < 1100; i++) { const name = pickDecoy("g:" + i, taken); assert.ok(!taken.has(name)); taken.add(name); }
  assert.equal(pickDecoy("s:abc", new Set()), pickDecoy("s:abc", new Set())); assert.equal(initials("Paul Storage Unit"), "PS");
});
test("people keyed by id without their own _id still give the row his age, position and photos", () => {
  const keyed = (n) => { const { _id, ...rest } = him(n); return rest; };
  const rows = sniffiesRows(answer([chat(2, 5), chat(3, 1)], { [id(2)]: keyed(2), [id(3)]: keyed(3) }));
  assert.equal(rows[0].age, 34); assert.equal(rows[0].position, "vers top");
  assert.equal(rows[0].photos[0], `https://profile.sniffiesassets.com/${id(2)}/a.jpg`);
});
test("photo paths with his id or his whole address work, a safe photo goes first, others' are refused", () => {
  const urls = profilePhotoUrls(id(2), [
    { path: "n.jpg", isPrimary: true, classification: "NSFW" },
    { path: `${id(2)}/s.jpg`, classification: "SFW" },
    { path: `https://profile.sniffiesassets.com/${id(2)}/w.jpg` },
    { path: `https://profile.sniffiesassets.com/${id(3)}/x.jpg` }, { path: "../x" },
  ]);
  assert.deepEqual(urls, ["s.jpg", "w.jpg", "n.jpg"].map((f) => `https://profile.sniffiesassets.com/${id(2)}/${f}`));
});
test("a bare row is filled from his profile lookup, never over what the chat list sent", () => {
  const [row] = sniffiesRows(answer([chat(2, 5), chat(3, 1)], [him(3)]));
  assert.ok(isBare(row)); assert.equal(row.name, null);
  const looked = profileBasics(id(2), { data: { _id: id(2), displayName: " Jay ", profile: { images: [{ path: "p.jpg" }], extended: { stats: { age: "41" }, health: { hiv: "x" } } } } });
  assert.deepEqual(looked, { age: 41, position: null, name: "Jay", photos: [`https://profile.sniffiesassets.com/${id(2)}/p.jpg`] });
  assert.equal(profileBasics(id(2), { data: { _id: id(3), profile: {} } }), null);
  const filled = withBasics({ ...row, position: "top" }, looked);
  assert.equal(filled.age, 41); assert.equal(filled.position, "top"); assert.equal(filled.name, "Jay");
});
test("row states: unread, your turn, seen and sent, and nothing when it isn't known", async () => {
  const fs = await import("node:fs"); const os = await import("node:os"); const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "peach-row-"));
  for (const [from, name] of [[".", "peach-row-state.ts"], ["../needs-reply", "peach-needs-reply.ts"]])
    fs.copyFileSync(new URL(`${from}/${name}`, import.meta.url), path.join(dir, name));
  const { grindrState, sniffiesState } = await import(path.join(dir, "peach-row-state.ts"));
  assert.equal(sniffiesState({ unread: 2, mine: false }), "unread");
  assert.equal(sniffiesState({ unread: 0, mine: false }), "turn");
  assert.equal(sniffiesState({ unread: 0, mine: true }), "sent");
  const base = { id: "c", unread: 0, activity: 100, participants: [7], ourProfileId: 1 };
  const msg = (senderId, timestamp) => ({ conversationId: "c", senderId, timestamp, type: "Text" });
  assert.equal(grindrState({ ...base, unread: 1 }), "unread");
  assert.equal(grindrState(base), null);
  assert.equal(grindrState({ ...base, checked: { activity: 100, direction: "incoming" } }), "turn");
  assert.equal(grindrState({ ...base, checked: { activity: 90, direction: "incoming" } }), null);
  assert.equal(grindrState({ ...base, cached: { messages: [msg(1, 100)], lastReadTimestamp: null } }), "sent");
  assert.equal(grindrState({ ...base, cached: { messages: [msg(7, 50), msg(1, 100)], lastReadTimestamp: 100 } }), "seen");
  assert.equal(grindrState({ ...base, cached: { messages: [msg(1, 80)], lastReadTimestamp: 80 } }), null);
});

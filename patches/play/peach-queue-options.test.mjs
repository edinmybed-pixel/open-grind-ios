import assert from "node:assert/strict";
import test from "node:test";
import { evaluateQueue, normalizeQueueOptions, DEFAULT_QUEUE_OPTIONS, loadQueueOptions, saveQueueOptions } from "./peach-queue-options.ts";

const now = 1_800_000_000_000;
const hour = 3_600_000;
const mile = 1609.344;
const row = (id, activity, participant = {}, other = {}) => ({
	conversationId: id, lastActivityTimestamp: activity, unreadCount: 1, muted: false,
	participants: [{ profileId: 1, distanceMetres: 0 }, { profileId: 2, ...participant }],
	...other
});
const evaluate = (rows, options = {}, current = null, seen = new Map()) =>
	evaluateQueue(rows, 1, { ...DEFAULT_QUEUE_OPTIONS, ...options }, current, seen, now);
test("off preserves newest-first unread, not-muted queue and run exclusions", () => {
	const result = evaluate([row("a", 1), row("b", 5), row("c", 9, {}, { unreadCount: 0 }), row("d", 8, {}, { muted: true }), row("e", 7), row("f", 6)], {}, "e", new Map([["f", 6]]));
	assert.deepEqual(result.eligible, ["b", "a"]);
	assert.equal(result.candidates, 2);
});
test("distance uses the other participant and holds unverified and distant chats", () => {
	const result = evaluate([row("inside", 1, {distanceMetres: 10 * mile}), row("edge", 2, {distanceMetres: 15 * mile}), row("far", 3, {distanceMetres: 15 * mile + 1}), row("unknown", 4), row("null", 5, {distanceMetres: null})], {distanceMiles: 15});
	assert.deepEqual(result.eligible, ["edge", "inside"]);
	assert.deepEqual(result.held, {tooFar: 1, unknownDistance: 2, offline: 0});
});
test("offline skip uses actual last online, respects current online, never guesses unknown", () => {
	const result = evaluate([row("old", 1, {lastOnline: now - 168 * hour}), row("recent", 2, {lastOnline: now - 167 * hour}), row("online", 3, {lastOnline: now - 999 * hour, onlineUntil: now + hour}), row("rowOnline", 4, {lastOnline: now - 999 * hour}, {onlineUntil: now + hour}), row("unknown", 5, {lastOnline: null}), row("zero", 6, {lastOnline: 0}), row("future", 7, {lastOnline: now + 1})], {offlineHours: 168});
	assert.deepEqual(result.eligible, ["future", "zero", "unknown", "rowOnline", "online", "recent"]);
	assert.equal(result.held.offline, 1);
});
test("nearest sorting preserves newest tie-breaker and puts unknown last", () => {
	const result = evaluate([row("near", 1, {distanceMetres: mile}), row("nearNew", 9, {distanceMetres: mile}), row("far", 10, {distanceMetres: 4 * mile}), row("unknown", 11)], {order: "nearest"});
	assert.deepEqual(result.eligible, ["nearNew", "near", "far", "unknown"]);
});
test("combined settings do not double-count held rows, and changed settings act immediately", () => {
	const rows = [row("oldFar", 3, {distanceMetres: 40 * mile, lastOnline: now - 200 * hour}), row("far", 2, {distanceMetres: 40 * mile}), row("near", 1, {distanceMetres: mile})];
	const gated = evaluate(rows, {distanceMiles: 15, offlineHours: 168});
	assert.deepEqual(gated.eligible, ["near"]);
	assert.deepEqual(gated.held, {tooFar: 1, unknownDistance: 0, offline: 1});
	assert.deepEqual(evaluate(rows).eligible, ["oldFar", "far", "near"]);
});
test("settings validate choice lists and persist without breaking when storage is unavailable", () => {
	assert.deepEqual(normalizeQueueOptions({distanceMiles: -1, offlineHours: Infinity, order: "weird"}), DEFAULT_QUEUE_OPTIONS);
	const map = new Map();
	const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
	Object.defineProperty(globalThis, "localStorage", { configurable:true, value:{getItem: k => map.get(k) ?? null,setItem: (k,v) => map.set(k,v)} });
	try {
		const settings = {distanceMiles: 15, offlineHours: 168, order: "nearest"};
		saveQueueOptions(settings);
		assert.deepEqual(loadQueueOptions(), settings);
		map.set("peach_grindr_queue_options_v1", "{not JSON");
		assert.deepEqual(loadQueueOptions(), DEFAULT_QUEUE_OPTIONS);
	} finally {
		if (old) Object.defineProperty(globalThis, "localStorage", old);
		else delete globalThis.localStorage;
	}
});
test("a given list (Needs Reply or skipped guys) includes chats already opened, and only those", () => {
	const rows = [row("opened", 3, {}, {unreadCount: 0}), row("unread", 2), row("muted", 1, {}, {muted: true})];
	assert.deepEqual(evaluateQueue(rows, 1, DEFAULT_QUEUE_OPTIONS, null, new Map(), now, new Set(["opened", "muted"])).eligible, ["opened"]);
	assert.deepEqual(evaluateQueue(rows, 1, DEFAULT_QUEUE_OPTIONS, null, new Map(), now, null).eligible, ["unread"]);
});

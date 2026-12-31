import type { DomChat } from "./peach-sniffies-snapshot.svelte.ts";
import type { SniffiesProfileCacheEntry } from "./peach-unified-inbox.ts";

// Sniffies' chat list as inbox rows. Pure, so it can be tested without a phone.
export type SniffiesRow = {
	profileId: string;
	conversationId: string;
	at: number;
	unread: number;
	/** The last message is his own to answer, or one we sent. */
	mine: boolean | null;
	dom?: DomChat;
	profile?: SniffiesProfileCacheEntry;
	words: string;
	pinned: boolean;
	age: number | null;
	position: string | null;
	/** His Sniffies name, if he set one. Shown only when age and position are missing. */
	name: string | null;
	miles: number | null;
	/** His profile photos, main one first, then the last pic he sent if that is the newest message. */
	photos: string[];
	lastPic: string | null;
};

/** What a row shows about him: never his stats beyond these, and never his health or kinks. */
export type SniffiesBasics = Pick<SniffiesRow, "age" | "position" | "name" | "photos">;

const PROFILE_PHOTOS = "https://profile.sniffiesassets.com/";
const CHAT_PHOTOS = "https://chat.sniffiesassets.com/";
const MOST_WORDS = 160;

type Loose = Record<string, unknown>;
const isObject = (value: unknown): value is Loose =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const at = (value: unknown, ...path: string[]): unknown =>
	path.reduce<unknown>((next, key) => (isObject(next) ? next[key] : undefined), value);
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export const isSniffiesProfile = (id: unknown): id is string =>
	typeof id === "string" && /^[a-f0-9]{24}$/i.test(id);
const idOf = (value: unknown): string => {
	const id = typeof value === "string" ? value : at(value, "_id");
	return isSniffiesProfile(id) ? id.toLowerCase() : "";
};
const isFile = (value: string) => /^[A-Za-z0-9._-]{1,200}$/.test(value);

export function chatPhotoUrl(profileId: string, file: unknown): string | null {
	const name = text(file) || text(at(file, "file"));
	return isSniffiesProfile(profileId) && isFile(name)
		? `${CHAT_PHOTOS}${profileId}/${name}`
		: null;
}

/** His own photo file. Sniffies sends a bare name, his id and the name, or the whole address. */
function profileFile(profileId: string, path: string): string {
	const own = `${PROFILE_PHOTOS}${profileId.toLowerCase()}/`;
	const rest = path.toLowerCase().startsWith(own)
		? path.slice(own.length)
		: path.toLowerCase().startsWith(profileId.toLowerCase() + "/")
			? path.slice(profileId.length + 1)
			: path;
	return isFile(rest) ? rest : "";
}

export function profilePhotoUrls(profileId: string, images: unknown): string[] {
	if (!isSniffiesProfile(profileId)) return [];
	const id = profileId.toLowerCase();
	// Main photo first, but a safe one ahead of one Sniffies marked otherwise, the same pick as the alerts.
	const rank = (photo: unknown) =>
		(text(at(photo, "classification")) && text(at(photo, "classification")) !== "SFW" ? 2 : 0) +
		(at(photo, "isPrimary") === true ? 0 : 1);
	const photos = list(images)
		.map((photo, order) => ({ file: profileFile(id, text(at(photo, "path"))), rank: rank(photo), order }))
		.filter((photo) => photo.file)
		.sort((a, b) => a.rank - b.rank || a.order - b.order);
	return [...new Set(photos.map((photo) => `${PROFILE_PHOTOS}${id}/${photo.file}`))];
}

/** Age, position, name and photos from one person record, or nothing that isn't plainly there. */
export function sniffiesBasics(profileId: string, person: unknown): SniffiesBasics {
	const profile = isObject(at(person, "data", "profile")) ? at(person, "data", "profile") : at(person, "profile");
	const age = Number(at(profile, "extended", "stats", "age"));
	const name = [at(person, "displayName"), at(profile, "displayName"), at(profile, "name"), at(person, "name")]
		.map(text)
		.find(Boolean);
	return {
		age: Number.isInteger(age) && age >= 18 && age < 100 ? age : null,
		position: text(at(profile, "extended", "sexuality", "attitude")).toLowerCase() || null,
		name: name ? name.slice(0, 40) : null,
		photos: profilePhotoUrls(profileId, at(profile, "images")),
	};
}

/** What /api/user/full says about him, or null when it carries no profile of his. */
export function profileBasics(profileId: string, answer: unknown): SniffiesBasics | null {
	if (!isSniffiesProfile(profileId)) return null;
	const id = profileId.toLowerCase();
	const records = [at(answer, "data"), answer, at(answer, "user"), at(answer, "data", "user")].filter(isObject);
	const his = records.filter((record) => {
		// Any id it carries, at either level, has to be his.
		const ids = [record, at(record, "userId"), at(record, "data"), at(record, "data", "userId")].map(idOf).filter(Boolean);
		return ids.every((own) => own === id) && (isObject(at(record, "data", "profile")) || isObject(at(record, "profile")));
	});
	return his.length > 0 ? sniffiesBasics(id, his[0]) : null;
}

/** Fills only what the row is missing. */
export function withBasics(row: SniffiesRow, basics: SniffiesBasics | undefined): SniffiesRow {
	if (!basics) return row;
	return {
		...row,
		age: row.age ?? basics.age,
		position: row.position ?? basics.position,
		name: row.name ?? basics.name,
		photos: row.photos.length > 0 ? row.photos : basics.photos,
	};
}

/** A row Sniffies sent bare, worth one profile lookup. */
export const isBare = (row: SniffiesRow) =>
	row.age === null && row.position === null && row.name === null && row.photos.length === 0;

function peopleIn(answer: unknown): Map<string, unknown> {
	const people = new Map<string, unknown>();
	for (const base of [answer, at(answer, "data")])
		for (const found of [
			at(base, "partialVisitorData"),
			at(base, "partialUsers"),
			at(base, "conversationData", "partialUsers"),
		])
			// Sniffies' chat-data usually keys the people by id and leaves _id out of each one.
			for (const [key, person] of Array.isArray(found) ? found.map((one) => ["", one] as const) : Object.entries(isObject(found) ? found : {})) {
				const id = idOf(person) || idOf(key);
				if (id && isObject(person)) people.set(id, person);
			}
	return people;
}

function peopleOf(conversation: unknown): string[] {
	return [
		...new Set(
			[at(conversation, "author1"), at(conversation, "author2"), ...list(at(conversation, "participants"))]
				.map(idOf)
				.filter(Boolean),
		),
	];
}

/** Our own id is the one that shows up in more chats than anyone else's. */
function ourId(conversations: unknown[], known: Map<string, unknown>): string {
	const seen = new Map<string, number>();
	for (const conversation of conversations)
		for (const id of peopleOf(conversation)) seen.set(id, (seen.get(id) ?? 0) + 1);
	const [first, second] = [...seen].sort((a, b) => b[1] - a[1]);
	if (first && first[1] > (second?.[1] ?? 0)) return first[0];
	const strangers = [...seen.keys()].filter((id) => !known.has(id));
	return strangers.length === 1 ? strangers[0]! : "";
}

function describe(message: unknown): string {
	const words = text(at(message, "body"));
	if (words) return words.slice(0, MOST_WORDS);
	if (text(at(message, "embed", "type")).includes("SPOT")) return "Location";
	const pics = list(at(message, "files")).length;
	if (pics > 1) return `${pics} pics`;
	return pics === 1 || at(message, "file") ? "Pic" : "Message";
}

export function sniffiesRows(answer: unknown): SniffiesRow[] {
	const data = at(answer, "conversationData") ?? at(answer, "data", "conversationData");
	const conversations = [
		...list(at(data, "pinnedConversations")),
		...list(at(data, "conversations")),
	];
	const pinned = new Set(list(at(data, "pinnedConversations")).map((one) => text(at(one, "_id"))));
	const people = peopleIn(answer);
	const us = ourId(conversations, people);
	const rows = new Map<string, SniffiesRow>();
	for (const conversation of conversations) {
		const conversationId = text(at(conversation, "_id"));
		const last = at(conversation, "lastSentMessage");
		const when = Date.parse(text(at(last, "createdAt")));
		if (!conversationId || rows.has(conversationId) || !Number.isFinite(when)) continue;
		if (at(conversation, "systemFlagged") === true) continue;
		// Exactly one other person, or the row could open the wrong chat.
		const others = peopleOf(conversation).filter((id) => id !== us);
		if (!us || others.length !== 1) continue;
		const profileId = others[0]!;
		const him = people.get(profileId);
		const miles = at(him, "distance");
		const unread = Number(at(conversation, "unreadCount"));
		const author = idOf(at(last, "author"));
		const mine = author ? author === us : null;
		// Pics that vanish are left alone.
		const vanishes = Boolean(at(last, "embed", "expireAt") ?? at(last, "expireAt"));
		const pic = at(last, "file") ?? list(at(last, "files"))[0];
		rows.set(conversationId, {
			profileId,
			conversationId,
			at: when,
			unread: unread > 0 ? unread : 0,
			mine,
			words: describe(last),
			pinned: pinned.has(conversationId),
			...sniffiesBasics(profileId, him),
			miles: typeof miles === "number" && miles >= 0 && miles < 13_000 ? miles : null,
			lastPic: mine || vanishes ? null : chatPhotoUrl(profileId, pic),
		});
	}
	return [...rows.values()].sort((a, b) => b.at - a.at);
}

/** One page of the pics he sent. */
export function sharedPhotos(profileId: string, answer: unknown): { urls: string[]; next: string | null } {
	const items = list(at(answer, "items") ?? at(answer, "data", "items"));
	return {
		urls: items.map((item) => chatPhotoUrl(profileId, at(item, "file"))).filter((url) => url !== null),
		next: text(at(answer, "nextCursor") ?? at(answer, "data", "nextCursor")) || null,
	};
}

export type InboxItem<Entry> =
	| { app: "G"; key: string; entry: Entry; index: number }
	| { app: "S"; key: string; row: SniffiesRow };

/**
 * Both apps in one list. Grindr's own order stays as it is and Sniffies chats slot in by time. While Grindr has
 * older pages to load, Sniffies chats older than its last loaded one wait, so the list never reshuffles.
 */
export function mergeInbox<Entry>({
	entries,
	rows,
	complete,
	timeOf,
	pinnedOf,
	keyOf,
}: {
	entries: readonly Entry[];
	rows: readonly SniffiesRow[];
	complete: boolean;
	timeOf: (entry: Entry) => number;
	pinnedOf: (entry: Entry) => boolean;
	keyOf: (entry: Entry) => string;
}): InboxItem<Entry>[] {
	const merged: InboxItem<Entry>[] = [];
	const unpinned = entries.filter((entry) => !pinnedOf(entry));
	const oldest = unpinned.length > 0 ? Math.min(...unpinned.map(timeOf)) : Number.NEGATIVE_INFINITY;
	const ready = complete ? rows : rows.filter((row) => row.pinned || row.at >= oldest);
	const sniffies = (row: SniffiesRow): InboxItem<Entry> => ({ app: "S", key: `s:${row.conversationId}`, row });
	const waiting = ready.filter((row) => !row.pinned).sort((a, b) => b.at - a.at);
	merged.push(...ready.filter((row) => row.pinned).map(sniffies));
	entries.forEach((entry, index) => {
		if (!pinnedOf(entry))
			while (waiting.length > 0 && waiting[0]!.at > timeOf(entry)) merged.push(sniffies(waiting.shift()!));
		merged.push({ app: "G", key: `g:${keyOf(entry)}`, entry, index });
	});
	merged.push(...waiting.map(sniffies));
	return merged;
}

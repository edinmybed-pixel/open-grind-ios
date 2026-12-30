// Sniffies' chat list as inbox rows. Pure, so it can be tested without a phone.
export type SniffiesRow = {
	profileId: string;
	conversationId: string;
	at: number;
	unread: number;
	/** The last message is his own to answer, or one we sent. */
	mine: boolean;
	words: string;
	pinned: boolean;
	age: number | null;
	position: string | null;
	miles: number | null;
	/** His profile photos, main one first, then the last pic he sent if that is the newest message. */
	photos: string[];
	lastPic: string | null;
};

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
	return isSniffiesProfile(id) ? id : "";
};
const isFile = (value: string) => /^[A-Za-z0-9._-]{1,200}$/.test(value);

export function chatPhotoUrl(profileId: string, file: unknown): string | null {
	const name = text(file) || text(at(file, "file"));
	return isSniffiesProfile(profileId) && isFile(name)
		? `${CHAT_PHOTOS}${profileId}/${name}`
		: null;
}

export function profilePhotoUrls(profileId: string, images: unknown): string[] {
	if (!isSniffiesProfile(profileId)) return [];
	const photos = list(images).filter((photo) => isFile(text(at(photo, "path"))));
	const main = photos.findIndex((photo) => at(photo, "isPrimary") === true);
	if (main > 0) photos.unshift(...photos.splice(main, 1));
	return [...new Set(photos.map((photo) => `${PROFILE_PHOTOS}${profileId}/${text(at(photo, "path"))}`))];
}

function peopleIn(answer: unknown): Map<string, unknown> {
	const people = new Map<string, unknown>();
	for (const base of [answer, at(answer, "data")])
		for (const found of [
			at(base, "partialVisitorData"),
			at(base, "partialUsers"),
			at(base, "conversationData", "partialUsers"),
		])
			for (const person of Array.isArray(found) ? found : Object.values(isObject(found) ? found : {})) {
				const id = idOf(person);
				if (id) people.set(id, person);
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
		const profile = at(him, "data", "profile");
		const age = Number(at(profile, "extended", "stats", "age"));
		const miles = at(him, "distance");
		const unread = Number(at(conversation, "unreadCount"));
		const mine = idOf(at(last, "author")) === us;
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
			age: Number.isInteger(age) && age >= 18 && age < 100 ? age : null,
			position: text(at(profile, "extended", "sexuality", "attitude")).toLowerCase() || null,
			miles: typeof miles === "number" && miles >= 0 && miles < 13_000 ? miles : null,
			photos: profilePhotoUrls(profileId, at(profile, "images")),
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

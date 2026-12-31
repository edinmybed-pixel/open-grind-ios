export type UnifiedPlatform = "grindr" | "sniffies";
export type ThreadState = "unread_by_me" | "your_turn" | "sent_seen" | "sent_unread" | "sent_unknown" | "done";
export type SniffiesAccount = "Verified" | "Registered" | "Anonymous";

export interface SniffiesProfileCacheEntry {
	profileId: string;
	displayName?: string;
	profileLabel?: string;
	age?: string;
	position?: string;
	body?: string;
	endowment?: string;
	weight?: string;
	headline?: string;
	hosting?: string;
	distance?: string;
	lastSeen?: string;
	avatarUrl?: string | null;
	hasPhoto: boolean;
	matchedTags: string[];
	cachedAt: number;
}

type Thread = {
	lastSenderIsMe: boolean | null;
	unreadByMe: boolean;
	readByThem: boolean | null;
	dismissed?: boolean;
};

export interface UnifiedInboxRow extends Omit<Thread, "dismissed"> {
	key: string;
	platform: UnifiedPlatform;
	profileId: string;
	conversationId: string;
	title: string;
	subtitleTag?: string;
	avatarUrl: string | null;
	initials: string;
	isOnline: boolean;
	isRightNow: boolean;
	unreadCount: number;
	state: ThreadState | null;
	previewText: string;
	isMediaPreview: boolean;
	timestampMs: number;
	relativeTime?: string;
	distance?: string;
}

export interface UnifiedRightNowPost {
	key: string;
	platform: UnifiedPlatform;
	profileId: string;
	title: string;
	headline: string;
	photoUrl: string | null;
	avatarUrl: string | null;
	initials: string;
	isOnline: boolean;
	isHosting: boolean;
	age: number | null;
	position?: string;
	distanceText: string;
	relativeTime: string;
	timestampMs: number;
}

export function deriveThreadState({ platform, lastSenderIsMe, unreadByMe, readByThem, dismissed }: Thread & { platform: UnifiedPlatform }): ThreadState | null {
	if (dismissed) return "done";
	if (unreadByMe && lastSenderIsMe !== true) return "unread_by_me";
	if (lastSenderIsMe === null) return null;
	if (!lastSenderIsMe) return "your_turn";
	if (platform === "sniffies" || readByThem === null) return "sent_unknown";
	return readByThem ? "sent_seen" : "sent_unread";
}

export function makeInitials(label: string, fallback: string): string {
	const words = label.match(/[\p{L}\p{N}]+/gu) ?? [];
	const first = words[0];
	if (first && /^\d{2}$/.test(first)) return first;
	return words.slice(0, 2).map((word) => Array.from(word)[0]?.toUpperCase()).join("") || fallback;
}

type RowInput = Omit<UnifiedInboxRow, "key" | "platform" | "title" | "subtitleTag" | "initials" | "state" | "unreadByMe" | "readByThem">;

export function fromGrindrConversation({ displayName, lastReadTimestamp, dismissed, ...row }: RowInput & {
	displayName: string;
	lastReadTimestamp?: number | null | undefined;
	dismissed?: boolean;
}): UnifiedInboxRow {
	const platform = "grindr";
	const title = displayName.trim() || "Someone";
	const unreadByMe = row.lastSenderIsMe !== true && row.unreadCount > 0;
	const readByThem = row.lastSenderIsMe && typeof lastReadTimestamp === "number" && Number.isFinite(lastReadTimestamp)
		? lastReadTimestamp >= row.timestampMs
		: null;
	return {
		...row, platform, key: `grindr:${row.profileId}`, title, initials: makeInitials(title, "G"),
		...(!row.avatarUrl ? { subtitleTag: "No pic" } : !displayName.trim() ? { subtitleTag: "Anon" } : {}),
		unreadByMe, readByThem,
		state: deriveThreadState({ platform, lastSenderIsMe: row.lastSenderIsMe, unreadByMe, readByThem, ...(dismissed ? { dismissed } : {}) }),
	};
}

export function fromSniffiesChatRow({ age, position, name, accountType, dismissed, ...row }: RowInput & {
	age: number | null;
	position: string | null;
	name: string | null;
	accountType?: SniffiesAccount;
	dismissed?: boolean;
}): UnifiedInboxRow {
	const platform = "sniffies";
	const stats = [age, position].filter(Boolean).join(" · ");
	const displayName = name?.trim();
	const title = stats || (displayName && !/^(?:(?:Registered|Verified|Anonymous) Cruiser|Sniffies chat)$/i.test(displayName)
		? displayName : accountType ? `${accountType} Cruiser` : "Cruiser");
	const subtitleTag = row.isRightNow ? "Hosting" : !row.avatarUrl ? "No pic" : accountType === "Anonymous" ? "Anon" : accountType === "Verified" ? "Verified" : undefined;
	const unreadByMe = row.lastSenderIsMe !== true && row.unreadCount > 0;
	return {
		...row, platform, key: `sniffies:${row.profileId}`, title, initials: makeInitials(title, "S"),
		...(subtitleTag ? { subtitleTag } : {}), unreadByMe, readByThem: null,
		state: deriveThreadState({ platform, lastSenderIsMe: row.lastSenderIsMe, unreadByMe, readByThem: null, ...(dismissed ? { dismissed } : {}) }),
	};
}

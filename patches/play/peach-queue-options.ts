// Queue options are applied to existing inbox metadata. No profile peeks,
// additional network reads, or message sends are needed.
export const DISTANCE_STOPS = [0, 1, 2, 3, 5, 8, 10, 15, 20, 25, 30, 40, 50] as const;
export const OFFLINE_STOPS = [0, 1, 6, 24, 72, 168, 336, 720] as const;
export const OFFLINE_LABELS = ["Off", "1 hour", "6 hours", "1 day", "3 days", "1 week", "2 weeks", "1 month"] as const;
const METRES_PER_MILE = 1609.344;
const HOUR_MS = 3_600_000;
const STORAGE_KEY = "peach_grindr_queue_options_v1";

export type QueueOptions = {
	distanceMiles: number;
	offlineHours: number;
	order: "newest" | "nearest";
};
export type QueueParticipant = {
	profileId: number;
	distanceMetres?: number | null;
	lastOnline?: number | null;
	onlineUntil?: number | null;
};
export type QueueConversation = {
	conversationId: string;
	unreadCount: number;
	muted: boolean;
	lastActivityTimestamp: number;
	onlineUntil?: number | null;
	participants: readonly QueueParticipant[];
};
export const DEFAULT_QUEUE_OPTIONS: QueueOptions = { distanceMiles: 0, offlineHours: 0, order: "newest" };

export function normalizeQueueOptions(value: unknown): QueueOptions {
	const raw = value && typeof value === "object" ? value as Partial<QueueOptions> : {};
	return {
		distanceMiles: DISTANCE_STOPS.some((n) => n === raw.distanceMiles) ? raw.distanceMiles! : 0,
		offlineHours: OFFLINE_STOPS.some((n) => n === raw.offlineHours) ? raw.offlineHours! : 0,
		order: raw.order === "nearest" ? "nearest" : "newest",
	};
}
export function loadQueueOptions(): QueueOptions {
	try { return normalizeQueueOptions(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null")); }
	catch { return { ...DEFAULT_QUEUE_OPTIONS }; }
}
export function saveQueueOptions(options: QueueOptions): void {
	try { localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeQueueOptions(options))); }
	catch { /* Private browsing or storage disabled: settings still work for this session. */ }
}

function counterpart(row: QueueConversation, ourProfileId: number): QueueParticipant | undefined {
	const others = row.participants.filter((p) => p.profileId !== ourProfileId);
	return others.length === 1 ? others[0] : undefined;
}
function knownDistance(person: QueueParticipant | undefined): number | null {
	const value = person?.distanceMetres;
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}
function offlineTooLong(row: QueueConversation, person: QueueParticipant | undefined, hours: number, now: number): boolean {
	if (!hours || !person) return false;
	// A current online indicator always wins over an older last-online time.
	if (Math.max(person.onlineUntil ?? 0, row.onlineUntil ?? 0) > now) return false;
	const last = person.lastOnline;
	return typeof last === "number" && Number.isFinite(last) && last > 0 && last <= now && now - last >= hours * HOUR_MS;
}

export function evaluateQueue(
	rows: readonly QueueConversation[],
	ourProfileId: number,
	options: QueueOptions,
	current: string | null,
	seen: ReadonlyMap<string, number>,
	now: number,
	/** Only these chats, read or not (Needs Reply, or the guys Ed skipped). Otherwise: unread chats. */
	only: ReadonlySet<string> | null = null,
) {
	const eligible: { id: string; activity: number; distance: number | null }[] = [];
	const held = { tooFar: 0, unknownDistance: 0, offline: 0 };
	let candidates = 0;
	for (const row of rows) {
		if ((only ? !only.has(row.conversationId) : row.unreadCount <= 0) || row.muted || row.conversationId === current ||
			row.lastActivityTimestamp <= (seen.get(row.conversationId) ?? -1)) continue;
		candidates++;
		const person = counterpart(row, ourProfileId);
		const distance = knownDistance(person);
		if (options.offlineHours && offlineTooLong(row, person, options.offlineHours, now)) {
			held.offline++;
			continue;
		}
		if (options.distanceMiles > 0) {
			// Same strict distance admission as Sniffies. Missing distance is held,
			// never guessed or looked up by navigating to a profile.
			if (distance === null) { held.unknownDistance++; continue; }
			if (distance > options.distanceMiles * METRES_PER_MILE) { held.tooFar++; continue; }
		}
		eligible.push({ id: row.conversationId, activity: row.lastActivityTimestamp, distance });
	}
	eligible.sort((a, b) => {
		if (options.order === "nearest") {
			const ad = a.distance ?? Infinity, bd = b.distance ?? Infinity;
			if (ad !== bd) return ad < bd ? -1 : 1;
		}
		return b.activity - a.activity;
	});
	return { eligible: eligible.map((row) => row.id), held, candidates };
}

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { currentPlatform } from "#lib/platform/os.ts";
import { isSniffiesProfile } from "#lib/peach-sniffies-rows.ts";
import { makeInitials, type SniffiesAccount, type SniffiesProfileCacheEntry, type UnifiedRightNowPost } from "#lib/peach-unified-inbox.ts";

export type DomChat = {
	profileId: string;
	avatarUrl: string | null;
	accountType: SniffiesAccount;
	isOnline: boolean;
	lastSenderIsMe: boolean | null;
	unreadByMe: boolean;
	unreadCount: number;
	previewText: string;
	isMediaPreview: boolean;
	relativeTime: string;
	timestampMs: number;
};

type DomPost = Omit<UnifiedRightNowPost, "key" | "platform" | "title" | "initials" | "age" | "position"> & { stats: string };
type Snapshot = { chats?: DomChat[]; posts?: DomPost[]; profiles?: SniffiesProfileCacheEntry[] };
export const PROFILE_TTL_MS = 3 * 60 * 60 * 1000;

function normalizePost(post: DomPost): UnifiedRightNowPost {
	const age = Number(post.stats.match(/\b(?:1[89]|[2-9]\d)\b/)?.[0]) || null;
	const position = post.stats.match(/\b(vers(?:atile)?(?:\s+(?:top|bottom))?|(?:top|bottom)(?:\s+vers(?:atile)?)?|side)\b/i)?.[0];
	const title = post.stats || "Cruiser";
	return { ...post, key: `sniffies:${post.profileId}`, platform: "sniffies", title, initials: makeInitials(title, "S"), age, ...(position ? { position } : {}) };
}

class SniffiesSnapshot {
	chats = $state.raw<DomChat[]>([]);
	posts = $state.raw<UnifiedRightNowPost[] | null>(null);
	profiles = $state.raw<ReadonlyMap<string, SniffiesProfileCacheEntry>>(new Map());
	#sequence = 0;

	async load(): Promise<void> {
		if (!isTauri() || currentPlatform() !== "ios") return;
		const current = ++this.#sequence;
		try {
			const snapshot = await invoke<string | null>("peach_sniffies_snapshot");
			if (current !== this.#sequence || !snapshot) return;
			const { chats, posts, profiles } = JSON.parse(snapshot) as Snapshot;
			if (Array.isArray(chats)) this.chats = chats.filter((row) => isSniffiesProfile(row.profileId));
			if (Array.isArray(posts)) {
				this.posts = [...new Map(posts.filter((post) => isSniffiesProfile(post.profileId))
					.map((post) => [post.profileId, normalizePost(post)])).values()];
			}
			if (Array.isArray(profiles)) this.profiles = new Map(profiles.filter((profile) =>
				isSniffiesProfile(profile.profileId) && Date.now() - profile.cachedAt < PROFILE_TTL_MS).map((profile) => [profile.profileId, profile]));
		} catch (error) {
			console.error(error);
		}
	}

	follow(): () => void {
		if (!isTauri() || currentPlatform() !== "ios") return () => {};
		const listener = listen("peach-sniffies-snapshot", () => void this.load());
		void listener.then(() => this.load()).catch(console.error);
		return () => void listener.then((stop) => stop()).catch(console.error);
	}
}

export const sniffiesSnapshot = new SniffiesSnapshot();

export type RightNowSource = "all" | "grindr" | "sniffies";

const positions = new Map([
	["top", 1], ["bottom", 2], ["vers", 3], ["versatile", 3],
	["vers bottom", 4], ["bottom vers", 4], ["vers top", 5], ["top vers", 5], ["side", 6],
]);

export function filterSniffiesPosts(
	posts: UnifiedRightNowPost[],
	filters: { ageEnabled: boolean; age: readonly number[]; positionEnabled: boolean; positions: readonly number[]; hostingEnabled: boolean; hosting: boolean },
): UnifiedRightNowPost[] {
	return posts.filter((post) => {
		const position = positions.get(post.position?.toLowerCase().replace("versatile ", "vers ") ?? "") ?? -1;
		return (!filters.ageEnabled || (post.age !== null && post.age >= (filters.age[0] ?? 18) && post.age <= (filters.age[1] ?? Infinity))) &&
			(!filters.positionEnabled || !filters.positions.length || filters.positions.includes(position)) &&
			(!filters.hostingEnabled || post.isHosting === filters.hosting);
	});
}

function distanceMetres(value: string): number {
	const match = value.match(/([\d.,]+)\s*(km|mi|ft|m)\b/i);
	if (!match?.[1] || !match[2]) return Infinity;
	const factor = { km: 1000, mi: 1609.344, ft: 0.3048, m: 1 }[match[2].toLowerCase()] ?? 1;
	return Number(match[1].replace(",", ".")) * factor;
}

export function mergeRightNow<G extends { data: { id: number; posted: number; distance?: number | undefined } }>(
	grindr: readonly G[], sniffies: readonly UnifiedRightNowPost[], sort: "NEWEST" | "DISTANCE",
) {
	const rank = (timestamp: number, distance: number) => sort === "DISTANCE" ? distance : -timestamp;
	const queue = sniffies.map((post) => ({
		key: post.key, platform: "sniffies" as const, post, rank: rank(post.timestampMs, distanceMetres(post.distanceText)),
	})).sort((a, b) => a.rank - b.rank);
	const merged: Array<(typeof queue)[number] | { key: string; platform: "grindr"; item: G }> = [];
	let next = 0;
	for (const item of grindr) {
		const order = rank(item.data.posted, item.data.distance ?? Infinity);
		while (queue[next] && queue[next]!.rank < order) merged.push(queue[next++]!);
		merged.push({ key: `grindr:${item.data.id}`, platform: "grindr", item });
	}
	return merged.concat(queue.slice(next));
}

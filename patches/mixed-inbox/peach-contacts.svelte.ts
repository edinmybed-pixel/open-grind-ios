import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { SvelteMap } from "svelte/reactivity";

import { getConversationMessages } from "#lib/api/messaging/messages.ts";
import { getProfile } from "#lib/api/users/profiles.ts";
import type { ConversationsState } from "#lib/chat/conversations-state.svelte.ts";
import type { ReplyResult } from "#lib/peach-needs-reply.ts";
import { DECOY_COLORS, decoyHash, pickDecoy } from "#lib/peach-decoy-names.ts";
import {
	isBare,
	profileBasics,
	sharedPhotos,
	sniffiesRows,
	withBasics,
	type SniffiesBasics,
	type SniffiesRow,
} from "#lib/peach-sniffies-rows.ts";
import { PROFILE_TTL_MS, sniffiesSnapshot } from "#lib/peach-sniffies-snapshot.svelte.ts";
import { currentPlatform } from "#lib/platform/os.ts";
import { profileMediaUrl, proxyMediaUrl } from "#lib/util/media.ts";

const ON_KEY = "peach_decoy_contacts_v1";
const NAMES_KEY = "peach_decoy_names_v1";
const FRESH_MS = 60_000;
const AGAIN_MS = 3_000;
const MOST_PAGES = 5;
const KNOWN_KEY = "peach_sniffies_known_v1";
/** Profile lookups per inbox load, one at a time, so Sniffies isn't asked for everyone at once. */
const MOST_LOOKUPS = 12;

export type Photo = { thumb: string; full: string };
export type Contact = {
	key: string;
	app: "G" | "S";
	/** The real profile. Everything that opens or sends goes by this, never by the decoy name. */
	profileId: string;
	conversationId: string | null;
	photo: string | null;
	info: string;
	last: string | null;
	photos?: Photo[];
	lastPic?: string | null;
	inbox?: ConversationsState;
};

export const grindrKey = (profileId: number | string) => `g:${profileId}`;
export const sniffiesKey = (profileId: string) => `s:${profileId}`;
const same = (url: string): Photo => ({ thumb: url, full: url });

function stored<T>(key: string, fallback: T): T {
	try {
		return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? fallback;
	} catch {
		return fallback;
	}
}
function store(key: string, value: unknown): void {
	try {
		localStorage.setItem(key, JSON.stringify(value));
	} catch (error) {
		console.error(error);
	}
}

class Decoys {
	#on = $state(stored<boolean>(ON_KEY, false) === true);
	#names = new SvelteMap<string, string>(Object.entries(stored<Record<string, string>>(NAMES_KEY, {})));

	get on(): boolean {
		return this.#on;
	}
	set on(value: boolean) {
		this.#on = value;
		store(ON_KEY, value);
		if (!value) contacts.close();
		this.tellAlerts();
	}
	/** Sniffies alerts are posted natively, so they need to know too. */
	tellAlerts(): void {
		if (currentPlatform() !== "ios") return;
		void invoke("peach_plain_alerts", { on: this.#on }).catch(console.error);
	}
	/** Gives a guy his name the first time he shows up. Call from an effect, not while drawing. */
	meet(keys: Iterable<string>): void {
		let met = false;
		const taken = new Set(this.#names.values());
		for (const key of keys) {
			if (this.#names.has(key)) continue;
			const name = pickDecoy(key, taken);
			taken.add(name);
			this.#names.set(key, name);
			met = true;
		}
		if (met) store(NAMES_KEY, Object.fromEntries(this.#names));
	}
	name(key: string): string {
		return this.#names.get(key) ?? "Contact";
	}
	rename(key: string, name: string): void {
		const next = name.trim().slice(0, 40);
		if (!next) return;
		this.#names.set(key, next);
		store(NAMES_KEY, Object.fromEntries(this.#names));
	}
	color(key: string): string {
		return DECOY_COLORS[decoyHash(key) % DECOY_COLORS.length]!;
	}
}

class Contacts {
	peek = $state.raw<Contact | null>(null);
	gallery = $state.raw<Contact | null>(null);
	card = $state.raw<Contact | null>(null);
	/** Pics found for guys with no profile photo. Null once we looked and there were none. */
	found = new SvelteMap<string, string | null>();

	close(): void {
		this.peek = this.gallery = this.card = null;
	}
	picture(who: Contact): string | null {
		return who.photo ?? who.lastPic ?? this.found.get(who.key) ?? null;
	}
	async look(who: Contact): Promise<void> {
		if (this.picture(who) || this.found.has(who.key)) return;
		const { sent } = await sentPhotos(who, null);
		this.found.set(who.key, sent[0]?.thumb ?? null);
	}
}

export async function profilePhotos(who: Contact): Promise<Photo[]> {
	if (who.app === "S") return who.photos ?? [];
	const { medias } = await getProfile(Number(who.profileId));
	return medias.map(({ mediaHash }) => ({
		thumb: profileMediaUrl({ mediaHash, size: "thumb" }),
		full: profileMediaUrl({ mediaHash, size: "full" }),
	}));
}

/** The pics he sent, newest first. Expiring ones stay out: opening one spends a view. */
export async function sentPhotos(who: Contact, from: string | null): Promise<{ sent: Photo[]; next: string | null }> {
	const sent: Photo[] = [];
	let next = from;
	for (let page = 0; page < MOST_PAGES; page++) {
		if (who.app === "S") {
			const answer = await invoke<string>("peach_sniffies_shared", { profile: who.profileId, cursor: next });
			const shared = sharedPhotos(who.profileId, JSON.parse(answer));
			sent.push(...shared.urls.map(same));
			next = shared.next === next ? null : shared.next;
		} else {
			if (!who.conversationId) return { sent, next: null };
			const { messages } = await getConversationMessages({
				conversationId: who.conversationId,
				...(next ? { pageKey: next } : {}),
			});
			for (const message of messages)
				if (message.type === "Image" && !message.unsent && String(message.senderId) === who.profileId)
					sent.push(same(proxyMediaUrl(message.body.url)));
			const oldest = messages.at(-1)?.messageId ?? null;
			next = oldest === next ? null : oldest;
		}
		if (next === null || sent.length > 0) break;
	}
	return { sent, next };
}

type Known = SniffiesBasics & { at: number };

/** Age, position, name and photo addresses for guys Sniffies' chat list sent bare. Nothing else is kept. */
function knownProfiles(): Map<string, Known> {
	const now = Date.now();
	return new Map(
		Object.entries(stored<Record<string, Known>>(KNOWN_KEY, {})).filter(
			([, known]) => typeof known?.at === "number" && now - known.at < PROFILE_TTL_MS && Array.isArray(known.photos),
		),
	);
}

class SniffiesInbox {
	#rows = $state.raw<SniffiesRow[]>([]);
	#opened = new SvelteMap<string, number>();

	get rows(): SniffiesRow[] {
		if (this.status === "login") return [];
		const dom = new Map(sniffiesSnapshot.chats.map((row) => [row.profileId, row]));
		const rows = this.#rows.map((row) => ({
			...row, ...(dom.has(row.profileId) ? { dom: dom.get(row.profileId)! } : {}),
		}));
		const known = new Set(rows.map((row) => row.profileId));
		for (const [profileId, chat] of dom) {
			if (known.has(profileId)) continue;
			rows.push({
				profileId, conversationId: profileId, at: chat.timestampMs, pinned: false, lastPic: null,
				miles: null, photos: [], age: null, position: null, name: null, words: chat.previewText,
				mine: chat.lastSenderIsMe, unread: chat.unreadByMe ? Math.max(1, chat.unreadCount) : 0, dom: chat,
			});
		}
		return rows.map((row) => {
			const profile = sniffiesSnapshot.profiles.get(row.profileId);
			const fresh = profile && Date.now() - profile.cachedAt < PROFILE_TTL_MS ? profile : undefined;
			const fromApi = this.#known.get(row.profileId);
			const basic = withBasics(row, fromApi && Date.now() - fromApi.at < PROFILE_TTL_MS ? fromApi : undefined);
			const avatar = row.dom?.avatarUrl ?? fresh?.avatarUrl;
			const unread = this.#opened.get(row.profileId) === row.at ? 0 : row.unread;
			return {
				...basic, unread,
				age: Number(fresh?.age) || basic.age,
				position: fresh?.position ?? basic.position,
				name: fresh?.displayName ?? basic.name,
				mine: row.mine ?? row.dom?.lastSenderIsMe ?? null,
				photos: avatar ? [...new Set([avatar, ...basic.photos])] : basic.photos,
				...(fresh ? { profile: fresh } : {}),
			};
		});
	}
	#known = new SvelteMap(knownProfiles());
	/** Asked this session and Sniffies didn't answer, so not again until the app restarts. */
	#tried = new Set<string>();
	#looking = false;
	/** "login": the Sniffies tab isn't signed in. "failed": it didn't answer, so the last rows stay up. */
	status = $state<"idle" | "ok" | "login" | "failed">("idle");
	#loading: Promise<void> | null = null;
	#loadedAt = 0;

	async load({ now = false }: { now?: boolean } = {}): Promise<void> {
		if (currentPlatform() !== "ios") return;
		if (this.#loading) return this.#loading;
		if (Date.now() - this.#loadedAt < (now ? AGAIN_MS : FRESH_MS)) return;
		this.#loading = this.#read().finally(() => {
			this.#loadedAt = Date.now();
			this.#loading = null;
		});
		return this.#loading;
	}
	async #read(): Promise<void> {
		try {
			this.#rows = sniffiesRows(JSON.parse(await invoke<string>("peach_sniffies_inbox")));
			this.status = "ok";
			void this.#lookUp();
		} catch (error) {
			this.status = String(error) === "login" ? "login" : "failed";
			if (this.status === "login") this.#rows = [];
			else console.error(error);
		}
	}
	/** Rows still bare get his profile, a few per load, kept for three hours. */
	async #lookUp(): Promise<void> {
		if (this.#looking) return;
		this.#looking = true;
		try {
			const wanted = this.rows
				.filter((row) => isBare(row) && !this.#known.has(row.profileId) && !this.#tried.has(row.profileId))
				.slice(0, MOST_LOOKUPS)
				.map((row) => row.profileId);
			for (const profile of wanted) {
				this.#tried.add(profile);
				let basics: SniffiesBasics | null;
				try {
					basics = profileBasics(profile, JSON.parse(await invoke<string>("peach_sniffies_profile", { profile })));
				} catch (error) {
					if (String(error) === "login") {
						this.#tried.delete(profile);
						break;
					}
					console.error(error);
					continue;
				}
				// Even an empty answer is kept, so a guy with nothing on his profile isn't asked for again.
				this.#known.set(profile, { age: null, position: null, name: null, photos: [], ...basics, at: Date.now() });
				store(KNOWN_KEY, Object.fromEntries(this.#known));
			}
		} finally {
			this.#looking = false;
		}
	}
	/** He opened it, so the dot goes now instead of on the next load. */
	opened(conversationId: string): void {
		const row = this.rows.find((one) => one.conversationId === conversationId);
		if (row) this.#opened.set(row.profileId, row.at);
	}
	/** Loads when he looks at the inbox, comes back to the app or Sniffies has something new. No timer. */
	follow(): () => void {
		if (currentPlatform() !== "ios") return () => {};
		const back = () => {
			if (!document.hidden) void this.load();
		};
		const listeners = [
			listen("peach-sniffies-new", () => void this.load({ now: true })),
			listen("peach-split-grindr", () => void this.load({ now: true })),
		];
		document.addEventListener("visibilitychange", back);
		void this.load();
		return () => {
			document.removeEventListener("visibilitychange", back);
			for (const listener of listeners) void listener.then((stop) => stop()).catch(console.error);
		};
	}
}

/** Who wrote last in each Grindr chat, from the Needs Reply check, so every row can show it. */
class ReplyChecks {
	results = $state.raw<ReadonlyMap<string, ReplyResult>>(new Map());
}

export const replyChecks = new ReplyChecks();
export const contacts = new Contacts();
export const decoys = new Decoys();
export const sniffiesInbox = new SniffiesInbox();

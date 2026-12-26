// Ed, Dec 26: "I'm okay with sending nudes as soon as the question is asked. Just send all albums."
// He asks for nudes, every shareable album he doesn't have yet goes to him. Runs when his message lands
// while the app is open, and when Ed opens a chat with an ask still waiting. Once per ask.
import { toast } from "svelte-sonner";

import { getAlbumShares, getMyAlbums, shareAlbum } from "#lib/api/messaging/albums.ts";
import { getConversationMessages } from "#lib/api/messaging/messages.ts";
import { albumShares } from "#lib/chat/album-shares.svelte.ts";
import { askIndex, minorTalk } from "#lib/peach-nude-ask.ts";
import type { ApiResponseMessage } from "#lib/model/messaging/messages.ts";

const SETTING = "peach-nudes-when-asked";
const HANDLED = "peach-nudes-handled-v1";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const ALBUMS: readonly string[] = ["Album", "ExpiringAlbum", "ExpiringAlbumV2"];

function read(key: string): string | null {
	try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string): boolean {
	try { localStorage.setItem(key, value); return true; } catch { return false; }
}

export function wordsOf(message: Pick<ApiResponseMessage, "body">): string {
	const body = message.body as Record<string, unknown> | null | undefined;
	const words = body?.text ?? body?.photoContentReply ?? body?.albumContentReply;
	return typeof words === "string" ? words : "";
}

class PeachAutoNudes {
	#on = $state(read(SETTING) !== "off");
	#handled = new Set<string>((read(HANDLED) ?? "").split(",").filter(Boolean));
	/** Albums sent from here, per chat: Play keeps the reply it wrote instead of moving on. */
	#sent = new Map<string, Set<number>>();

	get on(): boolean { return this.#on; }
	set on(value: boolean) {
		this.#on = value;
		write(SETTING, value ? "on" : "off");
	}

	/** One of the albums this just sent, so not a reply from Ed himself. */
	isOurs(message: ApiResponseMessage): boolean {
		if (!ALBUMS.includes(message.type)) return false;
		const albumId = (message.body as { albumId?: number } | null)?.albumId;
		return albumId !== undefined && (this.#sent.get(message.conversationId)?.has(albumId) ?? false);
	}

	/** A cheap look first: only a message that asks makes it read the chat. */
	arrived(message: ApiResponseMessage, ourProfileId: number): void {
		if (this.#on && askIndex([wordsOf(message)]) === 0) void this.check(message.conversationId, ourProfileId);
	}

	/** An open chat, newest first. */
	opened(conversationId: string, ourProfileId: number, newestFirst: readonly ApiResponseMessage[]): void {
		if (this.#on && this.#ask(newestFirst, ourProfileId)) void this.check(conversationId, ourProfileId);
	}

	/** The message that asks, if Ed still owes him an answer to it. */
	#ask(newestFirst: readonly ApiResponseMessage[], ourProfileId: number): ApiResponseMessage | null {
		const burst: ApiResponseMessage[] = [];
		for (const message of newestFirst) {
			if (message.unsent) continue;
			if (message.senderId === ourProfileId) break;
			burst.unshift(message);
		}
		const ask = burst[askIndex(burst.map(wordsOf))];
		if (!ask || this.#handled.has(ask.messageId) || Date.now() - ask.timestamp > MAX_AGE_MS) return null;
		const thread = newestFirst.slice(0, 40).reverse().map((m) => ({ mine: m.senderId === ourProfileId, text: wordsOf(m) }));
		return minorTalk(thread) ? null : ask;
	}

	async check(conversationId: string, ourProfileId: number): Promise<void> {
		try {
			// The server's copy of the chat decides, not what happened to be on screen.
			const { messages, profile } = await getConversationMessages({ conversationId });
			const newestFirst = [...messages].sort((a, b) => b.timestamp - a.timestamp);
			const ask = this.#ask(newestFirst, ourProfileId);
			if (!this.#on || !ask || ask.senderId !== profile.profileId) return;
			// Claimed before anything goes out, so the same ask can't send twice.
			this.#handled.add(ask.messageId);
			if (!write(HANDLED, [...this.#handled].slice(-500).join(","))) return;
			await this.#sendAll(conversationId, profile.profileId, profile.name ?? "him", messages, ourProfileId);
		} catch (error) {
			console.error("Peach could not send the albums he asked for", error);
			toast.error("He asked for nudes, but Peach couldn't send your albums.");
		}
	}

	async #sendAll(conversationId: string, profileId: number, name: string, messages: readonly ApiResponseMessage[], ourProfileId: number): Promise<void> {
		const has = new Set(messages.filter((m) => m.senderId === ourProfileId && ALBUMS.includes(m.type)).map((m) => (m.body as { albumId?: number } | null)?.albumId));
		const albums = (await getMyAlbums()).albums.filter((album) => album.isShareable && album.content.length > 0);
		let sent = 0, failed = 0, inARow = 0;
		for (const { albumId } of albums) {
			if (!this.#on) break;
			if (has.has(albumId)) continue;
			try {
				if ((await getAlbumShares(albumId)).profileIds.includes(profileId)) continue;
				const ours = this.#sent.get(conversationId) ?? new Set<number>();
				this.#sent.set(conversationId, ours.add(albumId));
				await shareAlbum({ albumId, profileIds: [profileId] });
				albumShares.set({ albumId, profileId, shared: true });
				sent++;
				inARow = 0;
			} catch (error) {
				// Never retried: a share that timed out may have gone through.
				console.error(error);
				failed++;
				if (++inARow === 2) break;
			}
		}
		if (sent) toast(`${name} asked. Sent ${sent} album${sent === 1 ? "" : "s"}.`);
		if (failed) toast.error(`${failed} album${failed === 1 ? "" : "s"} didn't send to ${name}.`);
	}
}

export const peachAutoNudes = new PeachAutoNudes();

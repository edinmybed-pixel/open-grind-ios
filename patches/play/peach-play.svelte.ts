// Peach Play for the Grindr inbox: goes through guys with unread messages one at a
// time with a reply already written. Nothing here sends: Ed presses send himself.
import { toast } from "svelte-sonner";
import { wrongTimeGreeting } from "#lib/peach-draft-context.ts";

import { goto } from "$app/navigation";
import { getConversationMessages } from "#lib/api/messaging/messages.ts";
import { loadPeachSettings } from "#lib/peach-settings.ts";
import { peachAutoNudes } from "#lib/peach-auto-nudes.svelte.ts";
import { evaluateQueue, loadQueueOptions, normalizeQueueOptions, saveQueueOptions, type QueueOptions } from "#lib/peach-queue-options.ts";
import type { ConversationsState } from "#lib/chat/conversations-state.svelte.ts";
import type { ConversationState } from "../routes/(protected)/chat/[conversationId]/conversation-state.svelte";
import { requestReply } from "../routes/(protected)/chat/[conversationId]/message-composer/peach-reply";

type Mode = "stopped" | "playing" | "paused";
type Thread = Pick<ConversationState, "conversationId" | "ourProfileId" | "messages" | "profile" | "loading">;
type Ready = { messageId: string; reply: string | null };

const REPLY_TIMEOUT_MS = 30_000;
const NOBODY: ReadonlyMap<string, number> = new Map();

/** Newest message that isn't an album Peach just sent him: his ask still wants words. */
export function newestTurn(newestFirst: Thread["messages"]): Thread["messages"][number] | undefined {
	return newestFirst.find((message) => !peachAutoNudes.isOurs(message));
}

class PeachPlay {
	mode = $state<Mode>("stopped");
	current = $state<string | null>(null);
	queueOptions = $state<QueueOptions>(loadQueueOptions());
	/** Set by the inbox while Needs Reply is on: everyone who spoke last, opened or not. Play goes through these. */
	owed = $state.raw<ReadonlySet<string> | null>(null);
	/** Guys Ed skipped, with how new their chat was then: answering one takes him off. */
	#skipped = $state.raw<ReadonlyMap<string, number>>(new Map());
	/** Going back over the skipped ones: only these. */
	#again = $state.raw<ReadonlySet<string> | null>(null);
	#ready = new Map<string, Ready>();
	/** Chats already opened this run, with how new they were: not offered again until he writes. */
	#seen = new Map<string, number>();
	#writing = new Map<string, Promise<Ready | null>>();
	/** What Peach last put in each chat's box, so it can tell its own words from Ed's. */
	#placed = new Map<string, string>();

	/** Queue admission is synchronous: the inbox already includes distance and presence. */
	queue(conversations: ConversationsState) {
		return evaluateQueue(conversations.entries.map(({ data }) => data), conversations.ourProfileId, this.queueOptions, this.current, this.mode === "stopped" ? NOBODY : this.#seen, Date.now(), this.#again ?? this.owed);
	}

	/** The bar floats over this chat, so its messages need room under them. */
	covers(conversationId: string): boolean {
		return this.mode !== "stopped" && this.current === conversationId;
	}

	placed(conversationId: string, text: string): void {
		this.#placed.set(conversationId, text);
	}

	/** Exactly Peach's own words. One changed letter makes them Ed's. */
	isOwnDraft(conversationId: string, text: string): boolean {
		return text !== "" && this.#placed.get(conversationId) === text;
	}

	waiting(conversations: ConversationsState): string[] {
		return this.queue(conversations).eligible;
	}

	setQueueOptions(patch: Partial<QueueOptions>): void {
		this.queueOptions = normalizeQueueOptions({ ...this.queueOptions, ...patch });
		saveQueueOptions(this.queueOptions);
	}

	/** Skipped and still unanswered. */
	skipped(conversations: ConversationsState): string[] {
		return conversations.entries
			.filter(({ data }) => {
				const then = this.#skipped.get(data.conversationId);
				return then !== undefined && (data.lastActivityTimestamp === then || data.unreadCount > 0);
			})
			.map(({ data }) => data.conversationId);
	}

	/** On to the next guy. This one gets nothing, and keeps his place in the skipped list. */
	async skip(conversations: ConversationsState): Promise<void> {
		const row = conversations.entries.find(({ data }) => data.conversationId === this.current);
		if (row) this.#skipped = new Map(this.#skipped).set(row.data.conversationId, row.data.lastActivityTimestamp);
		await this.next(conversations);
	}

	async goBack(conversations: ConversationsState): Promise<void> {
		const ids = this.skipped(conversations);
		if (ids.length === 0) return;
		for (const id of ids) this.#seen.delete(id);
		this.#again = new Set(ids);
		this.current = null;
		this.mode = "playing";
		await this.next(conversations);
	}

	play(conversations: ConversationsState): void {
		if (this.mode === "stopped") {
			// A fresh run.
			this.#seen.clear();
			this.#ready.clear();
			this.#skipped = new Map();
			this.#again = null;
		}
		this.mode = "playing";
		if (this.current === null) void this.next(conversations);
	}

	pause(): void {
		if (this.mode === "playing") this.mode = "paused";
	}

	stop(): void {
		this.mode = "stopped";
		this.current = null;
		this.#again = null;
		// Skipped guys keep their replies for Go back.
		for (const id of this.#ready.keys()) if (!this.#skipped.has(id)) this.#ready.delete(id);
	}

	async next(conversations: ConversationsState): Promise<void> {
		const queue = this.queue(conversations);
		const id = queue.eligible[0];
		if (id === undefined) {
			const left = this.skipped(conversations).length;
			this.stop();
			// Go back shows up on the bar with the count; a toast would sit on top of it.
			if (left === 0) toast(queue.candidates > 0 ? "No chats match your queue settings." : "All caught up");
			await goto("/chat", { replace: true });
			return;
		}
		const inChat = this.current !== null;
		this.#seen.set(id, conversations.entries.find(({ data }) => data.conversationId === id)?.data.lastActivityTimestamp ?? Date.now());
		if (this.#skipped.has(id)) {
			const rest = new Map(this.#skipped);
			rest.delete(id);
			this.#skipped = rest;
		}
		this.current = id;
		if (this.mode === "stopped") this.mode = "playing";
		await goto(`/chat/${id}`, { replace: inChat });
	}

	/** The reply for this exact newest message, already written or written now. Null when there is nothing to say. */
	async reply(thread: Thread): Promise<string | null> {
		const id = thread.conversationId;
		const newest = newestTurn(thread.messages)?.messageId;
		await this.#writing.get(id);
		const ready = this.#ready.get(id);
		if (ready && ready.messageId === newest && (!ready.reply || !wrongTimeGreeting(ready.reply))) return ready.reply;
		return (await this.#write(thread))?.reply ?? null;
	}

	/** Has the next guy's reply written before Ed gets there. */
	async prepareNext(conversations: ConversationsState, ourProfileId: number): Promise<void> {
		const id = this.waiting(conversations)[0];
		if (this.mode !== "playing" || id === undefined || this.#ready.has(id) || this.#writing.has(id)) return;
		try {
			const { messages, profile } = await getConversationMessages({ conversationId: id });
			const newestFirst = messages
				.map((message) => ({ ...message, status: "sent" as const }))
				.sort((a, b) => b.timestamp - a.timestamp);
			if (this.mode !== "playing" || newestFirst[0]?.senderId === ourProfileId) return;
			await this.#write({ conversationId: id, ourProfileId, messages: newestFirst, profile, loading: false } as Thread);
		} catch (error) {
			// Only a head start: he still gets written when the chat opens.
			console.warn("Peach could not prepare the next chat", error);
		}
	}

	#write(thread: Thread): Promise<Ready | null> {
		const id = thread.conversationId;
		const messageId = newestTurn(thread.messages)?.messageId;
		if (messageId === undefined) return Promise.resolve(null);
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), REPLY_TIMEOUT_MS);
		const work = (async () => {
			const { config } = await loadPeachSettings();
			if (!config) throw new Error("Connect Peach in Settings first.");
			const reply = await requestReply(thread as ConversationState, "normal", controller.signal, config, true);
			const ready = { messageId, reply };
			this.#ready.set(id, ready);
			return ready;
		})().finally(() => {
			clearTimeout(timer);
			this.#writing.delete(id);
		});
		this.#writing.set(id, work.catch(() => null));
		return work;
	}
}

export const peachPlay = new PeachPlay();

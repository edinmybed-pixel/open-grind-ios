// Peach Play for the Grindr inbox: goes through guys with unread messages one at a
// time with a reply already written. Nothing here sends: Ed presses send himself.
import { toast } from "svelte-sonner";

import { goto } from "$app/navigation";
import { getConversationMessages } from "#lib/api/messaging/messages.ts";
import { loadPeachSettings } from "#lib/peach-settings.ts";
import { evaluateQueue, loadQueueOptions, normalizeQueueOptions, saveQueueOptions, type QueueOptions } from "#lib/peach-queue-options.ts";
import type { ConversationsState } from "#lib/chat/conversations-state.svelte.ts";
import type { ConversationState } from "../routes/(protected)/chat/[conversationId]/conversation-state.svelte";
import { requestReply } from "../routes/(protected)/chat/[conversationId]/message-composer/peach-reply";

type Mode = "stopped" | "playing" | "paused";
type Thread = Pick<ConversationState, "conversationId" | "ourProfileId" | "messages" | "profile" | "loading">;
type Ready = { messageId: string; reply: string | null };

const REPLY_TIMEOUT_MS = 30_000;

class PeachPlay {
	mode = $state<Mode>("stopped");
	current = $state<string | null>(null);
	queueOptions = $state<QueueOptions>(loadQueueOptions());
	#ready = new Map<string, Ready>();
	/** Chats already opened this run, with how new they were: not offered again until he writes. */
	#seen = new Map<string, number>();
	#writing = new Map<string, Promise<Ready | null>>();

	/** Queue admission is synchronous: the inbox already includes distance and presence. */
	queue(conversations: ConversationsState) {
		return evaluateQueue(conversations.entries.map(({ data }) => data), conversations.ourProfileId, this.queueOptions, this.current, this.#seen, Date.now());
	}

	waiting(conversations: ConversationsState): string[] {
		return this.queue(conversations).eligible;
	}

	setQueueOptions(patch: Partial<QueueOptions>): void {
		this.queueOptions = normalizeQueueOptions({ ...this.queueOptions, ...patch });
		saveQueueOptions(this.queueOptions);
	}

	play(conversations: ConversationsState): void {
		this.mode = "playing";
		if (this.current === null) void this.next(conversations);
	}

	pause(): void {
		if (this.mode === "playing") this.mode = "paused";
	}

	stop(): void {
		this.mode = "stopped";
		this.current = null;
		this.#ready.clear();
	}

	async next(conversations: ConversationsState): Promise<void> {
		const queue = this.queue(conversations);
		const id = queue.eligible[0];
		if (id === undefined) {
			this.stop();
			toast(queue.candidates > 0 ? "No chats match your queue settings." : "All caught up");
			await goto("/chat", { replace: true });
			return;
		}
		const inChat = this.current !== null;
		this.#seen.set(id, conversations.entries.find(({ data }) => data.conversationId === id)?.data.lastActivityTimestamp ?? Date.now());
		this.current = id;
		if (this.mode === "stopped") this.mode = "playing";
		await goto(`/chat/${id}`, { replace: inChat });
	}

	/** The reply for this exact newest message, already written or written now. Null when there is nothing to say. */
	async reply(thread: Thread): Promise<string | null> {
		const id = thread.conversationId;
		const newest = thread.messages[0]?.messageId;
		await this.#writing.get(id);
		const ready = this.#ready.get(id);
		if (ready && ready.messageId === newest) return ready.reply;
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
		const messageId = thread.messages[0]?.messageId;
		if (messageId === undefined) return Promise.resolve(null);
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), REPLY_TIMEOUT_MS);
		const work = (async () => {
			const { config } = await loadPeachSettings();
			if (!config) throw new Error("Connect Peach in Settings first.");
			const reply = await requestReply(thread as ConversationState, "normal", controller.signal, config);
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

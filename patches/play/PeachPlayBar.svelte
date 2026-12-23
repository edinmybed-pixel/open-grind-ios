<script lang="ts">
	import PauseIcon from "phosphor-svelte/lib/PauseIcon";
	import PlayIcon from "phosphor-svelte/lib/PlayIcon";
	import SkipForwardIcon from "phosphor-svelte/lib/SkipForwardIcon";
	import StopIcon from "phosphor-svelte/lib/StopIcon";
	import { untrack } from "svelte";
	import { toast } from "svelte-sonner";

	import { getConversations } from "#lib/chat/conversations-context.svelte.ts";
	import { peachPlay } from "#lib/peach-play.svelte.ts";
	import type { ConversationState } from "./[conversationId]/conversation-state.svelte";

	type Composer = { peachDraft(): string; peachDisabled(): boolean; peachSetDraft(text: string): void };
	// In a chat: pass its state and composer. In the inbox: neither.
	let { chat, composer, bottom = 0 }: { chat?: ConversationState; composer?: Composer; bottom?: number } = $props();

	const conversations = getConversations();
	const waiting = $derived(peachPlay.waiting(conversations).length);
	const here = $derived(chat === undefined || peachPlay.current === chat.conversationId);
	const visible = $derived(chat === undefined ? waiting > 0 || peachPlay.mode !== "stopped" : peachPlay.mode !== "stopped" && here);
	let writing = $state(false);
	let written = "";
	let openedOn: string | undefined;
	let handledFor = "";

	// Back in the inbox: wait there for Ed instead of opening chats behind him.
	$effect(() => {
		if (chat === undefined) untrack(() => { peachPlay.pause(); peachPlay.current = null; });
	});

	// He opened: put the reply in the box, unless Ed has something there already.
	$effect(() => {
		if (!chat || !here || peachPlay.mode !== "playing" || chat.loading || !chat.profile) return;
		const newest = chat.messages[0];
		if (!newest) return;
		untrack(() => void open(chat, newest.messageId, newest.senderId === chat.ourProfileId));
	});

	async function open(state: ConversationState, messageId: string, mine: boolean) {
		const turn = state.conversationId + "|" + messageId;
		if (handledFor === turn) return;
		const first = openedOn !== state.conversationId;
		openedOn = state.conversationId;
		handledFor = turn;
		if (mine) {
			// Ed just sent: on to the next guy.
			if (!first) setTimeout(() => { if (peachPlay.mode === "playing" && peachPlay.current === state.conversationId) void peachPlay.next(conversations); }, 900);
			return;
		}
		void peachPlay.prepareNext(conversations, state.ourProfileId);
		if (composer?.peachDraft().trim()) return;
		writing = true;
		try {
			const reply = await peachPlay.reply(state);
			if (reply && peachPlay.current === state.conversationId && state.messages[0]?.messageId === messageId && !composer?.peachDraft().trim()) {
				written = reply;
				composer?.peachSetDraft(reply);
			}
		} catch (error) {
			const why = error instanceof Error ? error.message : "Peach couldn't write this one.";
			// One odd message is no reason to stop; no token or no service is.
			if (/Connect Peach|failed \(|token/i.test(why)) peachPlay.pause();
			toast.error(why);
		} finally {
			writing = false;
		}
	}

	function next() {
		// Peach's own unsent draft doesn't stay behind in his chat.
		if (written && composer?.peachDraft() === written) composer.peachSetDraft("");
		void peachPlay.next(conversations);
	}
</script>

{#if visible}
	<div
		data-slot="peach-play"
		class="absolute z-20 flex h-12 items-center gap-1 rounded-full bg-popover/95 p-1 text-popover-foreground shadow-lg ring-1 ring-border"
		style={chat ? `bottom:${bottom + 8}px;right:12px` : "bottom:calc(var(--nav-clear) + var(--safe-area-bottom, 0px));left:50%;transform:translateX(-50%)"}
	>
		{#if peachPlay.mode === "playing"}
			<button type="button" class="flex size-10 items-center justify-center rounded-full" aria-label="Pause" onclick={() => peachPlay.pause()}><PauseIcon size={20} weight="fill" /></button>
		{:else}
			<button type="button" class="flex h-10 items-center gap-2 rounded-full bg-primary px-4 font-semibold text-primary-foreground" onclick={() => peachPlay.play(conversations)}>
				<PlayIcon size={18} weight="fill" />{peachPlay.mode === "paused" ? "Resume" : "Play"}{#if !chat && waiting}<span class="opacity-70">{waiting}</span>{/if}
			</button>
		{/if}
		{#if peachPlay.mode !== "stopped"}
			<button type="button" class="flex size-10 items-center justify-center rounded-full" aria-label="Stop" onclick={() => peachPlay.stop()}><StopIcon size={20} weight="fill" /></button>
		{/if}
		{#if chat}
			<button type="button" class="flex h-10 items-center gap-1.5 rounded-full px-3 font-semibold" onclick={next}>
				{writing ? "Writing" : waiting ? "Next" : "Done"}<SkipForwardIcon size={18} weight="fill" />
			</button>
		{/if}
	</div>
{/if}

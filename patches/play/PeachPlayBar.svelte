<script lang="ts">
	import PauseIcon from "phosphor-svelte/lib/PauseIcon";
	import PlayIcon from "phosphor-svelte/lib/PlayIcon";
	import SkipForwardIcon from "phosphor-svelte/lib/SkipForwardIcon";
	import StopIcon from "phosphor-svelte/lib/StopIcon";
	import { untrack } from "svelte";
	import { toast } from "svelte-sonner";

	import { getConversations } from "#lib/chat/conversations-context.svelte.ts";
	import { peachAutoNudes } from "#lib/peach-auto-nudes.svelte.ts";
	import { newestTurn, peachPlay } from "#lib/peach-play.svelte.ts";
	import { DISTANCE_STOPS, OFFLINE_STOPS, OFFLINE_LABELS, type QueueOptions } from "#lib/peach-queue-options.ts";
	import type { ConversationState } from "./[conversationId]/conversation-state.svelte";

	type Composer = { peachDraft(): string; peachDisabled(): boolean; peachSetDraft(text: string): void };
	// In a chat: pass its state and composer. In the inbox: neither.
	let { chat, composer, bottom = 0 }: { chat?: ConversationState; composer?: Composer; bottom?: number } = $props();

	const conversations = getConversations();
	const queue = $derived(peachPlay.queue(conversations));
	const waiting = $derived(queue.eligible.length);
	const held = $derived(queue.held.tooFar + queue.held.unknownDistance + queue.held.offline);
	const skipped = $derived(peachPlay.skipped(conversations).length);
	const answered = $derived(chat !== undefined && newestTurn(chat.messages)?.senderId === chat.ourProfileId);
	let optionsOpen = $state(false);
	const here = $derived(chat === undefined || peachPlay.current === chat.conversationId);
	const visible = $derived(chat === undefined ? true : peachPlay.mode !== "stopped" && here);
	let writing = $state(false);
	let openedOn: string | undefined;
	let handledFor = "";

	// Back in the inbox: wait there for Ed instead of opening chats behind him.
	$effect(() => {
		if (chat === undefined) untrack(() => { peachPlay.pause(); peachPlay.current = null; });
	});

	// Any chat Ed opens, Play or not: an ask for nudes that's still waiting gets his albums.
	$effect(() => {
		if (!chat || chat.loading || !chat.profile || !chat.messages[0]) return;
		untrack(() => peachAutoNudes.opened(chat.conversationId, chat.ourProfileId, chat.messages.filter((m) => m.status === "sent")));
	});

	// He opened: put the reply in the box, unless Ed has something there already.
	$effect(() => {
		if (!chat || !here || peachPlay.mode !== "playing" || chat.loading || !chat.profile) return;
		const newest = newestTurn(chat.messages);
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
			// Ed just sent: on to the next guy, unless this one already wrote back.
			if (!first) setTimeout(() => { if (peachPlay.mode === "playing" && peachPlay.current === state.conversationId && newestTurn(state.messages)?.senderId === state.ourProfileId) void peachPlay.next(conversations); }, 900);
			return;
		}
		void peachPlay.prepareNext(conversations, state.ourProfileId);
		// He wrote again before Ed sent: Peach's old draft answers the wrong message. Ed's own words stay.
		const inBox = composer?.peachDraft() ?? "";
		if (peachPlay.isOwnDraft(state.conversationId, inBox)) composer?.peachSetDraft("");
		else if (inBox.trim()) return;
		writing = true;
		try {
			const reply = await peachPlay.reply(state);
			// Paused while it was being written: keep it out of the box until Resume.
			if (peachPlay.mode !== "playing") {
				if (handledFor === turn) handledFor = "";
				return;
			}
			if (reply && peachPlay.current === state.conversationId && newestTurn(state.messages)?.messageId === messageId && !composer?.peachDraft().trim()) {
				composer?.peachSetDraft(reply);
				peachPlay.placed(state.conversationId, composer?.peachDraft() ?? "");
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
		if (chat && composer && peachPlay.isOwnDraft(chat.conversationId, composer.peachDraft())) composer.peachSetDraft("");
		void (answered ? peachPlay.next(conversations) : peachPlay.skip(conversations));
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
			<button type="button" class="flex h-10 items-center gap-2 rounded-full bg-primary px-4 font-semibold text-primary-foreground" onclick={() => peachPlay.play(conversations)} disabled={!chat && waiting === 0}>
				<PlayIcon size={18} weight="fill" />{peachPlay.mode === "paused" ? "Resume" : "Play"}{#if !chat && waiting}<span class="opacity-70">{waiting}</span>{/if}
			</button>
		{/if}
		{#if peachPlay.mode !== "stopped"}
			<button type="button" class="flex size-10 items-center justify-center rounded-full" aria-label="Stop" onclick={() => peachPlay.stop()}><StopIcon size={20} weight="fill" /></button>
		{/if}
		<button type="button" aria-label="Queue settings" aria-expanded={optionsOpen} class="flex h-10 items-center rounded-full px-3 text-sm font-medium" onclick={() => { optionsOpen = !optionsOpen; }}>Queue</button>
		{#if optionsOpen}
			<section aria-label="Queue settings" style={chat ? "right:0" : "left:50%;transform:translateX(-50%)"} class="absolute bottom-full mb-2 w-[min(300px,85vw)] rounded-2xl bg-popover p-4 text-popover-foreground shadow-xl ring-1 ring-border">
				<div class="mb-3 flex items-center justify-between gap-2">
					<h2 class="font-semibold">Queue settings</h2>
					<button type="button" class="px-3 py-2 text-sm font-semibold text-primary" onclick={() => { optionsOpen = false; }}>Done</button>
				</div>
				<div class="grid gap-3 text-sm">
					<label class="flex items-center justify-between gap-3">
						<span>Skip guys past</span>
						<select class="rounded-lg bg-input p-2" value={peachPlay.queueOptions.distanceMiles} onchange={(event) => peachPlay.setQueueOptions({ distanceMiles: Number(event.currentTarget.value) })}>
							{#each DISTANCE_STOPS as miles (miles)}
								<option value={miles}>{miles ? miles + " mi" : "Off (50+ mi)"}</option>
							{/each}
						</select>
					</label>
					<label class="flex items-center justify-between gap-3">
						<span>Skip guys offline over</span>
						<select class="rounded-lg bg-input p-2" value={peachPlay.queueOptions.offlineHours} onchange={(event) => peachPlay.setQueueOptions({ offlineHours: Number(event.currentTarget.value) })}>
							{#each OFFLINE_STOPS as hours, i (hours)}
								<option value={hours}>{OFFLINE_LABELS[i]}</option>
							{/each}
						</select>
					</label>
					<label class="flex items-center justify-between gap-3">
						<span>Queue order</span>
						<select class="rounded-lg bg-input p-2" value={peachPlay.queueOptions.order} onchange={(event) => peachPlay.setQueueOptions({ order: event.currentTarget.value as QueueOptions["order"] })}>
							<option value="newest">Newest first</option>
							<option value="nearest">Nearest first</option>
						</select>
					</label>
					<p aria-live="polite" class="text-xs text-muted-foreground">{waiting} ready{#if held} · {held} held{/if}{#if queue.held.tooFar} · {queue.held.tooFar} too far{/if}{#if queue.held.offline} · {queue.held.offline} offline{/if}{#if queue.held.unknownDistance} · {queue.held.unknownDistance} distance unknown{/if}</p>
					{#if peachPlay.queueOptions.distanceMiles || peachPlay.queueOptions.offlineHours}<p class="text-xs text-muted-foreground">Unknown distance is held when a distance limit is on. Unknown offline time is never skipped.</p>{/if}
				</div>
			</section>
		{/if}
		{#if chat}
			<button type="button" class="flex h-10 items-center gap-1.5 rounded-full px-3 font-semibold" onclick={next}>
				{#if writing}<span class="font-normal text-muted-foreground">Writing</span>{/if}{answered ? (waiting ? "Next" : "Done") : "Skip"}<SkipForwardIcon size={18} weight="fill" />
			</button>
		{:else if skipped && peachPlay.mode !== "playing"}
			<button type="button" class="flex h-10 items-center gap-1.5 rounded-full px-3 font-semibold whitespace-nowrap" aria-label={`Go back over ${skipped} skipped`} onclick={() => void peachPlay.goBack(conversations)}>
				Go back<span class="opacity-70">{skipped}</span>
			</button>
		{/if}
	</div>
{/if}

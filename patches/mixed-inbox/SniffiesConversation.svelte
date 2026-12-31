<script lang="ts">
	import ProfileItem from "#lib/components/profile/ProfileItem.svelte";
	import RelativeTimeDynamic from "#lib/components/shared/RelativeTimeDynamic.svelte";
	import * as Item from "#lib/components/ui/item/index.ts";
	import { decoys, sniffiesInbox, sniffiesKey, type Contact } from "#lib/peach-contacts.svelte.ts";
	import { matureContentCovered } from "#lib/components/mature-content/mature-content.ts";
	import { openSniffiesChat } from "#lib/peach-sniffies.ts";
	import { preferencesSnapshot } from "#lib/app-data/preferences.svelte.ts";
	import { formatDistance } from "#lib/util/units.ts";
	import type { SniffiesRow } from "#lib/peach-sniffies-rows.ts";
	import PeachDecoyAvatar from "#lib/components/peach/PeachDecoyAvatar.svelte";
	import { SvelteSet } from "svelte/reactivity";
	import PeachRowState from "#lib/components/peach/PeachRowState.svelte";
	import { fromSniffiesChatRow } from "#lib/peach-unified-inbox.ts";
	import PeachPlatformBadge from "#lib/components/peach/PeachPlatformBadge.svelte";

	let { row, dimmed = false }: { row: SniffiesRow; dimmed?: boolean } = $props();

	const METRES_PER_MILE = 1609.344;
	const key = $derived(sniffiesKey(row.profileId));
	const facts = $derived([row.miles === null ? null : formatDistance(row.miles * METRES_PER_MILE, preferencesSnapshot().units), row.age, row.position].filter((fact) => fact !== null));
	const model = $derived(fromSniffiesChatRow({
		profileId: row.profileId, conversationId: row.conversationId,
		avatarUrl: row.photos[0] ?? null, isOnline: row.dom?.isOnline ?? false,
		isRightNow: Boolean(row.profile?.hosting), lastSenderIsMe: row.mine, unreadCount: row.unread,
		previewText: row.words, isMediaPreview: row.dom?.isMediaPreview ?? Boolean(row.lastPic),
		timestampMs: row.at, age: row.age, position: row.position, name: row.name,
		...(row.dom ? { accountType: row.dom.accountType, relativeTime: row.dom.relativeTime } : {}),
		...(row.profile?.distance ? { distance: row.profile.distance } : {}),
	}));
	const last = $derived((model.lastSenderIsMe ? "You ↗ " : "") + (model.previewText || (model.isMediaPreview ? "Photo" : "")));
	const who = $derived<Contact>({
		key, app: "S", profileId: row.profileId, conversationId: row.conversationId,
		photo: row.photos[0] ?? null, photos: row.photos.map((url) => ({ thumb: url, full: url })),
		lastPic: row.lastPic, info: facts.join(" · "), last,
	});
	const title = $derived(decoys.on ? decoys.name(key) : model.title);
	const broken = new SvelteSet<string>();
	const photo = $derived(row.photos.find((url) => !broken.has(url)) ?? null);

	function open(event: MouseEvent) {
		event.preventDefault();
		event.stopPropagation();
		if (dimmed) return;
		sniffiesInbox.opened(row.conversationId);
		void openSniffiesChat(row.profileId);
	}
</script>

{#snippet badge()}{#if model.subtitleTag}<span class="text-xs text-muted-foreground">{model.subtitleTag}</span>{/if}{/snippet}
{#snippet face()}
	{#if decoys.on}
		<PeachDecoyAvatar {who} />
	{:else}
		<div class="peach-avatar-face relative size-full rounded-xl" data-online={model.isOnline} data-right-now={model.isRightNow}>
			{#if photo && !matureContentCovered()}
				{#key photo}
					<img src={photo} alt="" loading="lazy" draggable="false" referrerpolicy="no-referrer" class="size-full rounded-xl object-cover" onerror={() => broken.add(photo)} />
				{/key}
			{:else}
				<div class="grid size-full place-items-center rounded-xl bg-muted font-semibold text-foreground">{model.initials}</div>
			{/if}
			<PeachPlatformBadge platform="sniffies" />
		</div>
	{/if}
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div role="row" tabindex="-1" data-peach-state={model.state ?? undefined} class:opacity-40={dimmed} onclickcapture={(event) => { if (!(event.target as Element).closest("[data-slot=peach-decoy-avatar]")) open(event); }}>
	<ProfileItem
		avatar={{ mediaHash: null, custom: face }}
		title={{ value: title, badge: decoys.on ? undefined : badge }}
		link="/chat"
	>
		{#snippet description()}
			<Item.Description translate="no" class={["wrap-anywhere", { "font-medium text-foreground": model.unreadByMe && !decoys.on }]}>
				{#if decoys.on}<span class="font-normal text-muted-foreground italic">({["S", ...facts].join(" · ")})</span>{:else}{last}{/if}
			</Item.Description>
		{/snippet}
		{#snippet actions()}
			<Item.Actions class="flex min-w-0 flex-col items-end gap-1">
				<span class="truncate text-right font-medium text-muted-foreground">{#if model.timestampMs > 0}<RelativeTimeDynamic date={model.timestampMs} />{:else}{model.relativeTime}{/if}</span>
				<PeachRowState state={model.state} />
			</Item.Actions>
		{/snippet}
	</ProfileItem>
</div>

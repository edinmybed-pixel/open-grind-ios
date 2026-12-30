<script lang="ts">
	import ProfileItem from "#lib/components/profile/ProfileItem.svelte";
	import UserSilhouette from "#lib/components/profile/UserSilhouette.svelte";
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
	import { sniffiesState } from "#lib/peach-row-state.ts";

	let { row, dimmed = false }: { row: SniffiesRow; dimmed?: boolean } = $props();

	const METRES_PER_MILE = 1609.344;
	const key = $derived(sniffiesKey(row.profileId));
	const facts = $derived([row.miles === null ? null : formatDistance(row.miles * METRES_PER_MILE, preferencesSnapshot().units), row.age, row.position].filter((fact) => fact !== null));
	const last = $derived((row.mine ? "you: " : "") + row.words);
	const who = $derived<Contact>({
		key, app: "S", profileId: row.profileId, conversationId: row.conversationId,
		photo: row.photos[0] ?? null, photos: row.photos.map((url) => ({ thumb: url, full: url })),
		lastPic: row.lastPic, info: facts.join(" · "), last,
	});
	const title = $derived(decoys.on ? decoys.name(key) : [row.age, row.position].filter((fact) => fact !== null).join(" · ") || row.name || "Sniffies chat");
	// A photo that won't load gives way to his next one, then to the silhouette, never a broken box.
	const state = $derived(sniffiesState(row));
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

{#snippet badge()}<span class="shrink-0 rounded border px-1 text-[10px] leading-4 text-muted-foreground" aria-label="Sniffies">S</span>{/snippet}
{#snippet face()}
	{#if decoys.on}
		<PeachDecoyAvatar {who} />
	{:else if photo && !matureContentCovered()}
		{#key photo}
			<img src={photo} alt="" loading="lazy" draggable="false" referrerpolicy="no-referrer" class="size-full rounded-xl object-cover" onerror={() => broken.add(photo ?? "")} />
		{/key}
	{:else}
		<div class="flex size-full items-center justify-center rounded-xl bg-neutral-700"><UserSilhouette class="size-1/2" /></div>
	{/if}
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div role="row" tabindex="-1" data-peach-state={state ?? undefined} class:opacity-40={dimmed} onclickcapture={(event) => { if (!(event.target as Element).closest("[data-slot=peach-decoy-avatar]")) open(event); }}>
	<ProfileItem
		avatar={{ mediaHash: null, custom: face }}
		title={{ value: title, badge: decoys.on ? undefined : badge }}
		link="/chat"
	>
		{#snippet description()}
			<Item.Description translate="no" class={["wrap-anywhere", { "font-medium text-white": row.unread > 0 && !decoys.on }]}>
				{#if decoys.on}<span class="font-normal text-muted-foreground italic">({["S", ...facts].join(" · ")})</span>{:else}{last}{/if}
			</Item.Description>
		{/snippet}
		{#snippet actions()}
			<Item.Actions class="flex min-w-0 flex-col items-end gap-1">
				<span class="truncate text-right font-medium text-muted-foreground"><RelativeTimeDynamic date={row.at} /></span>
				<PeachRowState {state} />
			</Item.Actions>
		{/snippet}
	</ProfileItem>
</div>

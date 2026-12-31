import fs from "node:fs";
import path from "node:path";

export function installRightNow(root, replaceOnce) {
  const dir = path.join(root, "src/routes/(protected)/(navbar)/right-now");
  fs.copyFileSync(new URL("./SniffiesRightNowCard.svelte", import.meta.url), path.join(dir, "SniffiesRightNowCard.svelte"));
  const edit = (name, ...changes) => {
    const file = path.join(dir, name);
    let source = fs.readFileSync(file, "utf8");
    for (const [before, after] of changes) source = replaceOnce(source, before, after);
    fs.writeFileSync(file, source);
  };
  edit("RightNowFeedScreen.svelte",
    ['\timport { tick, untrack } from "svelte";', `	import { tick, untrack } from "svelte";
	import { isTauri } from "@tauri-apps/api/core";
	import { currentPlatform } from "#lib/platform/os.ts";
	import type { RightNowSource } from "#lib/peach-sniffies-snapshot.svelte.ts";
`],
    ['\tlet sheetOpen = $state(false);', '\tlet sheetOpen = $state(false);\n\tlet source = $state<RightNowSource>("all");\n\tconst sourceEnabled = isTauri() && currentPlatform() === "ios";'],
    ['<QuickFilters filters={feed.filters} />', '<QuickFilters filters={feed.filters} {sourceEnabled} bind:source />'],
    ['\t\t\t\t{feed}\n', '\t\t\t\t{feed}\n\t\t\t\t{source}\n\t\t\t\t{sourceEnabled}\n']);
  edit("top-bar/QuickFilters.svelte",
    ['<script lang="ts">', '<script lang="ts">\n\timport type { RightNowSource } from "#lib/peach-sniffies-snapshot.svelte.ts";'],
    ['let { filters }: { filters: RightNowFeedFiltersState } = $props();', `let { filters, sourceEnabled = false, source = $bindable("all") }: {
		filters: RightNowFeedFiltersState;
		sourceEnabled?: boolean;
		source?: RightNowSource;
	} = $props();
	const sources = [
		{ key: "all", label: "All", name: "All sources" },
		{ key: "grindr", label: "G", name: "Grindr" },
		{ key: "sniffies", label: "S", name: "Sniffies" },
	] as const;`],
    ['<AgeQuickFilter bind:open={openFilters.age}', `{#if sourceEnabled}
	{#each sources as { key, label, name } (key)}
		<QuickFilterButton active={source === key} aria-pressed={source === key} label={name} onclick={() => (source = key)}
			{@attach chips?.chip("source-" + key)}>{label}</QuickFilterButton>
	{/each}
{/if}

<AgeQuickFilter bind:open={openFilters.age}`]);
  edit("RightNowFeedList.svelte",
    ['<script lang="ts">', `<script lang="ts">
	import { openSniffies } from "#lib/peach-sniffies.ts";
	import { filterSniffiesPosts, mergeRightNow, sniffiesSnapshot, type RightNowSource } from "#lib/peach-sniffies-snapshot.svelte.ts";
	import SniffiesRightNowCard from "./SniffiesRightNowCard.svelte";`],
    ['\t\tfeed,\n', '\t\tfeed,\n\t\tsource = "all",\n\t\tsourceEnabled = false,\n'],
    ['\t\tfeed: RightNowFeedState;\n', '\t\tfeed: RightNowFeedState;\n\t\tsource?: RightNowSource;\n\t\tsourceEnabled?: boolean;\n'],
    ['\tconst report = new RightNowPostReportState();', `	const report = new RightNowPostReportState();
	const showSniffies = $derived(sourceEnabled && source !== "grindr");
	const showGrindr = $derived(source !== "sniffies");
	const sniffiesPosts = $derived(showSniffies ? filterSniffiesPosts(sniffiesSnapshot.posts ?? [], feed.filters.current) : []);
	const items = $derived(mergeRightNow(showGrindr ? feed.entries : [], sniffiesPosts, feed.filters.current.sort));`],
    ['keys: () => feed.entries.map((item) => item.data.id),', 'keys: () => items.map((entry) => entry.platform === "grindr" ? entry.item.data.id : entry.key),'],
    ['{#if feed.loading}', `{#if showSniffies && (source === "sniffies" || sniffiesSnapshot.posts === null)}
	<button type="button" class="self-start rounded-full border px-3 py-1.5 text-sm"
		onclick={() => void openSniffies("people")}>{sniffiesSnapshot.posts === null ? "Load Sniffies updates" : "Open Cruising Update"}</button>
{/if}
{#if showGrindr && feed.loading && items.length === 0}`],
    ['{:else if feed.error && feed.entries.length === 0}', '{:else if showGrindr && feed.error && items.length === 0}'],
    ['{:else if feed.entries.length === 0}', `{:else if items.length === 0 && !showGrindr}
	{#if sniffiesSnapshot.posts !== null}<p class="py-4 text-sm text-muted-foreground">No Sniffies updates match this view.</p>{/if}
{:else if items.length === 0}`],
    ['{#each feed.entries as item (item.data.id)}\n\t\t\t<li {@attach posts.item(item.data.id)}>\n\t\t\t\t{#if', `{#each items as entry (entry.key)}
			<li {@attach posts.item(entry.platform === "grindr" ? entry.item.data.id : entry.key)}>
				{#if entry.platform === "sniffies"}
					<SniffiesRightNowCard post={entry.post} />
				{:else}
				{@const item = entry.item}
				{#if`],
    ['\t\t\t\t{/if}\n\t\t\t</li>', '\t\t\t\t{/if}\n\t\t\t\t{/if}\n\t\t\t</li>'],
    ['{#if feed.hasMore}', '{#if showGrindr && feed.hasMore}']);
  edit("RightNowPostCard.svelte",
    ['<script lang="ts">', '<script lang="ts">\n\timport PeachPlatformBadge from "#lib/components/peach/PeachPlatformBadge.svelte";'],
    ['\t\t<ProfileStatusIndicator', '\t\t<PeachPlatformBadge platform="grindr" />\n\t\t<ProfileStatusIndicator'],
    ['absolute end-0.5 bottom-0.5', 'absolute start-0.5 bottom-0.5']);
  edit("DiscreetPostCard.svelte",
    ['<script lang="ts">', '<script lang="ts">\n\timport PeachPlatformBadge from "#lib/components/peach/PeachPlatformBadge.svelte";'],
    ['class="flex size-12 shrink-0', 'class="relative flex size-12 shrink-0'],
    ['<DetectiveIcon weight="fill" class="size-6" />', '<DetectiveIcon weight="fill" class="size-6" />\n\t\t<PeachPlatformBadge platform="grindr" />']);
  edit("post/JoinButton.svelte",
    ['"max-w-full ps-2.5 shadow-sm"', '"peach-floating-pill max-w-full ps-2.5 shadow-sm"'],
    ['class="max-w-full gap-0 px-2.5 shadow-sm"', 'class="peach-floating-pill max-w-full gap-0 px-2.5 shadow-sm"']);
}

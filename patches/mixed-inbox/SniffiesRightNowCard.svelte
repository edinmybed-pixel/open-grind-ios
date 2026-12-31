<script lang="ts">
	import { matureContentCovered } from "#lib/components/mature-content/mature-content.ts";
	import RelativeTimeDynamic from "#lib/components/shared/RelativeTimeDynamic.svelte";
	import PeachPlatformBadge from "#lib/components/peach/PeachPlatformBadge.svelte";
	import { Button } from "#lib/components/ui/button/index.ts";
	import { openSniffiesChat } from "#lib/peach-sniffies.ts";
	import type { UnifiedRightNowPost } from "#lib/peach-unified-inbox.ts";

	let { post }: { post: UnifiedRightNowPost } = $props();
	let failedAvatar = $state<string | null>(null);
	let failedPhoto = $state<string | null>(null);
</script>

<article class="flex gap-3 py-3" data-slot="right-now-post" data-platform="sniffies">
	<div class="peach-avatar-face relative grid size-12 shrink-0 place-items-center rounded-full bg-muted font-semibold"
		data-online={post.isOnline} data-right-now={post.isHosting}>
		{#if post.avatarUrl && failedAvatar !== post.avatarUrl && !matureContentCovered()}
			<img src={post.avatarUrl} alt="" class="size-full rounded-full object-cover" loading="lazy"
				referrerpolicy="no-referrer" onerror={() => (failedAvatar = post.avatarUrl)} />
		{:else}
			{post.initials}
		{/if}
		<PeachPlatformBadge platform="sniffies" />
	</div>
	<div class="flex min-w-0 flex-1 flex-col gap-2">
		<h2 class="break-words font-semibold" translate="no">{post.title}</h2>
		{#if post.headline}<p class="break-words" translate="no">{post.headline}</p>{/if}
		{#if post.photoUrl && failedPhoto !== post.photoUrl && !matureContentCovered()}
			<img src={post.photoUrl} alt="Cruising Update attachment" class="max-h-72 max-w-3xs rounded-xl object-contain"
				loading="lazy" referrerpolicy="no-referrer" onerror={() => (failedPhoto = post.photoUrl)} />
		{/if}
		<div class="flex items-center justify-between gap-2">
			<div class="flex flex-wrap gap-x-2 text-sm text-muted-foreground">
				{#if post.timestampMs > 0}<RelativeTimeDynamic date={post.timestampMs} />{:else if post.relativeTime}<span>{post.relativeTime}</span>{/if}
				{#if post.distanceText}<span>{post.distanceText}</span>{/if}
				{#if post.isHosting}<span>Hosting</span>{/if}
			</div>
			<Button variant="secondary" size="sm" onclick={() => void openSniffiesChat(post.profileId)}>Message</Button>
		</div>
	</div>
</article>

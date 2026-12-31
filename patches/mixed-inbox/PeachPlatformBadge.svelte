<script lang="ts">
	import "#lib/peach-row-state.css";
	import type { UnifiedPlatform } from "#lib/peach-unified-inbox.ts";

	let { platform }: { platform: UnifiedPlatform } = $props();
</script>

<span class="peach-platform-badge" data-platform={platform} role="img" aria-label={platform === "grindr" ? "Grindr" : "Sniffies"}>{platform === "grindr" ? "G" : "S"}</span>

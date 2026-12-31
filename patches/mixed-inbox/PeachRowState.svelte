<script lang="ts">
	import "#lib/peach-row-state.css";
	import { STATE_LABELS } from "#lib/peach-row-state.ts";

	import type { ThreadState } from "#lib/peach-unified-inbox.ts";

	let { state }: { state: ThreadState | null } = $props();
</script>

{#if state}
	<span class="peach-row-pill" data-peach-pill={state}>{STATE_LABELS[state]}</span>
{/if}

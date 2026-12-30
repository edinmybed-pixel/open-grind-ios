<script lang="ts">
	import "#lib/peach-row-state.css";
	import { STATE_LABELS, type RowState } from "#lib/peach-row-state.ts";

	let { state }: { state: RowState } = $props();
</script>

{#if state && state !== "unread"}
	<span class="peach-row-pill" data-peach-pill={state}>{STATE_LABELS[state]}</span>
{/if}

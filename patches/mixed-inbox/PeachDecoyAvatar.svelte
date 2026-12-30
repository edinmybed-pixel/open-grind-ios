<script lang="ts">
	import { contacts, decoys, type Contact } from "#lib/peach-contacts.svelte.ts";
	import { initials } from "#lib/peach-decoy-names.ts";

	let { who, class: className = "size-full" }: { who: Contact; class?: string } = $props();

	const HOLD_MS = 280;
	const SLIP_PX = 12;
	const name = $derived(decoys.name(who.key));
	const picture = $derived(contacts.picture(who));
	let timer: ReturnType<typeof setTimeout> | undefined;
	let start = { x: 0, y: 0 };
	let held = false;

	function release() {
		clearTimeout(timer);
		if (held) contacts.peek = null;
	}
	function press(event: PointerEvent) {
		// The row under it has its own hold.
		event.stopPropagation();
		held = false;
		start = { x: event.clientX, y: event.clientY };
		clearTimeout(timer);
		timer = setTimeout(() => {
			held = true;
			contacts.peek = who;
			void contacts.look(who).catch(console.error);
		}, HOLD_MS);
	}
	function slip(event: PointerEvent) {
		if (!held && Math.hypot(event.clientX - start.x, event.clientY - start.y) > SLIP_PX) clearTimeout(timer);
	}
	function tap(event: MouseEvent) {
		event.preventDefault();
		event.stopPropagation();
		if (!held) contacts.gallery = who;
		held = false;
	}
	$effect(() => release);
</script>

<svelte:window onpointerup={release} onpointercancel={release} onblur={release} />

<button
	type="button"
	data-slot="peach-decoy-avatar"
	aria-label="{name}: photos"
	class={["decoy", className]}
	class:hollow={!picture}
	style:background-color={picture ? decoys.color(who.key) : undefined}
	onpointerdown={press}
	onpointermove={slip}
	oncontextmenu={(event) => { event.preventDefault(); event.stopPropagation(); }}
	onclick={tap}
>{initials(name)}</button>

<style>
	.decoy { position:relative; z-index:1; display:flex; align-items:center; justify-content:center; border-radius:9999px; color:#fff; font-weight:600; touch-action:pan-y; user-select:none; -webkit-user-select:none; -webkit-touch-callout:none; font-size:18px; }
	.hollow { border:1.5px dashed currentColor; color:var(--muted-foreground); background:transparent; }
</style>

<script lang="ts">
	import { peachAutoNudes } from "#lib/peach-auto-nudes.svelte.ts";
</script>

<label data-slot="peach-auto-nudes" class="mt-4 flex w-full items-center justify-between gap-3 rounded-xl border p-4">
	<span class="font-medium">Send nudes when he asks
		<span class="block text-xs font-normal text-muted-foreground">A clear ask like "trade nudes?" sends him all your albums, once. Works while the app is open. "Face pic?" and a plain "pics?" don't count.</span>
	</span>
	<input type="checkbox" checked={peachAutoNudes.on} onchange={(event) => { peachAutoNudes.on = event.currentTarget.checked; }} class="size-5 shrink-0 accent-[#FFA38E]" />
</label>

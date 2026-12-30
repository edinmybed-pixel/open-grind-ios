<script lang="ts">
	import { decoys } from "#lib/peach-contacts.svelte.ts";
</script>

<label data-slot="peach-decoy-setting" class="mt-4 flex w-full items-center justify-between gap-3 rounded-xl border p-4">
	<span class="font-medium">Decoy contacts
		<span class="block text-xs font-normal text-muted-foreground">Your inbox shows boring names like Greg HVAC, with initials over everyone's photo. Hold a circle to peek, tap it for all his photos. The real info sits in gray under the name.</span>
	</span>
	<input type="checkbox" checked={decoys.on} onchange={(event) => { decoys.on = event.currentTarget.checked; }} class="size-5 shrink-0 accent-[#FFA38E]" />
</label>

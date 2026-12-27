<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { onMount } from "svelte";

  let zoom = $state(100);
  let available = $state(false);
  let busy = $state(true);
  let status = $state("");

  onMount(() => {
    void invoke<number>("peach_sniffies_zoom")
      .then((value) => {
        zoom = value;
        available = true;
      })
      .catch((error) => { status = String(error); })
      .finally(() => { busy = false; });
  });

  async function run(action: "zoom" | "reload", percent?: number) {
    busy = true;
    status = "";
    try {
      if (action === "zoom") zoom = await invoke<number>("peach_sniffies_zoom", { percent });
      else {
        const reloaded = await invoke<boolean>("peach_sniffies_reload");
        status = reloaded ? "Sniffies reloaded." : "Sniffies will load when you open it.";
      }
    } catch (error) {
      status = String(error);
    } finally {
      busy = false;
    }
  }
</script>

<section class="flex flex-col gap-3 rounded-xl border p-4" aria-labelledby="peach-sniffies-settings">
  <h2 id="peach-sniffies-settings" class="text-lg font-semibold">Sniffies</h2>
  <div class="flex flex-wrap items-center gap-2">
    <span class="mr-auto font-medium">Page zoom</span>
    <button type="button" aria-label="Zoom out" disabled={busy || !available || zoom <= 70} onclick={() => void run("zoom", zoom - 10)}>−</button>
    <output aria-label="Page zoom" class="min-w-12 text-center tabular-nums">{zoom}%</output>
    <button type="button" aria-label="Zoom in" disabled={busy || !available || zoom >= 120} onclick={() => void run("zoom", zoom + 10)}>+</button>
  </div>
  <div class="flex flex-wrap gap-2">
    <button type="button" disabled={busy || !available || zoom === 100} onclick={() => void run("zoom", 100)}>Reset</button>
    <button type="button" disabled={busy} onclick={() => void run("reload")}>Reload</button>
  </div>
  {#if status}<p role="status" class="text-sm text-muted-foreground">{status}</p>{/if}
</section>

<style lang="postcss">
  @reference "$layout";
  button {
    @apply min-h-11 min-w-11 rounded-lg border px-3 font-medium disabled:opacity-40;
  }
</style>

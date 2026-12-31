import fs from "node:fs";
import path from "node:path";

export function installSplitBar(root, replaceOnce, settingsPage) {
  const copy = (name, target) =>
    fs.copyFileSync(new URL(name, import.meta.url), path.join(root, target));
  copy("peach-split-bar.css", "src/lib/peach-split-bar.css");
  copy("peach-split-bar.css", "src-tauri/src/peach-split-bar.css");
  copy("PeachSniffiesSettings.svelte", path.relative(root, path.join(path.dirname(settingsPage), "PeachSniffiesSettings.svelte")));

  const settings = fs.readFileSync(settingsPage, "utf8");
  fs.writeFileSync(settingsPage, replaceOnce(
    replaceOnce(settings, '<script lang="ts">', `<script lang="ts">
    import { currentPlatform } from "#lib/platform/os.ts";
    import PeachSniffiesSettings from "./PeachSniffiesSettings.svelte";`),
    "</section>",
    `</section>
{#if currentPlatform() === "ios"}<PeachSniffiesSettings />{/if}`,
  ));

  const file = path.join(root, "src/lib/components/shared/NavBar.svelte");
  let source = fs.readFileSync(file, "utf8");
  const patch = (before, after) => { source = replaceOnce(source, before, after); };
  patch('import { page } from "$app/state";', `import { page } from "$app/state";
  import ChatsCircleIcon from "phosphor-svelte/lib/ChatsCircleIcon";
  import GearSixIcon from "phosphor-svelte/lib/GearSixIcon";
  import MapTrifoldIcon from "phosphor-svelte/lib/MapTrifoldIcon";
  import TrayIcon from "phosphor-svelte/lib/TrayIcon";
  import UsersThreeIcon from "phosphor-svelte/lib/UsersThreeIcon";
  import "#lib/peach-split-bar.css";
  import { currentPlatform } from "#lib/platform/os.ts";
  import { openSniffies, sniffiesUnread, shareGrindrUnread, type SniffiesTab } from "#lib/peach-sniffies.ts";`);
  patch('const TABS = ["browse", "rightNow", "interest", "inbox", "me"] as const;', `
  const split = currentPlatform() === "ios";
  const TABS = ["browse", "rightNow", "interest", "inbox", "chat", "map", "people", "me"] as const;
  const sniffiesTabs = [
    { key: "chat", label: "Chat", Icon: ChatsCircleIcon },
    { key: "map", label: "Sniffies", Icon: MapTrifoldIcon },
    { key: "people", label: "People", Icon: UsersThreeIcon },
  ] as const satisfies ReadonlyArray<{ key: SniffiesTab; label: string; Icon: typeof MapTrifoldIcon }>;
  `);
  patch("keys: () => TABS,", 'keys: () => split ? TABS : TABS.filter((key) => !["chat", "map", "people"].includes(key)),');
  patch("const hasUnread = $derived(conversations.hasUnread);", `const hasUnread = $derived(conversations.hasUnread);
  $effect(() => { if (split) shareGrindrUnread(hasUnread); });`);
  patch('class="fixed bottom-0 z-50 w-full pt-2 px-safe pb-fixed-nav"', `class={split
    ? "peach-split-shell fixed bottom-0 z-50 w-full px-safe pb-fixed-nav"
    : "fixed bottom-0 z-50 w-full pt-2 px-safe pb-fixed-nav"}`);
  patch('bgClass="bg-linear-to-t from-background to-transparent"', 'bgClass={split ? "peach-split-shell" : "bg-linear-to-t from-background to-transparent"}');
  patch(`{#snippet dot(meaning: string)}
	<Badge class="absolute inset-e-2 top-1 size-2.5 rounded-full p-0">
		<span class="sr-only">{meaning}</span>
	</Badge>
{/snippet}`, `{#snippet dot(meaning: string)}
  {#if split}
    <span class="peach-split-dot" role="img" aria-label={meaning}></span>
  {:else}
    <Badge class="absolute inset-e-2 top-1 size-2.5 rounded-full p-0">
      <span class="sr-only">{meaning}</span>
    </Badge>
  {/if}
{/snippet}`);
  patch('class="flex justify-center gap-2 px-1"', 'class={split ? "" : "flex justify-center gap-2 px-1"}');
  patch(`class={[
				tabsListVariants({ variant: "default" }),
				"links min-w-0 [&>a>svg]:size-5!",
			]}`, `class={split ? "peach-split-bar peach-bottom-bar" : [
        tabsListVariants({ variant: "default" }),
        "links min-w-0 [&>a>svg]:size-5!",
      ]}`);
  for (const href of ["/", "/right-now", "/interest", "/chat"]) {
    patch(`href="${href}"\n`, `href="${href}"\n        class:peach-split-tab={split}\n        class:peach-tab={split}\n        data-group={split ? "${["/right-now", "/chat"].includes(href) ? "unified" : "grindr"}" : undefined}\n`);
  }
  patch('{@render label(t("shell.navBar.tabs.browse"))}', '{@render label("Grindr")}');
  patch('<ChatCircleIcon weight="fill" />', '{#if split}<TrayIcon weight="fill" />{:else}<ChatCircleIcon weight="fill" />{/if}');

  const settingsLink = source.match(/\n\t\t<a\n\t\t\thref="\/settings"[\s\S]*?\n\t\t<\/a>/)?.[0];
  if (!settingsLink) throw new Error("Unexpected upstream profile link");
  patch(
    `\n\t\t</div>${settingsLink}`,
    `
      {#if split}
        {#each sniffiesTabs as { key, label: name, Icon } (key)}
          <button type="button" class="peach-split-tab peach-tab" data-group="sniffies" data-peach-sniffies-tab={key}
            data-slot={key === "map" ? "peach-sniffies-tab" : undefined}
            onclick={() => void openSniffies(key)} {@attach tabs.item(key)}>
            <Icon weight="fill" />
            {@render label(name)}
            {#if key === "chat" && $sniffiesUnread}
              <span class="peach-split-dot" role="img" aria-label="Unread Sniffies messages"></span>
            {/if}
          </button>
        {/each}
        <a href="/settings" class="peach-split-tab peach-tab" data-group="unified" aria-label="Settings"
          aria-current={page.url.pathname.startsWith("/settings") ? "page" : undefined}
          onclick={tabNavigation({ href: "/settings" })} {@attach tabs.item("me")}>
          {#await myProfilePhotos}
            <GearSixIcon weight="fill" />
          {:then photos}
            {@const mainPhoto = photos[0]}
            {#if mainPhoto?.mediaHash}
              <UserAvatar mediaHash={mainPhoto.mediaHash} own class="size-5 *:rounded-full" size="lg" />
            {:else}
              <GearSixIcon weight="fill" />
            {/if}
          {:catch}
            <GearSixIcon weight="fill" />
          {/await}
          {@render label("Settings")}
        </a>
      {/if}
    </div>
    {#if !split}${settingsLink}
    {/if}`,
  );
  fs.writeFileSync(file, source);
}

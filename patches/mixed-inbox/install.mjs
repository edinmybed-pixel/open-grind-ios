import fs from "node:fs";
import path from "node:path";
import { installRightNow } from "./install-right-now.mjs";

/** Sniffies and Grindr in one inbox, and the optional decoy contacts. Runs after Needs Reply. */
export function installMixedInbox(root, replaceOnce, settingsDir) {
  const from = (name) => new URL("./" + name, import.meta.url);
  const at = (name) => path.join(root, name);
  const edit = (name, ...changes) => {
    let source = fs.readFileSync(at(name), "utf8");
    for (const [before, after] of changes) source = replaceOnce(source, before, after);
    fs.writeFileSync(at(name), source);
  };
  const chat = "src/routes/(protected)/chat/";
  fs.mkdirSync(at("src/lib/components/peach"), { recursive: true });
  for (const name of ["peach-sniffies-rows.ts", "peach-decoy-names.ts", "peach-contacts.svelte.ts", "peach-row-state.ts", "peach-row-state.css", "peach-unified-inbox.ts", "peach-sniffies-snapshot.svelte.ts"]) fs.copyFileSync(from(name), at("src/lib/" + name));
  for (const name of ["PeachDecoyAvatar.svelte", "PeachContactScreens.svelte", "PeachRowState.svelte", "PeachPlatformBadge.svelte"]) fs.copyFileSync(from(name), at("src/lib/components/peach/" + name));
  fs.copyFileSync(from("SniffiesConversation.svelte"), at(chat + "SniffiesConversation.svelte"));
  fs.copyFileSync(from("PeachDecoySetting.svelte"), path.join(settingsDir, "PeachDecoySetting.svelte"));

  const settings = path.join(settingsDir, "+page.svelte");
  fs.writeFileSync(settings, replaceOnce(fs.readFileSync(settings, "utf8"), '<script lang="ts">\n', '<script lang="ts">\n    import PeachDecoySetting from "./PeachDecoySetting.svelte";\n').trimEnd() + "\n\n<PeachDecoySetting />\n");

  edit("src-tauri/tauri.conf.json", ["img-src 'self' data:", "img-src 'self' data: https://profile.sniffiesassets.com https://chat.sniffiesassets.com"]);
  edit("src-tauri/src/lib.rs", ["            peach_alerts::peach_pair_key,", `            peach_alerts::peach_pair_key,
            #[cfg(target_os = "ios")]
            peach_alerts::peach_sniffies_inbox,
            #[cfg(target_os = "ios")]
            peach_alerts::peach_sniffies_shared,
            #[cfg(target_os = "ios")]
            peach_alerts::peach_sniffies_profile,
            #[cfg(target_os = "ios")]
            peach_alerts::peach_plain_alerts,`]);

  edit("src/routes/(protected)/+layout.svelte",
    ['\timport { startOnlineHeartbeat }', '\timport PeachContactScreens from "#lib/components/peach/PeachContactScreens.svelte";\n\timport { startOnlineHeartbeat }'],
    ['\timport { startOnlineHeartbeat }', '\timport { sniffiesSnapshot } from "#lib/peach-sniffies-snapshot.svelte.ts";\n\timport { startOnlineHeartbeat }'],
    ["<RefreshAnnouncements />", "<RefreshAnnouncements />\n<PeachContactScreens />"],
    ['\t$effect(() => followSplitBar());', '\t$effect(() => followSplitBar());\n\t$effect(() => sniffiesSnapshot.follow());']);

  edit("src/lib/components/profile/ProfileItem.svelte",
    ["\t\t\tlink?: string;\n\t\t};", "\t\t\tlink?: string;\n\t\t\t/** Peach: drawn in place of the photo. It handles its own taps. */\n\t\t\tcustom?: import(\"svelte\").Snippet;\n\t\t\tplatformBadge?: import(\"svelte\").Snippet;\n\t\t};"],
    ["\t\t\t<UserAvatar\n\t\t\t\tmediaHash={avatar.mediaHash}\n\t\t\t\tclass=\"size-20 rounded-xl bg-neutral-700 *:rounded-xl\"\n\t\t\t/>", "\t\t\t{#if avatar.custom}{@render avatar.custom()}{:else}<UserAvatar\n\t\t\t\tmediaHash={avatar.mediaHash}\n\t\t\t\tclass=\"size-20 rounded-xl bg-neutral-700 *:rounded-xl\"\n\t\t\t/>{/if}"],
    ['\t\t\t/>{/if}', '\t\t\t/>{/if}\n\t\t\t{#if avatar.platformBadge}{@render avatar.platformBadge()}{/if}'],
    ["\t{#if avatar.link}\n", `\t{#if avatar.custom}
		<div role="gridcell" class="contents">
			{@render avatarNode()}
		</div>
		<div role="gridcell" class="contents">
			<a
				href={link}
				data-slot="profile-item-link"
				class="content gap-0.5 rounded-r-2xl p-4 ps-2"
				tabindex={linkTabindex}
			>
				{@render contentNode()}
			</a>
		</div>
	{:else if avatar.link}\n`]);

  edit(chat + "Conversation.svelte",
    ['\timport { firedByTouch }', '\timport PeachDecoyAvatar from "#lib/components/peach/PeachDecoyAvatar.svelte";\n\timport { sexualPositions } from "#lib/model/users/profiles.ts";\n\timport { decoys, grindrKey, sniffiesInbox, type Contact } from "#lib/peach-contacts.svelte.ts";\n\timport { profileMediaUrl } from "#lib/util/media.ts";\n\timport { formatDistance } from "#lib/util/units.ts";\n\timport { preferencesSnapshot } from "#lib/app-data/preferences.svelte.ts";\n\timport { firedByTouch }'],
    ["\tconst active = $derived(page.params", `\t// Only a one-to-one chat can have a decoy.
	const him = $derived(conversation.data.participants.length === 1 ? participant : undefined);
	const facts = $derived([
		him?.distanceMetres != null ? formatDistance(him.distanceMetres, preferencesSnapshot().units) : null,
		him?.position ? sexualPositions[him.position].toLowerCase() : null,
		(conversation.data.onlineUntil ?? him?.onlineUntil ?? 0) > Date.now() ? "now" : null,
	].filter((fact) => fact !== null).join(" · "));
	const who = $derived<Contact | null>(decoys.on && him ? {
		key: grindrKey(him.profileId), app: "G", profileId: String(him.profileId), conversationId,
		photo: him.primaryMediaHash ? profileMediaUrl({ mediaHash: him.primaryMediaHash, size: "thumb" }) : null,
		info: facts, last: previewText, inbox: conversations,
	} : null);

	const active = $derived(page.params`],
    ["{#snippet titleBadges()}\n", `{#snippet decoyFace()}
	{#if who}<PeachDecoyAvatar {who} />{/if}
{/snippet}
{#snippet grindrBadge()}<PeachPlatformBadge platform="grindr" />{/snippet}

{#snippet titleBadges()}
`],
    ["\t\t\toverlay: isSelected ? selectedOverlay : undefined,\n", "\t\t\toverlay: isSelected ? selectedOverlay : undefined,\n\t\t\tcustom: who ? decoyFace : undefined,\n\t\t\tplatformBadge: who ? undefined : grindrBadge,\n"],
    ["title={{ value: conversation.data.name, badge: titleBadges }}", "title={{ value: who ? decoys.name(who.key) : peachRow.title, badge: who ? undefined : titleBadges }}"],
    ['\t\t\t\t{#if draft !== ""}\n', '\t\t\t\t{#if who}\n\t\t\t\t\t<span class="font-normal text-muted-foreground italic">({who.info ? `G · ${who.info}` : "G"})</span>\n\t\t\t\t{:else if draft !== ""}\n'],
    // Where the chat stands: colored edge, a small label, and "You:" when you wrote last.
    ['\timport ProfileItem from "#lib/components/profile/ProfileItem.svelte";', '\timport PeachRowState from "#lib/components/peach/PeachRowState.svelte";\n\timport { replyChecks } from "#lib/peach-contacts.svelte.ts";\n\timport PeachPlatformBadge from "#lib/components/peach/PeachPlatformBadge.svelte";\n\timport { grindrDirection } from "#lib/peach-row-state.ts";\n\timport { fromGrindrConversation } from "#lib/peach-unified-inbox.ts";\n\timport ProfileItem from "#lib/components/profile/ProfileItem.svelte";'],
    ["\tconst isSelected = $derived(selection?.has(conversationId) ?? false);\n", `\tconst isSelected = $derived(selection?.has(conversationId) ?? false);
	const checked = $derived(replyChecks.results.get(conversationId));
	const cached = $derived(conversations.getCachedConversation(conversationId));
	const peachRow = $derived(fromGrindrConversation({
		conversationId,
		profileId: String(participant?.profileId ?? conversationId),
		displayName: conversation.data.name,
		unreadCount: conversation.data.unreadCount,
		timestampMs: conversation.data.lastActivityTimestamp,
		avatarUrl: participant?.primaryMediaHash ? profileMediaUrl({ mediaHash: participant.primaryMediaHash, size: "thumb" }) : null,
		isOnline: (conversation.data.onlineUntil ?? participant?.onlineUntil ?? 0) > Date.now(),
		isRightNow: conversation.data.rightNow !== "NOT_ACTIVE",
		lastSenderIsMe: grindrDirection({
			id: conversationId,
			activity: conversation.data.lastActivityTimestamp,
			participants: conversation.data.participants.map((one) => one.profileId),
		}, conversations.ourProfileId, checked, cached?.messages ?? []),
		lastReadTimestamp: conversation.data.participants.length === 1
			? Math.max(conversations.peachReadByThem(conversationId) ?? -Infinity, cached?.lastReadTimestamp ?? -Infinity, checked?.lastReadTimestamp ?? -Infinity) : null,
		previewText: previewText ?? "",
		isMediaPreview: preview !== null && preview !== undefined && !previewUserText,
	}));
`],
    ['<div role="row">\n\t\t{@render row()}', '<div role="row" data-peach-state={peachRow.state ?? undefined}>\n\t\t{@render row()}'],
    ['role="row"\n\t\t\tclass="rounded-2xl"', 'role="row"\n\t\t\tdata-peach-state={peachRow.state ?? undefined}\n\t\t\tclass="rounded-2xl"'],
    ['\t\t\t\t{#if conversation.data.unreadCount > 0}\n\t\t\t\t\t<Badge', '\t\t\t\t<PeachRowState state={peachRow.state} />\n\t\t\t\t{#if conversation.data.unreadCount > 0}\n\t\t\t\t\t<Badge'],
    ['\t\t\t\t{:else if previewText !== null}\n\t\t\t\t\t{previewText}', '\t\t\t\t{:else if previewText !== null}\n\t\t\t\t\t{#if peachRow.lastSenderIsMe}<span class="text-muted-foreground" translate="yes">You ↗ </span>{/if}{peachRow.previewText}']);

  edit(chat + "[conversationId]/conversation-nav-bar/ConversationNavBarProfile.svelte",
    ['\timport type { ConversationProfile }', '\timport { getConversations } from "#lib/chat/conversations-context.svelte.ts";\n\timport PeachDecoyAvatar from "#lib/components/peach/PeachDecoyAvatar.svelte";\n\timport { contacts, decoys, grindrKey, type Contact } from "#lib/peach-contacts.svelte.ts";\n\timport { formatDistance } from "#lib/util/units.ts";\n\timport { preferencesSnapshot } from "#lib/app-data/preferences.svelte.ts";\n\timport { profileMediaUrl } from "#lib/util/media.ts";\n\timport type { ConversationProfile }'],
    ["\tlet { profile }: { profile: ConversationProfile } = $props();\n", `\tlet { profile }: { profile: ConversationProfile } = $props();

	const inbox = getConversations();
	const who = $derived.by<Contact | null>(() => {
		if (!decoys.on) return null;
		const chat = inbox.entries.find(({ data }) => data.participants.length === 1 && data.participants[0]?.profileId === profile.profileId);
		return {
			key: grindrKey(profile.profileId), app: "G", profileId: String(profile.profileId),
			conversationId: chat?.data.conversationId ?? null,
			photo: profile.mediaHash ? profileMediaUrl({ mediaHash: profile.mediaHash, size: "thumb" }) : null,
			info: profile.distance === null ? "" : formatDistance(profile.distance, preferencesSnapshot().units),
			last: null, inbox,
		};
	});
	$effect(() => { if (who) decoys.meet([who.key]); });
`],
    ["<a\n\thref=\"/profile/{profile.profileId}\"", `{#if who}
	<div data-slot="open-peach-header-profile" class="flex h-full min-w-0 flex-1 items-center gap-4 ps-2 pe-4">
		<div class="size-avatar shrink-0"><PeachDecoyAvatar {who} /></div>
		<button type="button" class="flex min-w-0 flex-1 flex-col items-start text-start" onclick={() => (contacts.card = who)}>
			<span role="heading" aria-level={1} class="max-w-full truncate font-medium">{decoys.name(who.key)}</span>
			{#if who.info}<span class="max-w-full truncate text-sm text-muted-foreground italic">({who.info})</span>{/if}
		</button>
	</div>
{:else}
<a
	href="/profile/{profile.profileId}"`],
    ["\n</a>", "\n</a>\n{/if}"]);

  edit("src/lib/chat/conversations-state.svelte.ts",
    ['import { page } from "$app/state";', 'import { page } from "$app/state";\nimport { SvelteMap } from "svelte/reactivity";'],
    ['\tchatV1ConversationDeleteEventSchema,\n\tchatV1MessageSentEventSchema,', '\tchatV1ConversationDeleteEventSchema,\n\tchatV1ConversationReadEventSchema,\n\tchatV1MessageSentEventSchema,'],
    ['\t// eslint-disable-next-line svelte/prefer-svelte-reactivity -- read only by getCachedConversation(), never from a template or $derived\n\t#messageCache = new Map<string, CachedConversation>();', '\t#messageCache = new SvelteMap<string, CachedConversation>();\n\t#peachReceipts = new SvelteMap<string, number>();'],
    ['\t\tthis.#wsPromises.push(\n', `		this.#wsPromises.push(
			ws.on("chat.v1.conversation_read", chatV1ConversationReadEventSchema, ({ payload }) => {
				const { conversationId, profileId, timestamp } = payload;
				const people = this.#find(conversationId)?.data.participants;
				if (profileId === this.ourProfileId || people?.length !== 1 || people[0]?.profileId !== profileId) return;
				const prior = this.#peachReceipts.get(conversationId) ?? -1;
				if (timestamp > prior) this.#peachReceipts.set(conversationId, timestamp);
			}),
`],
    ['\tgetCachedConversation(id:', '\tpeachReadByThem(id: string): number | undefined {\n\t\treturn this.#peachReceipts.get(id);\n\t}\n\n\tgetCachedConversation(id:']);

  edit("src/lib/chat/conversations-context.svelte.ts",
    ['import { announceMessage }', 'import { decoys, grindrKey } from "#lib/peach-contacts.svelte.ts";\nimport { announceMessage }'],
    ["\t\t\t\tannounceMessage({ message, sender: conversation.data.name });", `\t\t\t\tconst people = conversation.data.participants;
				const key = decoys.on && people.length === 1 ? grindrKey(people[0]!.profileId) : null;
				if (key) decoys.meet([key]);
				const name = key ? decoys.name(key) : conversation.data.name;
				announceMessage({ message, sender: name });`],
    ["\t\t\t\t\t\tname: conversation.data.name,\n\t\t\t\t\t\tavatarMediaHash:\n\t\t\t\t\t\t\tconversation", "\t\t\t\t\t\tname,\n\t\t\t\t\t\tavatarMediaHash: key ? null :\n\t\t\t\t\t\t\tconversation"]);
  edit("src/lib/components/incoming-message-toast/IncomingMessageToast.svelte",
    ["\t\t\t{previewLabel(preview)}", '\t\t\t{decoys.on ? "New message" : previewLabel(preview)}'],
    ['\timport UserAvatar from', '\timport { decoys } from "#lib/peach-contacts.svelte.ts";\n\timport UserAvatar from']);

  edit(chat + "ConversationsList.svelte",
    ['\timport LazyConversation from "./LazyConversation.svelte";', '\timport { decoys, grindrKey, replyChecks, sniffiesInbox, sniffiesKey } from "#lib/peach-contacts.svelte.ts";\n\timport { mergeInbox } from "#lib/peach-sniffies-rows.ts";\n\timport SniffiesConversation from "./SniffiesConversation.svelte";\n\timport LazyConversation from "./LazyConversation.svelte";'],
    ["\t// Play goes through this list while the filter is on.", `\t// Filters only Grindr can answer leave the Sniffies chats out.
	const sniffiesRows = $derived.by(() => {
		if (sniffiesInbox.rows.length === 0) return [];
		const { favorites, unread, online, rightNow, distanceMetres, positions } = conversations.filters.value;
		if (favorites || online || rightNow || distanceMetres !== null || positions.length > 0) return [];
		return sniffiesInbox.rows.filter((row) => (!unread || row.unread > 0) && (!needsReply || row.mine === false));
	});
	const inboxItems = $derived(mergeInbox({
		entries: visibleEntries,
		rows: sniffiesRows,
		complete: conversations.nextPage === null,
		timeOf: (entry) => entry.data.lastActivityTimestamp,
		pinnedOf: (entry) => entry.data.pinned,
		keyOf: (entry) => entry.data.conversationId,
	}));
	$effect(() => sniffiesInbox.follow());
	$effect(() => {
		if (!covered) void sniffiesInbox.load();
	});
	$effect(() => {
		if (!decoys.on) return;
		decoys.meet([
			...conversations.entries.flatMap(({ data }) => (data.participants.length === 1 ? [grindrKey(data.participants[0]!.profileId)] : [])),
			...sniffiesInbox.rows.map((row) => sniffiesKey(row.profileId)),
		]);
	});
	// Play goes through this list while the filter is on.`],
    ["changed: (next) => { replyScan = next; },", "changed: (next) => { replyScan = next; replyChecks.results = next.results; },"],
    ["onrefresh={() => void conversations.refresh()}", "onrefresh={() => { void conversations.refresh(); void sniffiesInbox.load({ now: true }); }}"],
    ["\t\t\t\t\t\t{#each visibleEntries as conversation, i (conversation.data.conversationId)}\n", `\t\t\t\t\t\t{#each inboxItems as item (item.key)}
							{#if item.app === "S"}
								<div data-slot="conversation-row" data-open-peach-unread={item.row.unread > 0 ? "1" : undefined}>
									<SniffiesConversation row={item.row} dimmed={selecting} />
								</div>
							{:else}
							{@const conversation = item.entry}
							{@const i = item.index}\n`],
    ["\t\t\t\t\t\t\t\t\t\trequestDelete([conversationId])}\n\t\t\t\t\t\t\t\t/>\n\t\t\t\t\t\t\t</div>\n\t\t\t\t\t\t{/each}", "\t\t\t\t\t\t\t\t\t\trequestDelete([conversationId])}\n\t\t\t\t\t\t\t\t/>\n\t\t\t\t\t\t\t</div>\n\t\t\t\t\t\t\t{/if}\n\t\t\t\t\t\t{/each}"],
    ["\t\t\t\t\t{#if needsReply && replyScan.pending > 0}", `\t\t\t\t\t{#if sniffiesInbox.status === "login"}<p role="status" class="px-3 py-3 text-center text-sm text-muted-foreground">Sign in on the Sniffies tab to see those chats here.</p>
					{:else if sniffiesInbox.status === "failed"}<p role="status" class="px-3 py-3 text-center text-sm text-muted-foreground">Sniffies didn't answer. Pull down to try again.</p>{/if}
					{#if needsReply && replyScan.pending > 0}`],
    ["listEmpty={visibleEntries.length === 0}", "listEmpty={inboxItems.length === 0}"]);
  installRightNow(root, replaceOnce);
}

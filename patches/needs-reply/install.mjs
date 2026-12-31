import fs from "node:fs";
import path from "node:path";

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error("Needs Reply: unexpected upstream source: " + before);
  return source.replace(before, after);
}

export function patchFilters(source) {
  source = replaceOnce(source, '\t\tlocked = false,', '\t\tlocked = false,\n\t\tneedsReply = false,\n\t\tonNeedsReply,');
  source = replaceOnce(source, '\t\tlocked?: boolean;', '\t\tlocked?: boolean;\n\t\tneedsReply?: boolean;\n\t\tonNeedsReply: (value: boolean) => void;');
  source = replaceOnce(source, '\t\t"unread",', '\t\t"unread",\n\t\t"needsReply",');
  return replaceOnce(source,
    '\t\t\t<QuickFilterToggle\n\t\t\t\tbind:pressed={\n\t\t\t\t\t() => values.online, (online) => onchange({ online })',
    '\t\t\t<QuickFilterToggle\n\t\t\t\tbind:pressed={() => needsReply, onNeedsReply}\n\t\t\t\t{@attach chips.item("needsReply")}\n\t\t\t>Needs Reply</QuickFilterToggle>\n\t\t\t<QuickFilterToggle\n\t\t\t\tbind:pressed={\n\t\t\t\t\t() => values.online, (online) => onchange({ online })');
}

export function patchList(source) {
  source = replaceOnce(source, 'import { onDestroy, tick } from "svelte";', 'import { onDestroy, tick } from "svelte";\n\timport { getConversationMessages } from "#lib/api/messaging/messages.ts";\n\timport { emptyReplyScan, NeedsReplyIndex, type ReplyScanState } from "#lib/peach-needs-reply.ts";\n\timport { peachPlay } from "#lib/peach-play.svelte.ts";');
  source = replaceOnce(source,
    '\tconst conversations: ConversationsState = getConversations();',
    `\tconst conversations: ConversationsState = getConversations();
	let needsReply = $state(false);
	let replyScan = $state.raw<ReplyScanState>(emptyReplyScan());
	const replyIndex = new NeedsReplyIndex({
		cached: (id) => conversations.getCachedConversation(id)?.messages,
		read: (id) => getConversationMessages({ conversationId: id }),
		changed: (next) => { replyScan = next; },
	});
	onDestroy(() => replyIndex.dispose());
	$effect(() => {
		// Resolve recent rows sequentially. Needs Reply can also check older loaded pages.
		replyIndex.update(!covered || needsReply, conversations.ourProfileId, (needsReply ? conversations.entries : conversations.entries.slice(0, 30)).map(({ data }) => ({
			id: data.conversationId,
			activity: data.lastActivityTimestamp,
			participants: data.participants.map((participant) => participant.profileId),
		})));
	});
	const visibleEntries = $derived(needsReply ? conversations.entries.filter(({ data }) => {
		const result = replyScan.results.get(data.conversationId);
		return result?.activity === data.lastActivityTimestamp && result.direction === "incoming";
	}) : conversations.entries);
	// Play goes through this list while the filter is on.
	$effect(() => {
		peachPlay.owed = needsReply ? new Set(visibleEntries.map((entry) => entry.data.conversationId)) : null;
	});
	function setNeedsReply(value: boolean) {
		needsReply = value;
		if (value && conversations.filters.value.unread) conversations.setFilters({ unread: false });
	}`);
  const idMap = 'conversations.entries.map((entry) => entry.data.conversationId)';
  if (source.split(idMap).length !== 3) throw new Error("Needs Reply: unexpected list ID maps");
  source = source.replaceAll(idMap, 'visibleEntries.map((entry) => entry.data.conversationId)');
  source = replaceOnce(source, 'conversations.entries.filter((entry) =>', 'visibleEntries.filter((entry) =>');
  source = replaceOnce(source, 'const neighbor = conversations.entries.at(', 'const neighbor = visibleEntries.at(');
  source = replaceOnce(source, 'Math.min(firstDeleted, conversations.entries.length - 1)', 'Math.min(firstDeleted, visibleEntries.length - 1)');
  // Deletion focus uses the visible list.
  const map = 'conversations.entries.map(\n';
  if (source.split(map).length !== 2) throw new Error("Needs Reply: unexpected list-selection maps");
  source = source.replaceAll(map, 'visibleEntries.map(\n');
  source = replaceOnce(source, 'onchange={(values) => conversations.setFilters(values)}',
    'onchange={(values) => { if (values.unread) needsReply = false; conversations.setFilters(values); }}\n\t\t\t{needsReply}\n\t\t\tonNeedsReply={setNeedsReply}');
  source = replaceOnce(source, '{#each conversations.entries as conversation, i (conversation.data.conversationId)}',
    '{#each visibleEntries as conversation, i (conversation.data.conversationId)}');
  source = replaceOnce(source, '\t\t\t\t\t<ConversationsPagingTail',
    '\t\t\t\t\t{#if needsReply && replyScan.pending > 0}\n\t\t\t\t\t\t<p role="status" class="px-3 py-4 text-center text-sm text-muted-foreground">Checking who messaged last…</p>\n\t\t\t\t\t{:else if needsReply && replyScan.blocked}\n\t\t\t\t\t\t<p role="status" class="px-3 py-4 text-center text-sm text-muted-foreground">Could not check more chats. Turn Needs Reply off and on to retry.</p>\n\t\t\t\t\t{:else}\n\t\t\t\t\t\t{#if needsReply && replyScan.unknown > 0}<p role="status" class="px-3 py-2 text-center text-sm text-muted-foreground">Some chats could not be checked.</p>{/if}\n\t\t\t\t\t<ConversationsPagingTail');
  source = replaceOnce(source, 'listEmpty={conversations.entries.length === 0}\n\t\t\t\t\t\tfiltered={conversations.filters.filtered}\n\t\t\t\t\t/>',
    'listEmpty={visibleEntries.length === 0}\n\t\t\t\t\t\tfiltered={needsReply || conversations.filters.filtered}\n\t\t\t\t\t/>\n\t\t\t\t\t{/if}');
  return source;
}

export function installNeedsReply(root) {
  const dir = path.join(root, "src/routes/(protected)/chat");
  const filterFile = path.join(dir, "filters/ConversationsFilters.svelte");
  const listFile = path.join(dir, "ConversationsList.svelte");
  // Validate both exact source transformations before touching the checkout.
  const filter = patchFilters(fs.readFileSync(filterFile, "utf8"));
  const list = patchList(fs.readFileSync(listFile, "utf8"));
  fs.copyFileSync(new URL("./peach-needs-reply.ts", import.meta.url), path.join(root, "src/lib/peach-needs-reply.ts"));
  fs.writeFileSync(filterFile, filter);
  fs.writeFileSync(listFile, list);
}

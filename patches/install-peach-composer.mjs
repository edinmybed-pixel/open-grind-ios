// Peach composer overlay for Open Grind (Svelte 5 + Tauri).
// Usage: VITE_PEACH_ENDPOINT=https://YOUR_HOST/api/peach-ai-reply node patches/install-peach-composer.mjs /path/to/open-grind
// Endpoint defaults to the existing Peach service; GEN instructions and device token are entered in-app, never compiled into the app.
// No token or conversation data is written by this installer.
import fs from "node:fs";
import path from "node:path";
const root = path.resolve(process.argv[2] || ".");
const dir = path.join(root, "src/routes/(protected)/chat/[conversationId]/message-composer");
const composer = path.join(dir, "MessageComposer.svelte");
const conf = path.join(root, "src-tauri/tauri.conf.json");
const endpoint = new URL(process.env.VITE_PEACH_ENDPOINT || "https://peach-shadow-updates.vercel.app/api/peach-ai-reply");
if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== "/api/peach-ai-reply") throw new Error("Configure a valid HTTPS Peach endpoint.");
const original = fs.readFileSync(composer, "utf8");
const buttonPath = path.join(dir, "PeachComposerButton.svelte");
const clientPath = path.join(dir, "peach-reply.ts");
if (fs.existsSync(buttonPath) || fs.existsSync(clientPath)) throw new Error("Use an unmodified upstream checkout.");
function replaceOnce(s, before, after) {
  if (s.split(before).length !== 2) throw new Error("Unexpected upstream source: " + before);
  return s.replace(before, after);
}
const client = `
import type { ConversationState } from "../conversation-state.svelte";
export type Mode = "normal" | "gen" | "whore";
let sessionToken = "";
let genInstruction = "";
export function setGenInstruction(value: string) { genInstruction = value.trim().slice(0, 1200); }
export function setToken(value: string) { sessionToken = value.trim(); }
export function hasToken() { return Boolean(sessionToken); }
export function readThread(state: ConversationState) {
  return state.messages.filter(m => m.status === "sent" && !m.unsent)
    .slice(0, 30).reverse().map(m => {
      const text = m.type === "Text" && m.body && typeof m.body === "object" && "text" in m.body && typeof m.body.text === "string" ? m.body.text : "";
      return { direction: m.senderId === state.ourProfileId ? "outgoing" : "incoming",
        message_id: m.messageId, text: text.slice(0, 700),
        media_present: ["Image","ExpiringImage","Video","NonExpiringVideo","PrivateVideo","Audio","Album","ExpiringAlbum","ExpiringAlbumV2","Gaymoji","Giphy"].includes(m.type) };
    });
}
export function snapshot(state: ConversationState) {
  return JSON.stringify([state.conversationId, state.profile?.profileId, state.loading, state.messages.map(m => [m.messageId, m.status, m.unsent, m.timestamp]), readThread(state)]);
}
export async function requestReply(state: ConversationState, mode: Mode, signal: AbortSignal) {
  const endpoint = new URL(${JSON.stringify(endpoint.href)});
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== "/api/peach-ai-reply") throw new Error("Peach endpoint is not configured.");
  if (!sessionToken) throw new Error("Connect a Peach device token first.");
  if (state.loading || !state.profile) throw new Error("Wait for this conversation to load.");
  const messages = readThread(state);
  if (!messages.length) throw new Error("No loaded messages.");
  if (messages.at(-1)?.media_present || !messages.at(-1)?.text) throw new Error("The latest message is not supported text.");
  const instruction = mode === "gen" ? genInstruction : "";
  if (mode === "gen" && !instruction) throw new Error("Enter your GEN instructions in Peach setup.");
  const response = await fetch(endpoint.href, {
    method: "POST", signal, redirect: "error", credentials: "omit", cache: "no-store",
    headers: { Authorization: "Bearer " + sessionToken, "Content-Type": "application/json", "X-Peach-Client": "open-grind" },
    body: JSON.stringify({ source: "manual", reason: "menu_regen",
      profile_id: "grindr:" + String(state.profile.profileId), profile_context_fresh: false,
      messages, whore_mode: mode === "whore", instruction, can_ask_ed: false })
  });
  if (!response.ok) throw new Error("Peach request failed (" + response.status + ").");
  const data = await response.json();
  if (data.ok !== true) throw new Error("Peach did not return a valid response.");
  if (data.decision !== "reply" || typeof data.reply !== "string" || !data.reply.trim()) return null;
  return data.reply.trim();
}
`;
const button = `<script lang="ts">
  import { onDestroy } from "svelte";
  import { holdsFieldFocus } from "#lib/components/shared/holds-field-focus";
  import { getConversationState } from "../conversation-state.svelte";
  import { hasToken, setToken, setGenInstruction, snapshot, requestReply, type Mode } from "./peach-reply";
  let { disabled, empty, draft, onDraft }: { disabled: boolean; empty: boolean; draft: string; onDraft: (text: string) => void } = $props();
  const getState = getConversationState();
  let mode: Mode = $state("normal");
  const colors = {normal:"#FFA38E",gen:"#55CE87",whore:"#FF454F"};
  let start: { id:number; x:number; y:number } | null = null;
  let swiped = false;
  let busy = $state(false);
  let setup = $state(false);
  let token = $state("");
  let genText = $state("");
  let message = $state("");
  let pending: AbortController | null = null;
  onDestroy(() => pending?.abort());
  function choose(next: Mode) { pending?.abort(); mode = mode === next ? "normal" : next; message = ""; }
  async function generate() {
    if (disabled || busy) return;
    if (!hasToken() || (mode === "gen" && !genText.trim())) { setup = true; return; }
    const state = getState();
    const anchor = snapshot(state);
    const oldDraft = draft;
    const selected = mode;
    if (oldDraft.trim() && !window.confirm("Replace your existing draft with a Peach suggestion?")) return;
    const controller = new AbortController();
    pending = controller;
    busy = true;
    message = "";
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const reply = await requestReply(state, selected, controller.signal);
      if (controller.signal.aborted || anchor !== snapshot(getState()) || mode !== selected || draft !== oldDraft) return;
      if (reply) onDraft(reply);
      else message = "No reply suggested.";
    } catch (e) {
      if (!controller.signal.aborted) message = e instanceof Error ? e.message : "Peach request failed.";
      else if (pending === controller && mode === selected) message = "Request cancelled or timed out.";
    } finally {
      clearTimeout(timeout);
      if (pending === controller) { pending = null; busy = false; }
    }
  }
</script>
<button type="button" data-slot="peach-composer-trigger" data-mode={mode}
  aria-label={"Peach " + mode + ". Tap to draft; swipe up for GEN, down for Whore. Repeat swipe to reset."}
  aria-busy={busy}
  class={["focus-ring-icon absolute bottom-0 z-10 flex size-11 touch-none items-center justify-center rounded-full disabled:pointer-events-none disabled:opacity-50", empty ? "inset-e-[72px]" : "inset-e-[36px]"]}
  {disabled} {@attach holdsFieldFocus}
  onpointerdown={(e) => { if (!e.isPrimary || e.button !== 0) return; swiped=false; start={id:e.pointerId,x:e.clientX,y:e.clientY}; e.currentTarget.setPointerCapture(e.pointerId); }}
  onpointerup={(e) => { if(start?.id!==e.pointerId) return; const dy=e.clientY-start.y,dx=e.clientX-start.x; start=null; if(Math.abs(dy)>=18&&Math.abs(dy)>Math.abs(dx)){swiped=true;choose(dy<0?"gen":"whore");} }}
  onpointercancel={() => {start=null;swiped=false;}}
  onclick={() => {if(swiped){swiped=false;return;} void generate();}}
  onkeydown={(e)=>{if(e.key==="ArrowUp"||e.key==="ArrowDown"){e.preventDefault();choose(e.key==="ArrowUp"?"gen":"whore");}}}>
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="26" height="26" aria-hidden="true">
    <g fill="none" stroke={colors[mode]} stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M23 15 C12 9 5 18 7 29 C9 38 16 42 24 42 C34 42 41 34 41 25 C41 16 33 11 23 15Z"/>
      <path d="M23 15 C29 22 29 31 24 36"/>
      <path d="M23 12 Q18 3 10 6 Q13 14 23 12Z"/>
      <path d="M23 12 Q25 6 29 4"/>
    </g><path fill="#FFC629" d="M40 1 Q41 7 47 8 Q41 9 40 15 Q39 9 33 8 Q39 7 40 1Z"/>
  </svg>
</button>
{#if setup}
  <div class="absolute bottom-full right-0 z-30 max-w-full rounded-lg bg-popover p-3 shadow-lg">
    <p>Peach sends the last 30 loaded messages to your configured AI service only when you tap the icon. No photos or media URLs are sent.</p>
    <label>Peach device token <input type="password" autocomplete="off" bind:value={token} class="w-full rounded bg-input p-2" /></label>
    <label>GEN instructions (optional) <textarea bind:value={genText} class="w-full rounded bg-input p-2"></textarea></label>
    <button type="button" onclick={()=>{if(token.trim()) setToken(token);setGenInstruction(genText);token="";setup=false;}}>Connect for this session</button>
    <button type="button" onclick={()=>{token="";setup=false;}}>Cancel</button>
  </div>
{/if}
{#if message}
  <div role="status" class="absolute bottom-full right-0 z-30 rounded bg-popover p-2">{message}<button type="button" onclick={()=>message=""}>Dismiss</button></div>
{/if}
`;
let modified = replaceOnce(original, 'import ComposerSubmitButton from "./ComposerSubmitButton.svelte";', 'import ComposerSubmitButton from "./ComposerSubmitButton.svelte";\n\timport PeachComposerButton from "./PeachComposerButton.svelte";');
// Upstream may switch physical padding classes to logical classes or
// use a dynamic padding expression. Scope the adjustment to MessageTextInput.
const inputTag = /<MessageTextInput\b(?:(?!\/>)[\s\S])*?\/>/g;
const matches = [...modified.matchAll(inputTag)];
if (matches.length !== 1) throw new Error("Expected exactly one MessageTextInput, found " + matches.length);
const input = matches[0][0];
const padding = /\bpadding\s*=\s*(?:"[^"]*"|'[^']*'|\{[^{}]*\})/;
const adjusted = padding.test(input)
  ? input.replace(padding, 'padding={textContent === "" ? "pe-29 ps-10" : "pe-20 ps-10"}')
  : '<div style:padding-inline-end={textContent === "" ? "4.5rem" : "2.25rem"}>\n' + input + '\n</div>';
modified = replaceOnce(modified, input, adjusted);
console.log("Peach composer spacing: " + (padding.test(input) ? "updated input padding" : "reserved space in wrapper"));
modified = replaceOnce(modified, '\t\t<ComposerVoiceMessage\n', '\t\t<div class={fadedWhileRecording} inert={recording}>\n\t\t\t<PeachComposerButton disabled={disabled || recording || leaving} empty={textContent === ""} draft={textContent} onDraft={takeTypedText} />\n\t\t</div>\n\t\t<ComposerVoiceMessage\n');
const raw = fs.readFileSync(conf, "utf8");
const config = JSON.parse(raw);
const csp = config.app.security.csp;
if (typeof csp !== "string" || !/connect-src [^;]+;/.test(csp)) throw new Error("Unexpected CSP");
config.app.security.csp = csp.replace(/connect-src ([^;]+);/, (_, sources) => "connect-src " + sources + (sources.split(" ").includes(endpoint.origin) ? "" : " " + endpoint.origin) + ";");
fs.writeFileSync(buttonPath, button);
fs.writeFileSync(clientPath, client);
fs.writeFileSync(composer, modified);
fs.writeFileSync(conf, JSON.stringify(config,null,"\t")+"\n");

// Bulk album share is explicitly initiated and confirmed by the user.
const albumsTab = path.join(dir, "attachments/albums/ComposerAlbumsTab.svelte");
let albumSource = fs.readFileSync(albumsTab, "utf8");
const bulkLogic = `
	let bulkBusy = $state(false);
	let bulkMessage = $state("");
	let bulkCancelled = false;
	onDestroy(() => { bulkCancelled = true; });
	const remainingCandidates = $derived((albums ?? []).filter(album =>
		album.isShareable && profileId !== null &&
		shareActions.isResolved(album.albumId) && !isShared(album.albumId) &&
		!conversationState.messages.some(message =>
			message.senderId === conversationState.ourProfileId &&
			(message.type === "Album" || message.type === "ExpiringAlbum" || message.type === "ExpiringAlbumV2") &&
			message.body?.albumId === album.albumId)
	));
	async function shareRemaining() {
		const state = conversationState;
		const target = profileId;
		if (bulkBusy || locked || selected.size || target === null || !remainingCandidates.length) return;
		bulkBusy = true;
		bulkMessage = "Checking album shares and chat history...";
		const stillHere = () => !bulkCancelled && !state.destroyed && conversationState === state && profileId === target;
		const history = new Set<number>();
		const collect = (messages: typeof state.messages | Awaited<ReturnType<typeof getConversation>>["messages"]) => {
			for (const message of messages) {
				if (message.senderId !== state.ourProfileId) continue;
				if (message.type === "Album" || message.type === "ExpiringAlbum" || message.type === "ExpiringAlbumV2") {
					if (message.body && typeof message.body.albumId === "number") history.add(message.body.albumId);
				}
			}
		};
		let sent = 0;
		let skipped = 0;
		try {
			const candidates = [...remainingCandidates];
			collect(state.messages);
			// Read every available page. Never assume partial history is complete.
			let cursor = state.pageKey;
			const cursors = new Set<string>();
			while (cursor !== null) {
				if (!stillHere()) return;
				if (cursors.has(cursor) || cursors.size >= 100) throw new Error("Could not verify the entire available history.");
				cursors.add(cursor);
				const page = await getConversation({ conversationId: state.conversationId, pageKey: cursor });
				collect(page.messages);
				cursor = page.pageKey;
			}
			const review: MyAlbum[] = [];
			for (const album of candidates) {
				if (!stillHere()) return;
				if (history.has(album.albumId)) continue;
				try {
					const { profileIds } = await getAlbumShares(album.albumId);
					if (stillHere() && !profileIds.includes(target)) review.push(album);
				} catch { skipped++; }
			}
			if (!stillHere()) return;
			if (!review.length) { bulkMessage = "No verified remaining albums." + (skipped ? " Some lookups failed." : ""); return; }
			const names = review.map(album => "• " + (album.albumName || "Unnamed album")).join("\\n");
			if (!window.confirm("Share " + review.length + " album(s) with this chat?\\n\\n" + names + "\\n\\nAlready shared and unavailable albums are skipped. Deleted history cannot be checked.")) {
				bulkMessage = "Cancelled."; return;
			}
			for (const album of review) {
				if (!stillHere()) return;
				try {
					collect(state.messages);
					if (history.has(album.albumId)) { skipped++; continue; }
					const { profileIds } = await getAlbumShares(album.albumId);
					if (!stillHere()) return;
					if (profileIds.includes(target)) { skipped++; continue; }
					await shareActions.update({ albumId: album.albumId, profileId: target, shared: true });
					history.add(album.albumId);
					sent++;
				} catch {
					// An uncertain or failed request must not be retried automatically.
					skipped++;
					break;
				}
			}
			if (stillHere()) bulkMessage = "Shared " + sent + " album(s)." + (skipped ? " " + skipped + " skipped or uncertain; review before retrying." : "") + (sent + skipped < review.length ? " Stopped before completing the batch." : "");
		} catch {
			if (stillHere()) bulkMessage = "Could not verify album history. Nothing else was shared.";
		} finally {
			bulkBusy = false;
		}
	}
`;
albumSource = replaceOnce(albumSource, 'import { getMyAlbums } from "#lib/api/messaging/albums.ts";', 'import { onDestroy } from "svelte";\n\timport { getMyAlbums, getAlbumShares } from "#lib/api/messaging/albums.ts";\n\timport { getConversation } from "../../../messages";');
albumSource = replaceOnce(albumSource, 'const locked = $derived(pendingUnshares > 0);', 'const locked = $derived(pendingUnshares > 0 || bulkBusy);');
albumSource = replaceOnce(albumSource, '\n</script>\n\n<MediaGrid', bulkLogic + '\n</script>\n\n<div class="px-3 py-2">\n\t<button type="button" data-slot="peach-share-remaining" class="w-full rounded-full bg-[#FFA38E] px-4 py-3 font-semibold text-black disabled:opacity-40" disabled={locked || selected.size > 0 || profileId === null || remainingCandidates.length === 0} onclick={() => void shareRemaining()}>{bulkBusy ? "Checking or sharing..." : "Share remaining (" + remainingCandidates.length + ")"}</button>\n\t<p class="mt-1 text-center text-xs text-muted-foreground">Review before sharing. Skips albums already shared.</p>\n\t{#if bulkMessage}<p role="status" class="mt-2 text-center text-sm">{bulkMessage}</p>{/if}\n</div>\n\n<MediaGrid');
fs.writeFileSync(albumsTab, albumSource);
console.log("Peach bulk album review installed.");

console.log("Peach overlay installed. Run the upstream typecheck and build before installing on a device.");

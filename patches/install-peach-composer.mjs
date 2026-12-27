// Peach composer overlay for Open Grind (Svelte 5 + Tauri).
// Usage: VITE_PEACH_ENDPOINT=https://YOUR_HOST/api/peach-ai-reply node patches/install-peach-composer.mjs /path/to/open-grind
// Endpoint defaults to the existing Peach service; GEN instructions and device token are entered in-app, never compiled into the app.
// No token or conversation data is written by this installer.
import fs from "node:fs";
import path from "node:path";
import { installNeedsReply } from "./needs-reply/install.mjs";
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
  const latest = messages.at(-1);
  if (!latest?.text && !latest?.media_present) throw new Error("The latest message has no supported content.");
  const instruction = mode === "gen" ? genInstruction : "";
  if (mode === "gen" && !instruction) throw new Error("Enter your GEN instructions in Peach setup.");
  const response = await fetch(endpoint.href, {
    method: "POST", signal, redirect: "error", credentials: "omit", cache: "no-store",
    headers: { Authorization: "Bearer " + sessionToken, "Content-Type": "application/json", "X-Peach-Client": "open-grind" },
    body: JSON.stringify({ source: "manual", reason: "menu_regen",
      profile_id: "grindr:" + String(state.profile.profileId), profile_context_fresh: false,
      messages, whore_mode: mode === "whore", instruction: latest?.media_present && !latest.text ? [instruction, "The newest message is media you cannot see. If he sent it, reply to what he said or asked in the messages right before it, or move the chat forward; never just confirm receipt (no got it). If Ed sent it, suggest a follow-up only when appropriate. Never describe or claim to have seen it."].filter(Boolean).join(" ").slice(0, 1200) : instruction, telemetry: { reason: "menu_regen", flow: "open-grind", mode }, can_ask_ed: false })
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
  class={["focus-ring-icon absolute bottom-0 z-10 flex size-11 touch-none items-center justify-center rounded-full disabled:pointer-events-none disabled:opacity-50", empty ? "inset-e-0" : "inset-e-[36px]"]}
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
  ? input.replace(padding, 'padding="pe-20 ps-10"')
  : '<div style:padding-inline-end={"2.25rem"}>\n' + input + '\n</div>';
modified = replaceOnce(modified, input, adjusted);
console.log("Peach composer spacing: " + (padding.test(input) ? "updated input padding" : "reserved space in wrapper"));
modified = replaceOnce(modified, '\t\t<ComposerVoiceMessage\n', '\t\t<div class={fadedWhileRecording} inert={recording}>\n\t\t\t<PeachComposerButton disabled={disabled || recording || leaving} empty={textContent === ""} draft={textContent} onDraft={takeTypedText} />\n\t\t</div>\n\t\t<ComposerVoiceMessage\n');
// Remove the microphone offer while retaining the upstream send button for typed drafts.
modified = replaceOnce(modified, 'offered={textContent === ""}', 'offered={false}');
modified = replaceOnce(modified, '<ComposerSubmitButton />', '{#if textContent.trim() !== ""}<ComposerSubmitButton />{/if}');
const raw = fs.readFileSync(conf, "utf8");
const config = JSON.parse(raw);
const csp = config.app.security.csp;
if (typeof csp !== "string" || !/connect-src [^;]+;/.test(csp)) throw new Error("Unexpected CSP");
config.app.security.csp = csp.replace(/connect-src ([^;]+);/, (_, sources) => "connect-src " + sources + (sources.split(" ").includes(endpoint.origin) ? "" : " " + endpoint.origin) + ";");
fs.writeFileSync(buttonPath, button);
fs.writeFileSync(clientPath, client);
fs.writeFileSync(composer, modified);
fs.writeFileSync(conf, JSON.stringify(config,null,"\t")+"\n");

// Bulk album share: one explicit tap from the user sends them.
const albumsTab = path.join(dir, "attachments/albums/ComposerAlbumsTab.svelte");
let albumSource = fs.readFileSync(albumsTab, "utf8");
const bulkLogic = `
	let bulkBusy = $state(false);
	let bulkMessage = $state("");
	let bulkCancelled = false;
	let bulkStopped = $state(false);
	onDestroy(() => { bulkCancelled = true; });
	const remainingCandidates = $derived((albums ?? []).filter(album =>
		album.isShareable && profileId !== null &&
		shareActions.isResolved(album.albumId) && !isShared(album.albumId) &&
		!conversationState.messages.some(message =>
			message.senderId === conversationState.ourProfileId &&
			(message.type === "Album" || message.type === "ExpiringAlbum" || message.type === "ExpiringAlbumV2") &&
			message.body?.albumId === album.albumId)
	));
	// One tap checks each album and sends it. A second "are you sure" tap read as a send that didn't work.
	async function shareRemaining() {
		const state = conversationState;
		const target = profileId;
		if (bulkBusy || locked || selected.size || target === null || !remainingCandidates.length) return;
		bulkBusy = true;
		bulkStopped = false;
		bulkMessage = "Checking what he already has...";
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
		let failed = 0;
		let failedInARow = 0;
		try {
			const candidates = [...remainingCandidates];
			collect(state.messages);
			// Older history is a bonus check. getAlbumShares() below is what decides if an album is already
			// shared, so a failed or very long history doesn't block the send.
			let cursor = state.pageKey;
			const cursors = new Set<string>();
			try {
				while (cursor !== null && !cursors.has(cursor) && cursors.size < 10) {
					if (!stillHere() || bulkStopped) break;
					cursors.add(cursor);
					const page = await getConversation({ conversationId: state.conversationId, pageKey: cursor });
					collect(page.messages);
					cursor = page.pageKey;
				}
			} catch (err) { console.error(err); }
			for (const album of candidates) {
				if (!stillHere()) return;
				if (bulkStopped) break;
				if (history.has(album.albumId)) { skipped++; continue; }
				try {
					bulkMessage = "Sending " + (sent + skipped + failed + 1) + " of " + candidates.length + "...";
					const { profileIds } = await getAlbumShares(album.albumId);
					if (!stillHere()) return;
					if (bulkStopped) break;
					if (profileIds.includes(target)) { skipped++; continue; }
					await shareActions.update({ albumId: album.albumId, profileId: target, shared: true });
					sent++;
					failedInARow = 0;
				} catch (err) {
					// Never retry a failed share. One bad album doesn't stop the rest; two in a row does.
					console.error(err);
					failed++;
					failedInARow++;
					if (failedInARow === 2) break;
				}
			}
			if (stillHere()) bulkMessage = (bulkStopped ? "Stopped. " : "") + "Sent " + sent + " of " + candidates.length + "." + (skipped ? " He already had " + skipped + "." : "") + (failed ? " " + failed + " failed." : "");
		} finally {
			bulkBusy = false;
		}
	}
`;
albumSource = replaceOnce(albumSource, 'import { getMyAlbums } from "#lib/api/messaging/albums.ts";', 'import { onDestroy } from "svelte";\n\timport { getMyAlbums, getAlbumShares } from "#lib/api/messaging/albums.ts";\n\timport { getConversation } from "../../../messages";');
albumSource = replaceOnce(albumSource, 'const locked = $derived(pendingUnshares > 0);', 'const locked = $derived(pendingUnshares > 0 || bulkBusy);');
albumSource = replaceOnce(albumSource, '\n</script>\n\n<MediaGrid', bulkLogic + '\n</script>\n\n<div class="px-3 py-2">\n\t<button type="button" data-slot="peach-share-remaining" class="w-full rounded-full bg-[#FFA38E] px-4 py-3 font-semibold text-black disabled:opacity-40" disabled={locked || selected.size > 0 || profileId === null || remainingCandidates.length === 0} onclick={() => void shareRemaining()}>{bulkBusy ? "Sending..." : "Send all albums (" + remainingCandidates.length + ")"}</button>\n\t{#if bulkBusy}<button type="button" class="mt-1 min-h-11 w-full text-sm text-muted-foreground" disabled={bulkStopped} onclick={() => { bulkStopped = true; }}>{bulkStopped ? "Stopping..." : "Stop"}</button>{/if}\n\t{#if bulkMessage}<p role="status" class="mt-2 text-center text-sm">{bulkMessage}</p>{/if}\n</div>\n\n<MediaGrid');
fs.writeFileSync(albumsTab, albumSource);
console.log("Peach bulk album review installed.");

console.log("Peach overlay installed. Run the upstream typecheck and build before installing on a device.");


// Persistent Peach settings: native keyring, never browser storage.
function peachPatch(relative, before, after) {
  const file = path.join(root, relative);
  fs.writeFileSync(file, replaceOnce(fs.readFileSync(file, "utf8"), before, after));
}
for (const [relative,before,after] of [["src-tauri/src/storage/mod.rs","const ACCOUNTS: [&str; 4] = [","const ACCOUNTS: [&str; 5] = [\n\tPEACH_SETTINGS_ACCOUNT,"],["src-tauri/src/lib.rs","            storage::storage_backend,","            storage::storage_backend,\n            storage::peach_settings_load,\n            storage::peach_settings_save,\n            storage::peach_settings_clear,"],["src/lib/components/shared/SubpageScreen.svelte","title: PlainMessageKey;","title?: PlainMessageKey;\n\t\ttitleText?: string;"],["src/lib/components/shared/SubpageScreen.svelte","const title = $derived(current.title === undefined ? \"\" : t(current.title));","const title = $derived(current.titleText ?? (current.title === undefined ? \"\" : t(current.title)));"],["src/lib/components/shared/SubpageScreen.svelte","{#if current.title !== undefined}","{#if current.title !== undefined || current.titleText !== undefined}"],["src/routes/(protected)/(navbar)/settings/(subpage)/subpage-routes.ts","export const settingsSubpages: Readonly<Record<string, SubpageRoute>> = {","export const settingsSubpages: Readonly<Record<string, SubpageRoute>> = {\n\t[`${base}/peach`]: { titleText: \"Peach\", back: \"/settings\" },"],["src/routes/(protected)/(navbar)/settings/(me)/+page.svelte","import AppSettingsLink from \"./AppSettingsLink.svelte\";","import AppSettingsLink from \"./AppSettingsLink.svelte\";\n\timport PeachSettingsLink from \"./PeachSettingsLink.svelte\";"],["src/routes/(protected)/(navbar)/settings/(me)/+page.svelte","\t\t\"app\",","\t\t\"app\",\n\t\t\"peach\","],["src/routes/(protected)/(navbar)/settings/(me)/+page.svelte","<AppSettingsLink {@attach links.item(\"app\")} />","<AppSettingsLink {@attach links.item(\"app\")} />\n\t\t\t\t<PeachSettingsLink {@attach links.item(\"peach\")} />"]]) peachPatch(relative,before,after);
fs.appendFileSync(path.join(root,"src-tauri/src/storage/mod.rs"),"\nconst PEACH_SETTINGS_ACCOUNT: &str = \"peach-settings-v1\";\n\n#[derive(serde::Serialize, serde::Deserialize)]\n#[serde(rename_all = \"camelCase\")]\npub struct PeachSettings {\n    token: String,\n    gen_instruction: String,\n}\n\nfn peach_entry(backend: &StorageBackend) -> Result<Entry, String> {\n    if *backend != StorageBackend::Keyring || cfg!(demo) {\n        return Err(\"Secure Peach storage is unavailable on this device.\".into());\n    }\n    entry(PEACH_SETTINGS_ACCOUNT).map_err(|_| \"Could not open secure Peach storage.\".into())\n}\n\n#[tauri::command]\npub fn peach_settings_load(backend: tauri::State<'_, StorageBackend>) -> Result<Option<PeachSettings>, String> {\n    let e = peach_entry(&*backend)?;\n    match e.get_secret() {\n        Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|_| \"Could not read saved Peach settings.\".into()),\n        Err(keyring_core::Error::NoEntry) => Ok(None),\n        Err(_) => Err(\"Could not read secure Peach storage.\".into()),\n    }\n}\n\n#[tauri::command]\npub fn peach_settings_save(backend: tauri::State<'_, StorageBackend>, settings: PeachSettings) -> Result<(), String> {\n    let suffix = settings.token.strip_prefix(\"peach_dev_\").unwrap_or(\"\");\n    if suffix.len() < 20 || suffix.len() > 256 || !suffix.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') || settings.gen_instruction.chars().count() > 1200 {\n        return Err(\"Invalid Peach settings.\".into());\n    }\n    let bytes = serde_json::to_vec(&settings).map_err(|_| \"Could not encode Peach settings.\".to_owned())?;\n    peach_entry(&*backend)?.set_secret(&bytes).map_err(|_| \"Could not save secure Peach settings.\".into())\n}\n\n#[tauri::command]\npub fn peach_settings_clear(backend: tauri::State<'_, StorageBackend>) -> Result<(), String> {\n    match peach_entry(&*backend)?.delete_credential() {\n        Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),\n        Err(_) => Err(\"Could not remove saved Peach settings.\".into()),\n    }\n}\n");
fs.writeFileSync(path.join(root,"src/lib/peach-settings.ts"),"import { invoke } from \"@tauri-apps/api/core\";\n\nexport type PeachConfig = { token: string; genInstruction: string };\nlet sessionConfig: PeachConfig | null = null;\n\nexport async function loadPeachSettings(): Promise<{ config: PeachConfig | null; remember: boolean }> {\n    if (sessionConfig) return { config: sessionConfig, remember: false };\n    return { config: await invoke<PeachConfig | null>(\"peach_settings_load\"), remember: true };\n}\n\nexport async function savePeachSettings(token: string, genInstruction: string, remember: boolean) {\n    token = token.trim();\n    if (!/^peach_dev_[A-Za-z0-9_-]{20,256}$/.test(token)) throw new Error(\"Enter a valid Peach device token.\");\n    const config = { token, genInstruction: genInstruction.trim().slice(0, 1200) };\n    if (remember) {\n        await invoke(\"peach_settings_save\", { settings: config });\n        sessionConfig = null;\n    } else {\n        await invoke(\"peach_settings_clear\");\n        sessionConfig = config;\n    }\n}\n\nexport async function disconnectPeach() {\n    await invoke(\"peach_settings_clear\");\n    sessionConfig = null;\n}\n");
const peachSettingsDir=path.join(root,"src/routes/(protected)/(navbar)/settings/(subpage)/peach");
fs.mkdirSync(peachSettingsDir,{recursive:true});
fs.writeFileSync(path.join(peachSettingsDir,"+page.svelte"),"<script lang=\"ts\">\n    import { onMount } from \"svelte\";\n    import { loadPeachSettings, savePeachSettings, disconnectPeach, type PeachConfig } from \"#lib/peach-settings\";\n    let existing: PeachConfig | null = null;\n    let connected = $state(false);\n    let token = $state(\"\");\n    let genText = $state(\"\");\n    let remember = $state(true);\n    let busy = $state(true);\n    let status = $state(\"\");\n    let failed = $state(false);\n\n    onMount(() => {\n        void (async () => {\n            try {\n                const saved = await loadPeachSettings();\n                existing = saved.config;\n                connected = Boolean(existing);\n                genText = existing?.genInstruction ?? \"\";\n                remember = saved.remember;\n            } catch (e) {\n                status = String(e); failed = true;\n            } finally { busy = false; }\n        })();\n    });\n\n    async function save() {\n        if (busy) return;\n        const value = token.trim() || existing?.token || \"\";\n        busy = true; status = \"\"; failed = false;\n        try {\n            await savePeachSettings(value, genText, remember);\n            existing = { token: value, genInstruction: genText.trim().slice(0, 1200) };\n            token = \"\"; connected = true;\n            status = remember ? \"Peach saved securely on this device.\" : \"Peach connected for this session.\";\n        } catch (e) { failed = true; status = String(e); }\n        finally { busy = false; }\n    }\n\n    async function disconnect() {\n        if (busy) return;\n        busy = true; status = \"\"; failed = false;\n        try {\n            await disconnectPeach();\n            existing = null; connected = false; token = \"\"; genText = \"\";\n            status = \"Peach disconnected on this device.\";\n        } catch (e) { failed = true; status = String(e); }\n        finally { busy = false; }\n    }\n</script>\n\n<section data-slot=\"peach-settings-page\" class=\"flex w-full flex-col gap-4 rounded-xl border p-4\">\n    <div class=\"flex items-center gap-3\">\n        <span class=\"text-xl font-semibold\">Peach</span>\n        <span class=\"text-sm text-muted-foreground\">{connected ? (remember ? \"Saved\" : \"Session only\") : \"Not connected\"}</span>\n    </div>\n    <p class=\"text-sm text-muted-foreground\">Peach sends up to 30 loaded chat messages only when you tap the Peach icon. It drafts a reply; you decide whether to send it. No photos or media URLs are sent.</p>\n    <label class=\"flex flex-col gap-2 font-medium\">Device token\n        <input type=\"password\" autocomplete=\"off\" autocapitalize=\"none\" spellcheck={false} bind:value={token} placeholder={connected ? \"Saved token — leave blank to keep\" : \"peach_dev_...\"} disabled={busy} class=\"w-full rounded-lg border bg-input p-3 font-normal\" />\n    </label>\n    <label class=\"flex flex-col gap-2 font-medium\">GEN instructions\n        <textarea bind:value={genText} maxlength={1200} disabled={busy} rows={5} placeholder=\"Optional custom instructions\" class=\"w-full rounded-lg border bg-input p-3 font-normal\"></textarea>\n    </label>\n    <label class=\"flex items-center justify-between gap-3 rounded-lg border p-3\">\n        <span>Remember connection <span class=\"block text-xs text-muted-foreground\">Keep credentials in secure native storage across app launches.</span></span>\n        <input type=\"checkbox\" bind:checked={remember} disabled={busy} class=\"size-5 accent-[#FFA38E]\" />\n    </label>\n    <button type=\"button\" onclick={() => void save()} disabled={busy || (!token.trim() && !connected)} class=\"rounded-full bg-[#FFA38E] px-4 py-3 font-semibold text-black disabled:opacity-40\">Save Peach settings</button>\n    {#if connected}\n        <button type=\"button\" onclick={() => void disconnect()} disabled={busy} class=\"rounded-lg border px-4 py-3 text-red-500 disabled:opacity-40\">Disconnect Peach</button>\n    {/if}\n    {#if status}<p role=\"status\" class={failed ? \"text-sm text-red-500\" : \"text-sm text-muted-foreground\"}>{status}</p>{/if}\n</section>\n");
fs.writeFileSync(path.join(root,"src/routes/(protected)/(navbar)/settings/(me)/PeachSettingsLink.svelte"),"<script lang=\"ts\">\n    import CaretRightIcon from \"phosphor-svelte/lib/CaretRightIcon\";\n    import * as Item from \"#lib/components/ui/item/index.ts\";\n    let attributes: import(\"svelte/elements\").HTMLAttributes<HTMLElement> = $props();\n</script>\n<Item.Root variant=\"outline\" {...attributes}>\n    {#snippet child({ props })}\n        <a href=\"/settings/peach\" {...props}>\n            <Item.Media>\n                <svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 48 48\" width=\"25\" height=\"25\" aria-hidden=\"true\">\n                    <g fill=\"none\" stroke=\"#FFA38E\" stroke-width=\"2.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M23 15 C12 9 5 18 7 29 C9 38 16 42 24 42 C34 42 41 34 41 25 C41 16 33 11 23 15Z\"/><path d=\"M23 15 C29 22 29 31 24 36\"/><path d=\"M23 12 Q18 3 10 6 Q13 14 23 12Z\"/><path d=\"M23 12 Q25 6 29 4\"/></g><path fill=\"#FFC629\" d=\"M40 1 Q41 7 47 8 Q41 9 40 15 Q39 9 33 8 Q39 7 40 1Z\"/>\n                </svg>\n            </Item.Media>\n            <Item.Content class=\"min-w-0\"><Item.Title>Peach</Item.Title><Item.Description>Connection and GEN instructions</Item.Description></Item.Content>\n            <Item.Actions><CaretRightIcon class=\"size-4\" /></Item.Actions>\n        </a>\n    {/snippet}\n</Item.Root>\n");
for (const [file,edits] of [[clientPath,[["let sessionToken = \"\";\nlet genInstruction = \"\";\nexport function setGenInstruction(value: string) { genInstruction = value.trim().slice(0, 1200); }\nexport function setToken(value: string) { sessionToken = value.trim(); }\nexport function hasToken() { return Boolean(sessionToken); }","import type { PeachConfig } from \"#lib/peach-settings\";"],["mode: Mode, signal: AbortSignal)","mode: Mode, signal: AbortSignal, config: PeachConfig)"],["if (!sessionToken)","if (!config.token)"],["mode === \"gen\" ? genInstruction : \"\"","mode === \"gen\" ? config.genInstruction : \"\""],["\"Bearer \" + sessionToken","\"Bearer \" + config.token"]]],[buttonPath,[["import { hasToken, setToken, setGenInstruction, snapshot, requestReply, type Mode } from \"./peach-reply\";","import { snapshot, requestReply, type Mode } from \"./peach-reply\";\n  import { loadPeachSettings, type PeachConfig } from \"#lib/peach-settings\";"],["  let token = $state(\"\");\n  let genText = $state(\"\");","  let destroyed = false;"],["onDestroy(() => pending?.abort());","onDestroy(() => { destroyed = true; pending?.abort(); });"],["    if (!hasToken() || (mode === \"gen\" && !genText.trim())) { setup = true; return; }","    busy = true;\n    message = \"\";\n    let config: PeachConfig | null;\n    try { config = (await loadPeachSettings()).config; }\n    catch (e) { message = String(e); setup = true; return; }\n    finally { busy = false; }\n    if (destroyed || disabled) return;\n    if (!config || (mode === \"gen\" && !config.genInstruction.trim())) { setup = true; return; }\n    setup = false;"],["requestReply(state, selected, controller.signal)","requestReply(state, selected, controller.signal, config)"],["if (!controller.signal.aborted) message = e instanceof Error ? e.message : \"Peach request failed.\";","if (!controller.signal.aborted) { message = e instanceof Error ? e.message : \"Peach request failed.\"; if (/\\(40[13]\\)/.test(message)) setup = true; }"],["    <label>Peach device token <input type=\"password\" autocomplete=\"off\" bind:value={token} class=\"w-full rounded bg-input p-2\" /></label>\n    <label>GEN instructions (optional) <textarea bind:value={genText} class=\"w-full rounded bg-input p-2\"></textarea></label>\n    <button type=\"button\" onclick={()=>{if(token.trim()) setToken(token);setGenInstruction(genText);token=\"\";setup=false;}}>Connect for this session</button>\n    <button type=\"button\" onclick={()=>{token=\"\";setup=false;}}>Cancel</button>","    <a href=\"/settings/peach\" class=\"mt-3 block rounded-full bg-[#FFA38E] p-3 text-center font-semibold text-black\">Peach settings</a>\n    <button type=\"button\" onclick={()=>{setup=false;}}>Cancel</button>"],["{#if message}\n","{#if message && !setup}\n"]]]]) {
  let source=fs.readFileSync(file,"utf8");
  for(const [before,after] of edits) source=replaceOnce(source,before,after);
  fs.writeFileSync(file,source);
}
console.log("Peach secure settings installed (native keyring + Settings > Peach).");


// Peach visual overlay: retain all upstream attachment actions and bundle IDs.
const brand = "Peach";
const peachSvg = fs.readFileSync(new URL("./peach-icon.svg", import.meta.url), "utf8").trim();
// The Home Screen icon draws its own background. With a background in the artwork too, iOS showed a box in a box.
const peachMark = fs.readFileSync(new URL("./peach-mark.svg", import.meta.url), "utf8").trim();
const attachment = path.join(dir, "attachments/ComposerAttachmentsTrigger.svelte");
const attachmentSource = fs.readFileSync(attachment, "utf8");
if (!attachmentSource.includes("PaperclipIcon")) throw new Error("Unexpected upstream attachment icon");

// Keep the native component, refs, transitions, disabled state and click handler.
// Its utility class strings are not part of the stable interface; upstream changes
// them between builds. Move the entire attachment block using component structure.
let bar = fs.readFileSync(composer, "utf8");
const attachmentBlock = /<div\s+class=\{fadedWhileRecording\}\s+inert=\{recording\}\s*>\s*(?:\{#if\s+textContent\s*===\s*["']{2}\s*\}\s*)?(<ComposerAttachmentsTrigger\b[\s\S]*?\/>)\s*(?:\{\/if\}\s*)?<\/div>/g;
const attachmentBlocks = [...bar.matchAll(attachmentBlock)];
if (attachmentBlocks.length !== 1) throw new Error("Expected one native attachment trigger block; found " + attachmentBlocks.length);
const trigger = attachmentBlocks[0][1];
bar = replaceOnce(bar, attachmentBlocks[0][0], "");
const fields = [...bar.matchAll(/<div\s+data-slot=["']message-composer-field["']/g)];
if (fields.length !== 1) throw new Error("Expected one composer field; found " + fields.length);
const fieldStart = fields[0][0];
bar = replaceOnce(bar, fieldStart, '<div class="flex w-full min-w-0 items-end gap-2" data-slot="open-peach-composer-row">\n\t\t<div data-slot="open-peach-attachment" class={fadedWhileRecording} inert={recording}>\n\t\t\t' + trigger + '\n\t\t</div>\n\t' + fieldStart);
const fieldEnds = [...bar.matchAll(/<\/div>\s*\{#key\s+conversationId\s*\}/g)];
if (fieldEnds.length !== 1) throw new Error("Expected one composer field end; found " + fieldEnds.length);
bar = replaceOnce(bar, fieldEnds[0][0], fieldEnds[0][0].replace("</div>", "</div>\n\t</div>"));
fs.writeFileSync(composer, bar);

// Scope styling to the relocated component. No dependency on upstream utility
// class spellings; no replacement button and no modification of the action.
fs.appendFileSync(path.join(root, "src/layout.css"), '\n'+
'[data-slot="open-peach-composer-row"] > [data-slot="message-composer-field"] { flex:1 1 0%; min-width:0; width:auto; }\n'+
'[data-slot="open-peach-attachment"] { flex:0 0 44px; width:44px; height:44px; }\n'+
'[data-slot="open-peach-attachment"] [data-slot="composer-attachments-trigger"] { position:relative!important; inset:auto!important; width:44px!important; height:44px!important; }\n'+
'[data-slot="open-peach-attachment"] button { position:relative!important; inset:auto!important; display:flex!important; align-items:center!important; justify-content:center!important; width:44px!important; height:44px!important; min-width:44px!important; padding:0!important; border-radius:50%!important; background:#007aff!important; color:white!important; }\n'+
'[data-slot="open-peach-attachment"] button svg { width:22px!important; height:22px!important; color:white!important; fill:white!important; }\n'+
'[data-slot="open-peach-attachment"] button:disabled { opacity:.45!important; }\n');
console.log("Native paperclip relocated; original attachment action preserved.");

// Leave productName and executable paths intact: upstream package-ios-sideload
// and verifyIpa rely on Payload/Open Grind.app. Set the visible Home Screen name
// during Info.plist normalization before the existing signature is made.
const packager = path.join(root, "scripts/package-ios-sideload.ts");
let packageSource = fs.readFileSync(packager, "utf8");
packageSource = replaceOnce(packageSource, "await Bun.write(path, plistXml(sideloadInfoPlist(info)));", 'info.CFBundleDisplayName = "Peach";\n\tawait Bun.write(path, plistXml(sideloadInfoPlist(info)));');
fs.writeFileSync(packager, packageSource);
const brandConfig = JSON.parse(fs.readFileSync(conf, "utf8"));
for (const w of brandConfig.app.windows ?? []) if (w.title === "Open Grind") w.title = brand;
fs.writeFileSync(conf, JSON.stringify(brandConfig, null, "\t") + "\n");

// Replace only known brand assets, preserving functional icons, alternate app
// icons and the original upstream license/attribution.
const brandDir = path.join(root, "contrib/logo");
for (const rel of ["open-grind.svg", "app-icon.svg", "AppIcon.icon/Assets/mark.svg"]) {
    if (!fs.existsSync(path.join(brandDir, rel))) throw new Error("Missing brand asset: " + rel);
    fs.writeFileSync(path.join(brandDir, rel), (rel.endsWith("mark.svg") ? peachMark : peachSvg) + "\n");
}
const catalogPath = path.join(brandDir, "AppIcon.icon/icon.json");
const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
// Same colors and size as the Peach Alerts icon, drawn flat so the glass effect doesn't dull the fruit.
catalog.fill = {"linear-gradient":["srgb:0.22745,0.06275,0.18824,1.00000","srgb:0.07059,0.02353,0.05882,1.00000"]};
if (catalog.groups?.length !== 1 || catalog.groups[0].layers?.length !== 1) throw new Error("Unexpected app icon layers");
catalog.groups[0].layers[0].glass = false;
catalog.groups[0].layers[0].position.scale = 1;
catalog.groups[0].translucency = { enabled: false, value: 0 };
fs.writeFileSync(catalogPath, JSON.stringify(catalog, null, 2) + "\n");
const appHtml = path.join(root, "src/app.html");
fs.writeFileSync(appHtml, fs.readFileSync(appHtml, "utf8").replaceAll("Open Grind needs", "Peach needs").replaceAll("Open Grind requires", "Peach requires"));

const appearanceModule = path.join(root, "src/lib/peach-appearance.ts");
fs.writeFileSync(appearanceModule, 
'export type PeachSkinId = "open-peach" | "stealth-imessage" | "stealth-work";\n'+
'export const PEACH_SKIN_KEY = "peach.appearance.skin.v1";\n'+
'const order: PeachSkinId[] = ["open-peach", "stealth-imessage", "stealth-work"];\n'+
'export function getPeachSkin(): PeachSkinId { try { const v=localStorage.getItem(PEACH_SKIN_KEY); if (v === "stealth-imessage" || v === "stealth-work") return v; } catch {} return "open-peach"; }\n'+
'export function setPeachSkin(skin: PeachSkinId) { try { localStorage.setItem(PEACH_SKIN_KEY, skin); } catch {} if (typeof document !== "undefined") { document.documentElement.dataset.peachSkin=skin; document.dispatchEvent(new Event("peach-skin-change")); } }\n'+
'export function installPeachAppearance() { setPeachSkin(getPeachSkin()); let taps=0, last=0, x=0, y=0; const tap=(e: PointerEvent) => { if (!e.isPrimary || e.button !== 0 || e.clientY>72 || !(e.target instanceof Element) || e.target.closest("button,a,input,select,textarea,[role=button],[contenteditable=true]")) { taps=0; return; } const now=Date.now(); if(now-last>450 || Math.abs(x-e.clientX)>35 || Math.abs(y-e.clientY)>35) taps=0; x=e.clientX;y=e.clientY;last=now; if(++taps===3){taps=0;setPeachSkin(order[(order.indexOf(getPeachSkin())+1)%order.length] ?? "open-peach");}}; document.addEventListener("pointerup",tap,{passive:true}); return () => document.removeEventListener("pointerup",tap); }\n');
const layout = path.join(root, "src/routes/+layout.svelte");
let layoutText = fs.readFileSync(layout, "utf8");
layoutText = replaceOnce(layoutText, 'import "../layout.css";', 'import "../layout.css";\n\timport { installPeachAppearance } from "#lib/peach-appearance";');
layoutText = replaceOnce(layoutText, "onMount(() => {\n\t\tinstallScrollGestureBridge();", "onMount(() => {\n\t\tconst releasePeachAppearance = installPeachAppearance();\n\t\tinstallScrollGestureBridge();");
layoutText = replaceOnce(layoutText, "return () => {\n\t\t\treleaseZoomBlock();", "return () => {\n\t\t\treleasePeachAppearance();\n\t\t\treleaseZoomBlock();");
fs.writeFileSync(layout,layoutText);
fs.appendFileSync(path.join(root,"src/layout.css"), '\n'+
':root[data-peach-skin="open-peach"] { --background:#101116; --card:#171821; --popover:#1b1d28; --primary:#ffa38e; --primary-foreground:#23141a; --ring:#ffa38e; --message-bubble-out:#ffa38e; }\n'+
':root[data-peach-skin="stealth-imessage"] { color-scheme:light; --background:#fff; --foreground:#111; --card:#f2f2f7; --card-foreground:#111; --popover:#fff; --popover-foreground:#111; --primary:#007aff; --primary-foreground:#fff; --secondary:#e5e5ea; --secondary-foreground:#111; --muted:#f2f2f7; --muted-foreground:#6c6c70; --border:#d1d1d6; --input:#f2f2f7; --message-bubble-in:#e5e5ea; --message-bubble-out:#007aff; --accent:#007aff; --accent-foreground:#fff; }\n'+
':root[data-peach-skin="stealth-work"] { color-scheme:dark; --background:#1a1d21; --foreground:#d1d2d3; --card:#222529; --card-foreground:#d1d2d3; --popover:#222529; --popover-foreground:#d1d2d3; --primary:#4a5568; --primary-foreground:#fff; --secondary:#2c2f33; --muted:#222529; --muted-foreground:#9ea3a8; --border:#35373b; --input:#222529; --message-bubble-in:#343940; --message-bubble-out:#4a5568; }\n'+
':root:is([data-peach-skin="stealth-imessage"],[data-peach-skin="stealth-work"]) [data-slot="peach-composer-trigger"] svg g { stroke:currentColor!important; } :root:is([data-peach-skin="stealth-imessage"],[data-peach-skin="stealth-work"]) [data-slot="peach-composer-trigger"] svg > path { fill:currentColor!important; }\n'+
':root[data-peach-skin="stealth-imessage"] [data-slot="peach-composer-trigger"] {color:#8e8e93;} :root[data-peach-skin="stealth-work"] [data-slot="peach-composer-trigger"] {color:#9ea3a8;}\n');
const appearancePage = path.join(peachSettingsDir, "+page.svelte");
let page = fs.readFileSync(appearancePage,"utf8");
page=replaceOnce(page,'import { onMount } from "svelte";','import { onMount } from "svelte";\n    import { getPeachSkin, setPeachSkin, type PeachSkinId } from "#lib/peach-appearance";\n    let skin: PeachSkinId = $state("open-peach");\n    onMount(() => { const sync=()=>{skin=getPeachSkin();}; sync(); document.addEventListener("peach-skin-change",sync); return ()=>document.removeEventListener("peach-skin-change",sync); });');
page=replaceOnce(page,'    <p class="text-sm text-muted-foreground">Peach sends','    <label class="flex flex-col gap-2 font-medium">Appearance\n        <select bind:value={skin} onchange={()=>setPeachSkin(skin)} class="w-full rounded-lg border bg-input p-3 font-normal"><option value="open-peach">Peach</option><option value="stealth-imessage">Stealth: Messages</option><option value="stealth-work">Stealth: Work</option></select>\n        <span class="text-xs text-muted-foreground">Triple-tap a non-interactive spot in the top header to cycle appearances. Themes do not hide chat contents.</span>\n    </label>\n    <p class="text-sm text-muted-foreground">Peach sends');
page=page.replaceAll('>Peach</span>','>Peach</span>').replaceAll('Save Peach settings','Save Peach settings');
fs.writeFileSync(appearancePage,page);
const settingsLink=path.join(root,"src/routes/(protected)/(navbar)/settings/(me)/PeachSettingsLink.svelte");
fs.writeFileSync(settingsLink,fs.readFileSync(settingsLink,"utf8").replaceAll("<Item.Title>Peach</Item.Title>","<Item.Title>Peach</Item.Title>").replace("Connection and GEN instructions","Appearance, connection and GEN instructions"));
console.log("Peach branding, appearance, and native paperclip attachment installed.");

// Composer motion: UI only, keep the existing manual send path untouched.
let motionButton = fs.readFileSync(buttonPath, "utf8");
motionButton=replaceOnce(motionButton, "  const colors = {normal:\"#FFA38E\",gen:\"#55CE87\",whore:\"#FF454F\"};", "  const colors = {normal:\"#ED916F\",gen:\"#35B46D\",whore:\"#EA505C\"};\n  let generatedDraft = $state(\"\");\n  let ready = $derived(Boolean(generatedDraft && draft.trim() === generatedDraft.trim() && !busy));\n  let pulse = $state(false);\n  let pulseTimer: ReturnType<typeof setTimeout>;\n  onDestroy(() => clearTimeout(pulseTimer));\n  $effect(() => { if (empty) generatedDraft = \"\"; });");
motionButton=replaceOnce(motionButton, "mode = mode === next ? \"normal\" : next; message = \"\";", "mode = mode === next ? \"normal\" : next; generatedDraft = \"\"; message = \"\"; pulse = true; clearTimeout(pulseTimer); pulseTimer = setTimeout(() => pulse = false, 1250);");
motionButton=replaceOnce(motionButton, "if (reply) onDraft(reply);", "if (reply) { generatedDraft = reply; onDraft(reply); }");
motionButton=replaceOnce(motionButton, "aria-busy={busy}", "aria-busy={busy} data-ready={ready ? \"1\" : \"0\"} data-pulse={pulse ? \"1\" : \"0\"}");
motionButton=replaceOnce(motionButton, "inset-e-[36px]", "inset-e-[44px]");
const peachMotionIcons=motionButton.match(/<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"[\s\S]*?<\/svg>/g);
if(peachMotionIcons?.length!==1) throw new Error("Unexpected Peach composer SVG");
motionButton=replaceOnce(motionButton,peachMotionIcons[0],"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 48 48\" width=\"30\" height=\"30\" aria-hidden=\"true\"><defs><linearGradient id=\"peach-metal\" gradientUnits=\"userSpaceOnUse\" x1=\"5\" y1=\"40\" x2=\"43\" y2=\"8\"><stop stop-color=\"#A96B09\"/><stop offset=\".22\" stop-color=\"#FFD058\"/><stop offset=\".48\" stop-color=\"#E5AB31\"/><stop offset=\".76\" stop-color=\"#FFF4B5\"/><stop offset=\".86\" stop-color=\"#FFFBD9\"/><stop offset=\"1\" stop-color=\"#E7A423\"/></linearGradient><radialGradient id=\"peach-gloss\" cx=\"76%\" cy=\"25%\" r=\"75%\"><stop stop-color=\"#fff\" stop-opacity=\".63\"/><stop offset=\".35\" stop-color=\"#fff\" stop-opacity=\".08\"/><stop offset=\".68\" stop-color=\"#fff\" stop-opacity=\"0\"/><stop offset=\"1\" stop-color=\"#461700\" stop-opacity=\".18\"/></radialGradient></defs><g class=\"peach-motion-fruit\">{#if ready}<g class=\"peach-ready-art\" stroke=\"url(#peach-metal)\" stroke-width=\"2.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M23 16C10 9 4 19 7 30c2 10 10 15 17 13 9 2 17-5 18-15 1-10-9-17-19-12Z\" fill={colors[mode]} stroke=\"none\"/><path d=\"M23 16C10 9 4 19 7 30c2 10 10 15 17 13 9 2 17-5 18-15 1-10-9-17-19-12Z\" fill=\"url(#peach-gloss)\" stroke=\"none\"/><path d=\"M23 16c-5 6-5 19 2 27c-12 0-21-12-15-22 3-6 9-8 13-5Z\" fill=\"#381209\" opacity=\".12\" stroke=\"none\"/><path d=\"M23 16C10 9 4 19 7 30c2 10 10 15 17 13 9 2 17-5 18-15 1-10-9-17-19-12Z\" fill=\"none\"/><path d=\"M24 15C16 15 11 10 10 5c7 0 13 3 14 10Z\" fill=\"#65A650\"/><path d=\"M24 15c0-5 3-9 7-11\" fill=\"none\"/></g>{:else}<g fill=\"none\" stroke={colors[mode]} stroke-width=\"2.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M23 16C10 9 4 19 7 30c2 10 10 15 17 13 9 2 17-5 18-15 1-10-9-17-19-12Z\"/><path d=\"M23 16c-5 6-5 19 2 27\"/><path d=\"M24 15C16 15 11 10 10 5c7 0 13 3 14 10Z\"/><path d=\"M24 15c0-5 3-9 7-11\"/></g>{/if}</g><path class=\"peach-motion-spark\" fill=\"url(#peach-metal)\" d=\"M39 1.5q0 6 7 7-7 1-7 8-1-7-7-8 6-1 7-7Z\"/></svg>");
fs.writeFileSync(buttonPath,motionButton);
let motionComposer=fs.readFileSync(composer,"utf8");
motionComposer=motionComposer.replace('padding="pe-20 ps-10"','padding="pe-24 ps-3"');
fs.writeFileSync(composer,motionComposer);
fs.appendFileSync(path.join(root,"src/layout.css"),"\n[data-slot=\"peach-composer-trigger\"] {width:44px!important;height:44px!important;min-width:44px!important;min-height:44px!important;--peach-active:#ED916F;--peach-ready-gold:#F4C34D}\n[data-slot=\"peach-composer-trigger\"][data-mode=\"gen\"]{--peach-active:#35B46D}\n[data-slot=\"peach-composer-trigger\"][data-mode=\"whore\"]{--peach-active:#EA505C}\n[data-slot=\"peach-composer-trigger\"] .peach-motion-fruit{transform-origin:24px 27px}\n[data-slot=\"peach-composer-trigger\"] .peach-motion-spark{transform-origin:39px 9px}\n[data-slot=\"peach-composer-trigger\"][data-pulse=\"1\"] .peach-motion-fruit{animation:open-peach-pop 1.25s ease-in-out}\n[data-slot=\"peach-composer-trigger\"][aria-busy=\"true\"] .peach-motion-fruit{animation:open-peach-rock 1.5s ease-in-out infinite}\n[data-slot=\"peach-composer-trigger\"][aria-busy=\"true\"] .peach-motion-spark{animation:open-peach-twinkle 1.1s ease-in-out infinite}\n[data-slot=\"peach-composer-trigger\"][data-ready=\"1\"] .peach-ready-art{filter:drop-shadow(.25px .85px .65px #0007);animation:open-peach-gold .85s ease-out both}\n[data-slot=\"peach-composer-trigger\"][data-ready=\"1\"] .peach-motion-spark{animation:open-peach-pop .65s ease-out}\n[data-slot=\"message-composer-field\"]{--peach-active:#ED916F}\n[data-slot=\"message-composer-field\"]:has([data-slot=\"peach-composer-trigger\"][data-mode=\"gen\"]){--peach-active:#35B46D}\n[data-slot=\"message-composer-field\"]:has([data-slot=\"peach-composer-trigger\"][data-mode=\"whore\"]){--peach-active:#EA505C}\n[data-slot=\"message-composer-field\"]:has([data-slot=\"peach-composer-trigger\"][data-pulse=\"1\"]){animation:open-peach-breathe 1.25s ease-in-out}\n[data-slot=\"message-composer-field\"]:has([data-slot=\"peach-composer-trigger\"][aria-busy=\"true\"]){position:relative}\n[data-slot=\"message-composer-field\"]:has([data-slot=\"peach-composer-trigger\"][aria-busy=\"true\"])::after{content:\"\";position:absolute;inset:0;border-radius:inherit;pointer-events:none;border:1px solid transparent; background:linear-gradient(90deg,transparent,var(--peach-active),transparent) 0 0/200% 100%;-webkit-mask:linear-gradient(#fff 0 0) content-box,linear-gradient(#fff 0 0);-webkit-mask-composite:xor;mask-composite:exclude;padding:1px;animation:open-peach-travel 1.8s linear infinite}\n[data-slot=\"message-composer-field\"] :is(button[aria-label*=\"sticker\" i],button[title*=\"sticker\" i],button[aria-label*=\"gaymoji\" i],button[title*=\"gaymoji\" i],[data-slot*=\"sticker\" i],[data-slot*=\"gaymoji\" i]){display:none!important}\n[data-slot=\"message-composer-field\"] :is(button[data-slot*=\"submit\" i],button[aria-label=\"Send message\" i]){min-width:44px;min-height:44px}\n@keyframes open-peach-pop{0%,100%{transform:scale(1)}45%{transform:scale(1.15)}}\n@keyframes open-peach-rock{0%,100%{transform:rotate(-7deg)}50%{transform:rotate(7deg)}}\n@keyframes open-peach-twinkle{0%,100%{transform:scale(.8);opacity:.65}50%{transform:scale(1.22);opacity:1}}\n@keyframes open-peach-gold{0%{opacity:.5;filter:brightness(1.5)}100%{opacity:1;filter:drop-shadow(.25px .85px .65px #0007)}}\n@keyframes open-peach-breathe{0%,100%{box-shadow:none}45%{box-shadow:0 0 0 1.5px var(--peach-active),0 0 8px color-mix(in srgb,var(--peach-active) 30%,transparent)}}\n@keyframes open-peach-travel{to{background-position:200% 0}}\n@media(prefers-reduced-motion:reduce){[data-slot=\"peach-composer-trigger\"] *,[data-slot=\"message-composer-field\"],[data-slot=\"message-composer-field\"]::after{animation:none!important}}\n");

 
// Header Peach + OLED glass appearance. Extend the existing native components;
// keep the single draft generator, conversation state, focus and manual send.
const chatDir = path.dirname(dir);
const screenPath = path.join(chatDir, "ConversationScreen.svelte");
const navPath = path.join(chatDir, "conversation-nav-bar/ConversationNavBar.svelte");
const profilePath = path.join(chatDir, "conversation-nav-bar/ConversationNavBarProfile.svelte");
const bubblePath = path.join(chatDir, "messages/message/MessageBubble.svelte");

let headerComposer = fs.readFileSync(composer, "utf8");
headerComposer = replaceOnce(headerComposer, '\n\timport PeachComposerButton from "./PeachComposerButton.svelte";', "");
headerComposer = replaceOnce(headerComposer, '\t\t<div class={fadedWhileRecording} inert={recording}>\n\t\t\t<PeachComposerButton disabled={disabled || recording || leaving} empty={textContent === ""} draft={textContent} onDraft={takeTypedText} />\n\t\t</div>\n', "");
headerComposer = replaceOnce(headerComposer, 'padding="pe-24 ps-3"', 'padding="pe-14 ps-3"');
headerComposer = replaceOnce(headerComposer, '\tfunction takeTypedText(text: string) {', '\t// Expose the live composer to the header, not a second draft store.\n\texport function peachDraft(): string { return textContent; }\n\texport function peachDisabled(): boolean { return disabled || recording || leaving; }\n\texport function peachSetDraft(text: string): void { if (!peachDisabled()) takeTypedText(text); }\n\tfunction takeTypedText(text: string) {');
fs.writeFileSync(composer, headerComposer);

let headerButton = fs.readFileSync(buttonPath, "utf8");
headerButton = replaceOnce(headerButton, 'class={["focus-ring-icon absolute bottom-0 z-10 flex size-11 touch-none items-center justify-center rounded-full disabled:pointer-events-none disabled:opacity-50", empty ? "inset-e-0" : "inset-e-[44px]"]}', 'class="focus-ring-overlay relative flex size-11 touch-none items-center justify-center rounded-xl disabled:pointer-events-none disabled:opacity-50"');
headerButton = headerButton.replaceAll('absolute bottom-full right-0 z-30', 'absolute top-full right-0 mt-2 z-30');
headerButton = headerButton.replace('max-w-full rounded-lg bg-popover', 'rounded-xl bg-popover');
fs.writeFileSync(buttonPath, headerButton);

let screen = fs.readFileSync(screenPath, "utf8");
screen = replaceOnce(screen, '<ChatNavBar />', '<ChatNavBar {composer} {leaving} />');
screen = replaceOnce(screen, '<Card.Content\n', '<Card.Content\n\tdata-peach-chat-content\n');
fs.writeFileSync(screenPath, screen);

let nav = fs.readFileSync(navPath, "utf8");
nav = replaceOnce(nav, 'import ConversationNavBarProfile from "./ConversationNavBarProfile.svelte";', 'import ConversationNavBarProfile from "./ConversationNavBarProfile.svelte";\n\timport PeachComposerButton from "../message-composer/PeachComposerButton.svelte";\n\tlet { composer, leaving = false }: { composer?: { peachDraft(): string; peachDisabled(): boolean; peachSetDraft(text: string): void }; leaving?: boolean } = $props();');
nav = replaceOnce(nav, 'tag="nav"', 'tag="nav"\n\tdata-slot="open-peach-chat-header"');
nav = replaceOnce(nav, '</ProgressiveBlur>', '\t{#if composer && !leaving}\n\t\t{#key conversationState.conversationId}\n\t\t\t<div data-slot="open-peach-header-action" class="relative me-3 shrink-0">\n\t\t\t\t<PeachComposerButton disabled={composer.peachDisabled()} empty={composer.peachDraft().trim() === ""} draft={composer.peachDraft()} onDraft={(text) => composer?.peachSetDraft(text)} />\n\t\t\t</div>\n\t\t{/key}\n\t{/if}\n</ProgressiveBlur>');
fs.writeFileSync(navPath, nav);

let profile = fs.readFileSync(profilePath, "utf8");
profile = replaceOnce(profile, 'href="/profile/{profile.profileId}"', 'href="/profile/{profile.profileId}"\n\tdata-slot="open-peach-header-profile"');
// Size the profile through our own stable data-slot in CSS below.
// Upstream utility classes can change without breaking the installer.
fs.writeFileSync(profilePath, profile);

let bubble = fs.readFileSync(bubblePath, "utf8");
bubble = replaceOnce(bubble, 'data-slot="message-bubble"', 'data-slot="message-bubble"\n\tdata-peach-direction={isOut ? "outgoing" : "incoming"}\n\tdata-peach-tone={tone}\n\tdata-peach-inset={inset}\n\tdata-peach-group-end={lastInStack ? "yes" : "no"}');
fs.writeFileSync(bubblePath, bubble);

// Preserve saved preferences, including the original Work skin.
let appearance = fs.readFileSync(appearanceModule, "utf8");
appearance = replaceOnce(appearance, 'export type PeachSkinId = "open-peach" | "stealth-imessage" | "stealth-work";', 'export type PeachSkinId = "open-peach" | "dark-stealth" | "stealth-imessage" | "stealth-work";');
appearance = replaceOnce(appearance, 'const order: PeachSkinId[] = ["open-peach", "stealth-imessage", "stealth-work"];', 'const order: PeachSkinId[] = ["dark-stealth", "stealth-imessage", "open-peach", "stealth-work"];');
appearance = replaceOnce(appearance, 'if (v === "stealth-imessage" || v === "stealth-work") return v; } catch {} return "open-peach";', 'if (v === "dark-stealth" || v === "stealth-imessage" || v === "stealth-work" || v === "open-peach") return v; } catch {} return "dark-stealth";');
fs.writeFileSync(appearanceModule, appearance);
let headerSettings = fs.readFileSync(appearancePage, "utf8");
headerSettings = replaceOnce(headerSettings, '<option value="stealth-imessage">Stealth: Messages</option>', '<option value="dark-stealth">Dark Stealth</option><option value="stealth-imessage">Light Stealth</option>');
fs.writeFileSync(appearancePage, headerSettings);

// Based on the provided OLED / glass tokens, with a distinct compact contact
// strip, original Peach control, and our own blue and corner geometry.
fs.appendFileSync(path.join(root, "src/layout.css"), `
[data-slot="open-peach-chat-header"] > [data-scroll-intent],
[data-slot="open-peach-chat-header"] > .relative.z-12,
[data-slot="open-peach-header-profile"] { min-width:0; }
[data-slot="open-peach-header-action"] [data-slot="peach-composer-trigger"] { position:relative; inset:auto; flex:0 0 44px; }
[data-slot="open-peach-header-action"] > :not(button) { width:max-content; max-width:min(280px,calc(100vw - 24px)); }

/* Keep composer mode feedback in Peach after moving its trigger to nav. */
:root[data-peach-skin="open-peach"] nav[data-slot="open-peach-chat-header"]:has([data-mode="gen"]) + [data-peach-chat-content] [data-slot="message-composer-field"] { --peach-active:#35B46D; }
:root[data-peach-skin="open-peach"] nav[data-slot="open-peach-chat-header"]:has([data-mode="whore"]) + [data-peach-chat-content] [data-slot="message-composer-field"] { --peach-active:#EA505C; }
:root[data-peach-skin="open-peach"] nav[data-slot="open-peach-chat-header"]:has([data-pulse="1"]) + [data-peach-chat-content] [data-slot="message-composer-field"] { animation:open-peach-breathe 1.25s ease-in-out; }
:root[data-peach-skin="open-peach"] nav[data-slot="open-peach-chat-header"]:has([aria-busy="true"]) + [data-peach-chat-content] [data-slot="message-composer-field"]::after { content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;background:linear-gradient(90deg,transparent,var(--peach-active),transparent) 0 0/200% 100%;-webkit-mask:linear-gradient(#fff 0 0) content-box,linear-gradient(#fff 0 0);-webkit-mask-composite:xor;mask-composite:exclude;padding:1px;animation:open-peach-travel 1.8s linear infinite; }

/* Neutral outline in stealth appearances; the ready state still animates. */
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"],[data-peach-skin="stealth-work"]) [data-slot="peach-composer-trigger"] .peach-motion-fruit g { stroke:currentColor!important; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"],[data-peach-skin="stealth-work"]) [data-slot="peach-composer-trigger"] .peach-motion-spark { fill:currentColor!important; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"],[data-peach-skin="stealth-work"]) [data-slot="peach-composer-trigger"] .peach-ready-art > path:nth-child(-n+3) { display:none; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"],[data-peach-skin="stealth-work"]) [data-slot="peach-composer-trigger"] .peach-ready-art > path { fill:none!important; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"],[data-peach-skin="stealth-work"]) [data-slot="peach-composer-trigger"][data-ready="1"] { box-shadow:inset 0 0 0 1px currentColor; }

:root[data-peach-skin="dark-stealth"] {
  color-scheme:dark;
  --bg-canvas:#000000; --text-primary:#f8f9fc; --text-secondary:#a2a3ac;
  --text-placeholder:rgba(235,235,245,.42);
  --bubble-out-bg:#355fc9; --bubble-in-bg:#25262b; --bubble-radius:16px;
  --glass-bg:rgba(31,32,37,.76);
  --glass-blur:blur(24px) saturate(145%);
  --glass-shadow:inset 0 1px 0 rgba(255,255,255,.14),0 0 0 1px rgba(255,255,255,.09),0 6px 20px rgba(0,0,0,.35);
  --font-ios:-apple-system,BlinkMacSystemFont,system-ui,sans-serif;
  --msg-size:17px; --msg-line:1.32; --msg-tracking:-.012em;
  --background:var(--bg-canvas); --foreground:var(--text-primary); --card:#000000; --card-foreground:var(--text-primary);
  --popover:#202126; --popover-foreground:var(--text-primary);
  --primary:var(--bubble-out-bg); --primary-foreground:#fff; --secondary:#292a30; --secondary-foreground:var(--text-primary);
  --muted:#212229; --muted-foreground:var(--text-secondary); --border:#303137; --input:#22232a;
  --ring:#799bff; --accent:#355fc9; --accent-foreground:#fff;
  --message-bubble-in:var(--bubble-in-bg); --message-bubble-out:var(--bubble-out-bg);
  --font-sans:var(--font-ios);
  font-family:var(--font-ios);
}
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-chat-header"] { padding-inline:12px; }
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-chat-header"] a[href="/chat"] { flex:0 0 44px; width:44px; height:44px; margin:0 10px 0 0; border-radius:14px; }
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-chat-header"] a[href="/chat"] svg { width:22px; height:22px; }
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-header-profile"] { padding:7px 10px; border-radius:16px; margin-inline-end:10px; min-width:0; }
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-header-action"] { margin-inline-end:0; }
:root[data-peach-skin="dark-stealth"] [data-slot="peach-composer-trigger"] { color:#e2e3ea; border-radius:14px; }
:root[data-peach-skin="dark-stealth"] :is([data-slot="open-peach-header-profile"],[data-slot="open-peach-chat-header"] a[href="/chat"],[data-slot="peach-composer-trigger"],[data-slot="message-composer-field"],[data-slot="open-peach-attachment"] button) {
  background:var(--glass-bg)!important; box-shadow:var(--glass-shadow);
  -webkit-backdrop-filter:var(--glass-blur); backdrop-filter:var(--glass-blur);
}
:root[data-peach-skin="dark-stealth"] [data-slot="messages-scroller"] { padding-inline:12px; }
:root[data-peach-skin="dark-stealth"] [data-slot="message-bubble"][data-peach-tone="sent"] { color:var(--text-primary); border-radius:var(--bubble-radius); }
:root[data-peach-skin="dark-stealth"] [data-slot="message-bubble"][data-peach-inset="text"] { max-width:min(77%,400px); font-size:var(--msg-size); line-height:var(--msg-line); letter-spacing:var(--msg-tracking); padding:9px 13px; overflow-wrap:anywhere; }
:root[data-peach-skin="dark-stealth"] [data-slot="message-bubble"][data-peach-direction="incoming"][data-peach-group-end="yes"] { border-bottom-left-radius:9px; }
:root[data-peach-skin="dark-stealth"] [data-slot="message-bubble"][data-peach-direction="outgoing"][data-peach-group-end="yes"] { border-bottom-right-radius:9px; }
:root[data-peach-skin="dark-stealth"] [data-slot="message-composer"] { padding-inline:12px; }
:root[data-peach-skin="dark-stealth"] [data-slot="message-composer-field"] { border-radius:16px; }
:root[data-peach-skin="dark-stealth"] [data-slot="message-composer-field"] textarea { color:var(--text-primary); font-family:var(--font-ios); font-size:17px; line-height:1.3; }
:root[data-peach-skin="dark-stealth"] [data-slot="message-composer-field"] textarea::placeholder { color:var(--text-placeholder); }
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-attachment"] button { border-radius:14px!important; color:var(--text-primary)!important; }
:root[data-peach-skin="dark-stealth"] [data-slot="message-composer-field"] button[type="submit"] { width:44px; min-width:44px; height:44px; min-height:44px; border-radius:14px; padding:0; background:var(--bubble-out-bg); color:white; }
@media(prefers-reduced-motion:reduce) {
  [data-peach-chat-content] [data-slot="message-composer-field"],[data-peach-chat-content] [data-slot="message-composer-field"]::after { animation:none!important; }
}
`);
console.log("Peach moved to conversation header; Dark Stealth installed.");

// ---------------------------------------------------------------------------
// Grid distance labels readable on bright photos (all skins), and an iOS
// Messages-style thread list for the Stealth skins (Dark Stealth is the default).
// Hooks are upstream's own stable data-slot attributes plus one attribute we add.
let threadList = fs.readFileSync(path.join(root, "src/routes/(protected)/chat/ConversationsList.svelte"), "utf8");
threadList = replaceOnce(threadList, 'data-conversation-id={conversationId}',
	'data-conversation-id={conversationId}\n\t\t\t\t\t\t\t\tdata-open-peach-unread={conversation.data.unreadCount > 0 && !conversation.data.muted ? "1" : undefined}');
fs.writeFileSync(path.join(root, "src/routes/(protected)/chat/ConversationsList.svelte"), threadList);

fs.appendFileSync(path.join(root, "src/layout.css"), `
.profile-card-distance {
  color:#fff!important;
  text-shadow:0 1px 2px rgba(0,0,0,.9),0 0 3px rgba(0,0,0,.75),0 0 8px rgba(0,0,0,.45)!important;
}
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) {
  --thread-sep:color-mix(in srgb,var(--foreground) 14%,transparent);
  --thread-secondary:var(--muted-foreground);
  --thread-unread:#0a84ff;
}
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversations-scroller"] { padding-inline:0; gap:0; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversations-scroller"] [data-refresh-content],
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversations-scroller"] [role="grid"] { gap:0; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversations-scroller"] [data-refresh-content]::before {
  content:"Messages"; display:block; padding:6px 20px 10px;
  font:700 34px/1.12 var(--font-ios,-apple-system,system-ui,sans-serif); letter-spacing:.01em; color:var(--foreground);
}
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] { position:relative; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [role="row"],
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [data-slot="item"] {
  border:0!important; border-radius:0!important; outline-offset:-2px;
}
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [data-slot="item-media"] { padding:10px 12px 10px 22px!important; align-self:center; border-radius:0!important; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [data-slot="avatar"],
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [data-slot="avatar"] * {
  width:54px!important; height:54px!important; border-radius:9999px!important;
}
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [data-slot="avatar"]::after { border-radius:9999px!important; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [data-slot="profile-item-avatar-link"] { border-radius:0!important; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [data-slot="profile-item-link"] {
  position:relative; align-items:flex-start!important; padding:12px 16px 12px 0!important; border-radius:0!important; min-height:80px;
}
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [data-slot="profile-item-link"]::after {
  content:""; position:absolute; left:0; right:0; bottom:0; height:.5px; background:var(--thread-sep); pointer-events:none;
}
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [data-slot="item-content"] { gap:2px; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [data-slot="item-title"] {
  font:600 17px/1.25 var(--font-ios,-apple-system,system-ui,sans-serif); letter-spacing:-.01em; color:var(--foreground);
}
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [data-slot="item-description"] {
  font:400 15px/1.3 var(--font-ios,-apple-system,system-ui,sans-serif); color:var(--thread-secondary)!important;
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;
}
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"][data-open-peach-unread="1"] [data-slot="item-description"] { color:var(--foreground)!important; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [data-slot="item-actions"] {
  align-self:flex-start; flex-direction:row!important; align-items:center!important; gap:6px!important;
  font:400 15px/1.25 var(--font-ios,-apple-system,system-ui,sans-serif); padding-top:1px;
}
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [data-slot="item-actions"] > span:first-child { font-weight:400!important; color:var(--thread-secondary)!important; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [data-slot="item-actions"]::after {
  content:""; flex:0 0 8px; width:8px; height:14px; background:var(--thread-secondary); opacity:.55;
  -webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 14'%3E%3Cpath d='M1 1l6 6-6 6' fill='none' stroke='black' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center/contain no-repeat;
          mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 14'%3E%3Cpath d='M1 1l6 6-6 6' fill='none' stroke='black' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center/contain no-repeat;
}
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"] [data-slot="item-actions"] [data-slot="badge"] { display:none!important; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-slot="conversation-row"][data-open-peach-unread="1"]::before {
  content:""; position:absolute; left:7px; top:50%; width:10px; height:10px; margin-top:-5px; border-radius:50%;
  background:var(--thread-unread); z-index:3; pointer-events:none;
}
`);
console.log("Distance label shadow and Messages-style thread list installed.");

// ── iOS pass: composer ✦ sparkle (proxies the header Peach — one generator),
// circles/capsules, iMessage bubbles, chevron back, arrow-up send.
{
  let c = fs.readFileSync(composer, "utf8");
  c = replaceOnce(c, 'padding="pe-14 ps-3"', 'padding="pe-24 ps-3"');
  c = replaceOnce(c, '\t\t\n\t\t<ComposerVoiceMessage\n', `\t\t<div class={fadedWhileRecording} inert={recording}>
\t\t\t<button
\t\t\t\ttype="button"
\t\t\t\tdata-slot="open-peach-sparkle"
\t\t\t\taria-label="Draft with Peach"
\t\t\t\tdisabled={disabled || recording || leaving}
\t\t\t\tclass={["focus-ring-icon absolute bottom-0 z-10 flex size-11 touch-none items-center justify-center rounded-full disabled:pointer-events-none disabled:opacity-40", textContent.trim() === "" ? "inset-e-0" : "inset-e-[44px]"]}
\t\t\t\tonpointerdown={(e) => e.preventDefault()}
\t\t\t\tonclick={() => (document.querySelector('[data-slot="open-peach-header-action"] [data-slot="peach-composer-trigger"]') as HTMLButtonElement | null)?.click()}
\t\t\t>
\t\t\t\t<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path class="open-peach-sparkle-big" fill="currentColor" d="M10 3.5c.5 3.9 2.6 6 6.5 6.5-3.9.5-6 2.6-6.5 6.5-.5-3.9-2.6-6-6.5-6.5 3.9-.5 6-2.6 6.5-6.5Z"/><path class="open-peach-sparkle-small" fill="currentColor" d="M18 13.5c.25 1.9 1.1 2.75 3 3-1.9.25-2.75 1.1-3 3-.25-1.9-1.1-2.75-3-3 1.9-.25 2.75-1.1 3-3Z"/></svg>
\t\t\t</button>
\t\t</div>
\t\t<ComposerVoiceMessage
`);
  fs.writeFileSync(composer, c);

  const submitPath = path.join(dir, "ComposerSubmitButton.svelte");
  let s = fs.readFileSync(submitPath, "utf8");
  s = replaceOnce(s, 'import PaperPlaneRightIcon from "phosphor-svelte/lib/PaperPlaneRightIcon";', 'import PaperPlaneRightIcon from "phosphor-svelte/lib/PaperPlaneRightIcon";\n\timport ArrowUpIcon from "phosphor-svelte/lib/ArrowUpIcon";');
  s = replaceOnce(s, '<PaperPlaneRightIcon weight="fill" {...props} />', '<PaperPlaneRightIcon weight="fill" data-peach-icon="plane" {...props} />\n\t\t<ArrowUpIcon weight="bold" data-peach-icon="arrow" {...props} />');
  fs.writeFileSync(submitPath, s);

  let n = fs.readFileSync(navPath, "utf8");
  n = replaceOnce(n, 'import ArrowLeftIcon from "phosphor-svelte/lib/ArrowLeftIcon";', 'import ArrowLeftIcon from "phosphor-svelte/lib/ArrowLeftIcon";\n\timport CaretLeftIcon from "phosphor-svelte/lib/CaretLeftIcon";');
  n = replaceOnce(n, '<ArrowLeftIcon size={32} />', '<ArrowLeftIcon size={32} data-peach-icon="arrow-back" />\n\t\t<CaretLeftIcon size={22} weight="bold" data-peach-icon="chevron-back" />');
  fs.writeFileSync(navPath, n);
}
fs.appendFileSync(path.join(root, "src/layout.css"), `
/* ✦ composer sparkle: same Peach draft as the header button. Only the sparkle glows. */
[data-slot="open-peach-sparkle"] { color:var(--peach-active,#ED916F); }
[data-slot="open-peach-sparkle"] svg { overflow:visible; }
[data-slot="open-peach-sparkle"] .open-peach-sparkle-big { transform-origin:10px 10px; }
[data-slot="open-peach-sparkle"] .open-peach-sparkle-small { transform-origin:18px 16.5px; }
[data-slot="open-peach-sparkle"]:active svg { transform:scale(.88); transition:transform .12s; }
:root:has([data-slot="open-peach-header-action"] [data-slot="peach-composer-trigger"][aria-busy="true"]) [data-slot="open-peach-sparkle"] svg { filter:drop-shadow(0 0 4px currentColor); }
:root:has([data-slot="open-peach-header-action"] [data-slot="peach-composer-trigger"][aria-busy="true"]) [data-slot="open-peach-sparkle"] .open-peach-sparkle-big { animation:open-peach-twinkle 1.1s ease-in-out infinite; }
:root:has([data-slot="open-peach-header-action"] [data-slot="peach-composer-trigger"][aria-busy="true"]) [data-slot="open-peach-sparkle"] .open-peach-sparkle-small { animation:open-peach-twinkle 1.1s ease-in-out .35s infinite; }
:root:has([data-slot="open-peach-header-action"] [data-slot="peach-composer-trigger"][data-mode="gen"]) [data-slot="open-peach-sparkle"] { color:#35B46D; }
:root:has([data-slot="open-peach-header-action"] [data-slot="peach-composer-trigger"][data-mode="whore"]) [data-slot="open-peach-sparkle"] { color:#EA505C; }

/* Icon swaps: iOS chevron + arrow-up in the Stealth skins, originals elsewhere. */
[data-peach-icon="chevron-back"], [data-peach-icon="arrow"] { display:none; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-peach-icon="arrow-back"],
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-peach-icon="plane"] { display:none; }
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-peach-icon="chevron-back"],
:root:is([data-peach-skin="dark-stealth"],[data-peach-skin="stealth-imessage"]) [data-peach-icon="arrow"] { display:block; }

/* Dark Stealth, iOS geometry: glass circles + capsules, system blue, iMessage bubbles. */
:root[data-peach-skin="dark-stealth"] {
  --bubble-out-bg:#0A84FF; --bubble-in-bg:#26252A; --bubble-radius:18px;
  --glass-bg:rgba(44,44,48,.62);
  --glass-blur:blur(28px) saturate(180%);
  --glass-shadow:inset 0 .5px 0 rgba(255,255,255,.22),inset 0 0 0 .5px rgba(255,255,255,.08),0 8px 24px rgba(0,0,0,.4);
  --primary:#0A84FF; --accent:#0A84FF; --ring:#0A84FF;
}
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-chat-header"] a[href="/chat"],
:root[data-peach-skin="dark-stealth"] [data-slot="peach-composer-trigger"],
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-attachment"] button { border-radius:999px!important; }
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-header-profile"] { border-radius:999px; padding:5px 16px 5px 5px; }
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-header-profile"] [role="heading"] { font-size:16px; font-weight:600; letter-spacing:-.01em; }
:root[data-peach-skin="dark-stealth"] [data-slot="message-composer-field"] { border-radius:22px; min-height:44px; }
:root[data-peach-skin="dark-stealth"] [data-slot="message-composer-field"] textarea { font-size:17px; }
:root[data-peach-skin="dark-stealth"] [data-slot="message-composer-field"] button[type="submit"] {
  width:44px; min-width:44px; height:44px; min-height:44px; padding:6px; border-radius:999px;
  background:#0A84FF content-box; color:#fff;
}
:root[data-peach-skin="dark-stealth"] [data-slot="message-composer-field"] button[type="submit"] svg { width:18px; height:18px; }
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-sparkle"] { color:#e9e9ef; }
:root[data-peach-skin="dark-stealth"] [data-slot="message-bubble"][data-peach-inset="text"] { padding:7px 12px; max-width:min(75%,400px); }
:root[data-peach-skin="dark-stealth"] [data-slot="message-bubble"][data-peach-direction="incoming"][data-peach-group-end="yes"] { border-bottom-left-radius:5px; }
:root[data-peach-skin="dark-stealth"] [data-slot="message-bubble"][data-peach-direction="outgoing"][data-peach-group-end="yes"] { border-bottom-right-radius:5px; }
@media(prefers-reduced-motion:reduce){ [data-slot="open-peach-sparkle"] * { animation:none!important; } }
`);
console.log("iOS pass: composer sparkle, circles/capsules, iMessage bubbles installed.");

// ── Hold ✦ for modes (Peach / GEN / Whore) + iOS 26 centered contact header.
{
  let b = fs.readFileSync(buttonPath, "utf8");
  b = replaceOnce(b, '  async function generate() {', `  function setMode(next: Mode) { if (next === mode) return; choose(next === "normal" ? mode : next); }
  $effect(() => { const on = (e: Event) => setMode((e as CustomEvent<Mode>).detail); window.addEventListener("open-peach-mode", on); return () => window.removeEventListener("open-peach-mode", on); });
  async function generate() {`);
  fs.writeFileSync(buttonPath, b);

  let c = fs.readFileSync(composer, "utf8");
  c = replaceOnce(c, '\texport function peachSetDraft(text: string): void {', `\tlet peachMenu = $state(false);
\tlet peachHold: ReturnType<typeof setTimeout> | undefined;
\tlet peachHeld = false;
\tfunction peachMode(next: "normal" | "gen" | "whore") { peachMenu = false; window.dispatchEvent(new CustomEvent("open-peach-mode", { detail: next })); }
\texport function peachSetDraft(text: string): void {`);
  c = replaceOnce(c, '\t\t\t\tonpointerdown={(e) => e.preventDefault()}\n\t\t\t\tonclick={() => (document', `\t\t\t\tonpointerdown={(e) => { e.preventDefault(); peachHeld = false; clearTimeout(peachHold); peachHold = setTimeout(() => { peachHeld = true; peachMenu = true; navigator.vibrate?.(10); }, 450); }}
\t\t\t\tonpointerup={() => clearTimeout(peachHold)}
\t\t\t\tonpointercancel={() => clearTimeout(peachHold)}
\t\t\t\tonpointerleave={() => clearTimeout(peachHold)}
\t\t\t\toncontextmenu={(e) => e.preventDefault()}
\t\t\t\tonclick={() => peachHeld ? (peachHeld = false) : (document`);
  c = replaceOnce(c, '\t\t\t</button>\n\t\t</div>\n\t\t<ComposerVoiceMessage\n', `\t\t\t</button>
\t\t\t{#if peachMenu}
\t\t\t\t<button type="button" aria-label="Close Peach modes" data-slot="open-peach-mode-scrim" class="fixed inset-0 z-20 cursor-default" onclick={() => (peachMenu = false)}></button>
\t\t\t\t<div role="menu" data-slot="open-peach-mode-menu" class="absolute bottom-full inset-e-0 z-30 mb-2 flex min-w-44 flex-col overflow-hidden">
\t\t\t\t\t<button type="button" role="menuitem" onclick={() => peachMode("normal")}><span style="background:#ED916F"></span>Peach</button>
\t\t\t\t\t<button type="button" role="menuitem" onclick={() => peachMode("gen")}><span style="background:#35B46D"></span>GEN</button>
\t\t\t\t\t<button type="button" role="menuitem" onclick={() => peachMode("whore")}><span style="background:#EA505C"></span>Whore</button>
\t\t\t\t</div>
\t\t\t{/if}
\t\t</div>
\t\t<ComposerVoiceMessage
`);
  fs.writeFileSync(composer, c);

  // Center the contact inside the bar's content row (below any safe-area inset).
  let n = fs.readFileSync(navPath, "utf8");
  n = replaceOnce(n, 'contentClass="flex items-center h-full"', 'contentClass="relative flex items-center h-full"');
  fs.writeFileSync(navPath, n);
}
fs.appendFileSync(path.join(root, "src/layout.css"), `
[data-slot="open-peach-sparkle"] { -webkit-touch-callout:none; -webkit-user-select:none; user-select:none; }
[data-slot="open-peach-mode-menu"] {
  border-radius:14px; background:rgba(44,44,48,.82); color:#fff;
  -webkit-backdrop-filter:blur(28px) saturate(180%); backdrop-filter:blur(28px) saturate(180%);
  box-shadow:inset 0 .5px 0 rgba(255,255,255,.2),0 12px 32px rgba(0,0,0,.45);
  transform-origin:bottom right; animation:open-peach-menu .22s cubic-bezier(.2,.9,.3,1.2);
}
[data-slot="open-peach-mode-menu"] button { display:flex; align-items:center; gap:10px; min-height:44px; padding:0 16px; font-size:17px; text-align:start; }
[data-slot="open-peach-mode-menu"] button + button { border-top:.5px solid rgba(255,255,255,.12); }
[data-slot="open-peach-mode-menu"] button:active { background:rgba(255,255,255,.1); }
[data-slot="open-peach-mode-menu"] span { width:10px; height:10px; border-radius:999px; }
:root[data-peach-skin="stealth-imessage"] [data-slot="open-peach-mode-menu"] { background:rgba(242,242,247,.86); color:#000; }
:root[data-peach-skin="stealth-imessage"] [data-slot="open-peach-mode-menu"] button + button { border-top-color:rgba(0,0,0,.1); }
@keyframes open-peach-menu { from { opacity:0; transform:scale(.6); } }
@media(prefers-reduced-motion:reduce){ [data-slot="open-peach-mode-menu"] { animation:none; } }

/* Dark Stealth: centered contact like iOS 26 Messages — avatar on top, name capsule under it. */
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-header-profile"] {
  position:absolute!important; left:50%; top:50%; transform:translate(-50%,-50%);
  flex:none!important; height:auto!important; max-width:calc(100% - 136px); margin:0!important; padding:0!important;
  background:none!important; box-shadow:none!important; -webkit-backdrop-filter:none!important; backdrop-filter:none!important;
}
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-header-profile"] [data-slot="card-header"] { flex-direction:column; align-items:center; gap:4px; padding:0; }
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-header-profile"] [data-slot="avatar"] { width:36px; height:36px; }
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-header-profile"] [data-slot="card-header"] > :last-child {
  flex-direction:row; align-items:baseline; gap:6px; max-width:100%; padding:3px 11px; border-radius:999px;
  background:var(--glass-bg); box-shadow:var(--glass-shadow); -webkit-backdrop-filter:var(--glass-blur); backdrop-filter:var(--glass-blur);
}
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-header-profile"] [role="heading"] { font-size:13px; line-height:16px; font-weight:600; }
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-header-profile"] [data-slot="card-description"] { font-size:12px; line-height:16px; white-space:nowrap; }
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-header-action"] { margin-inline-start:auto; }
`);
console.log("Peach mode menu on ✦ hold + centered header installed.");

// ── Light Stealth parity + grid fixes (Dec 19 review).
fs.appendFileSync(path.join(root, "src/layout.css"), `
/* Grid name pills: always white on the dark photo pill (light skins set foreground to #111). */
:root:is([data-peach-skin="stealth-imessage"],[data-peach-skin="dark-stealth"]) .media-pill { --foreground:#fff; --color-foreground:#fff; color:#fff; text-shadow:0 1px 2px rgba(0,0,0,.45); }

/* Quick filters: separate pills instead of a squared-off segmented run. */
:root:is([data-peach-skin="stealth-imessage"],[data-peach-skin="dark-stealth"]) [data-fixed-header] [role="toolbar"] { gap:8px; }
:root:is([data-peach-skin="stealth-imessage"],[data-peach-skin="dark-stealth"]) [data-fixed-header] [role="toolbar"] [data-slot="toggle"] { border-radius:999px!important; }

/* Less dead space between the status bar and the chips. */
:root:is([data-peach-skin="stealth-imessage"],[data-peach-skin="dark-stealth"]) [data-fixed-header] > .pt-fixed-header { padding-top:calc(var(--safe-area-top) + 2px); }

/* WebKit pulls dark pixels in at the screen edge for the heaviest backdrop blurs:
   that's the muddy grey band and the smear under the header/tab bar. Cap the blur in Light Stealth. */
:root[data-peach-skin="stealth-imessage"] .pblur-layer:is([data-pblur-layer="6"],[data-pblur-layer="7"],[data-pblur-layer="8"]) { display:none; }
:root[data-peach-skin="stealth-imessage"] .pblur-bg { opacity:.92; }

/* Light Stealth gets the same iOS geometry as Dark: glass circles, capsule, arrow-up send, centered contact. */
:root[data-peach-skin="stealth-imessage"] {
  --glass-bg:rgba(255,255,255,.74);
  --glass-blur:blur(24px) saturate(180%);
  --glass-shadow:inset 0 .5px 0 rgba(255,255,255,.9),0 0 0 .5px rgba(0,0,0,.08),0 6px 18px rgba(0,0,0,.12);
}
:root[data-peach-skin="stealth-imessage"] :is([data-slot="open-peach-chat-header"] a[href="/chat"],[data-slot="peach-composer-trigger"],[data-slot="open-peach-attachment"] button,[data-slot="message-composer-field"]) {
  background:var(--glass-bg)!important; box-shadow:var(--glass-shadow); -webkit-backdrop-filter:var(--glass-blur); backdrop-filter:var(--glass-blur);
}
:root[data-peach-skin="stealth-imessage"] :is([data-slot="open-peach-chat-header"] a[href="/chat"],[data-slot="peach-composer-trigger"],[data-slot="open-peach-attachment"] button) {
  width:44px; height:44px; min-width:44px; border-radius:999px!important; color:#3a3a3c!important;
}
:root[data-peach-skin="stealth-imessage"] [data-slot="open-peach-chat-header"] { padding-inline:12px; }
:root[data-peach-skin="stealth-imessage"] [data-slot="open-peach-chat-header"] a[href="/chat"] { flex:0 0 44px; margin:0; display:flex; align-items:center; justify-content:center; }
:root[data-peach-skin="stealth-imessage"] [data-slot="message-composer-field"] { border-radius:22px; min-height:44px; }
:root[data-peach-skin="stealth-imessage"] [data-slot="message-composer-field"] button[type="submit"] {
  width:44px; min-width:44px; height:44px; min-height:44px; padding:6px; border-radius:999px; background:#007aff content-box; color:#fff;
}
:root[data-peach-skin="stealth-imessage"] [data-slot="message-composer-field"] button[type="submit"] svg { width:18px; height:18px; }
:root[data-peach-skin="stealth-imessage"] [data-slot="open-peach-header-profile"] {
  position:absolute!important; left:50%; top:50%; transform:translate(-50%,-50%);
  flex:none!important; height:auto!important; max-width:calc(100% - 136px); margin:0!important; padding:0!important;
  background:none!important; box-shadow:none!important;
}
:root[data-peach-skin="stealth-imessage"] [data-slot="open-peach-header-profile"] [data-slot="card-header"] { flex-direction:column; align-items:center; gap:4px; padding:0; }
:root[data-peach-skin="stealth-imessage"] [data-slot="open-peach-header-profile"] [data-slot="avatar"] { width:36px; height:36px; }
:root[data-peach-skin="stealth-imessage"] [data-slot="open-peach-header-profile"] [data-slot="card-header"] > :last-child {
  flex-direction:row; align-items:baseline; gap:6px; max-width:100%; padding:3px 11px; border-radius:999px;
  background:var(--glass-bg); box-shadow:var(--glass-shadow); -webkit-backdrop-filter:var(--glass-blur); backdrop-filter:var(--glass-blur);
}
:root[data-peach-skin="stealth-imessage"] [data-slot="open-peach-header-profile"] [role="heading"] { font-size:13px; line-height:16px; font-weight:600; }
:root[data-peach-skin="stealth-imessage"] [data-slot="open-peach-header-profile"] [data-slot="card-description"] { font-size:12px; line-height:16px; white-space:nowrap; }
:root[data-peach-skin="stealth-imessage"] [data-slot="open-peach-header-action"] { margin-inline-start:auto; margin-inline-end:0; }
`);
console.log("Light Stealth parity + grid pill/chip/blur fixes installed.");


// ── Dec 20: Google Maps for addresses + Light/Dark Stealth composer, header and menu fixes.
{
  const msgDir = path.join(chatDir, "messages/message");
  fs.writeFileSync(path.join(root, "src/lib/peach-maps.ts"), "// Peach: street addresses in chat text, and Google Maps links for them.\n// Conservative on purpose: a house number, an optional direction, a few street-name words, then a\n// street suffix (\"1701 SW. 25 th st # 2\"). Everyday sentences like \"5 more mins on the way\" don't match.\nconst SUFFIX = \"(?:st|street|ave|av|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|ct|court|pl|place|ter|terr|terrace|way|pkwy|parkway|cir|circle|hwy|highway|trl|trail|cswy|causeway|sq|square|row|plaza|plz)\";\nconst DIR = \"(?:north|south|east|west|n\\\\.?\\\\s?e|n\\\\.?\\\\s?w|s\\\\.?\\\\s?e|s\\\\.?\\\\s?w|n|s|e|w)\";\nconst STOP = \"(?:the|a|an|on|in|at|to|my|your|our|his|her|their|for|of|and|or|is|are|be|me|you|i|it|this|that|more|min|mins|minute|minutes|hour|hours|hr|hrs|day|days|way|times?|guys?|ppl|people|bucks?|dollars?)\";\nconst WORD = `(?!${STOP}\\\\b)[a-z0-9][a-z0-9'.]*`;\nconst ADDRESS = new RegExp(\n  `\\\\b\\\\d{1,6}(?:-\\\\d{1,5})?\\\\s+(?:${DIR}\\\\.?\\\\s+)?(?:${WORD}\\\\s+){0,4}?${SUFFIX}\\\\b\\\\.?` +\n    `(?:,?\\\\s*(?:#|apt\\\\.?|unit|ste\\\\.?|suite)\\\\s*[a-z0-9-]+)?` +\n    `(?:,?\\\\s+[a-z][a-z .]{1,30}?,?\\\\s+(?:fl|florida)\\\\b)?(?:,?\\\\s+\\\\d{5})?`,\n  \"i\",\n);\nconst MAP_LINK = /https?:\\/\\/(?:maps\\.apple\\.com|(?:www\\.)?google\\.[a-z.]+\\/maps|maps\\.app\\.goo\\.gl|goo\\.gl\\/maps)\\S*/i;\n\nexport type FoundAddress = { start: number; end: number; text: string };\n\nexport function findAddress(text: string | undefined | null): FoundAddress | null {\n  if (!text) return null;\n  const m = ADDRESS.exec(text);\n  if (!m) return null;\n  const found = m[0].replace(/[\\s,.]+$/, \"\");\n  return { start: m.index, end: m.index + found.length, text: found };\n}\n\nexport function googleMapsUrl(query: string): string {\n  return \"https://www.google.com/maps/search/?api=1&query=\" + encodeURIComponent(query.trim());\n}\n\n/** Google Maps link for a message: its street address, else a maps link's place/coordinates. */\nexport function mapsUrlForText(text: string | undefined | null): string | null {\n  const a = findAddress(text);\n  if (a) return googleMapsUrl(a.text);\n  const link = text ? MAP_LINK.exec(text)?.[0] : undefined;\n  if (!link) return null;\n  try {\n    const u = new URL(link);\n    const coord = u.searchParams.get(\"coordinate\") || u.searchParams.get(\"ll\") || u.searchParams.get(\"q\") || u.searchParams.get(\"query\");\n    return coord ? googleMapsUrl(coord) : link;\n  } catch { return null; }\n}\n");
  fs.writeFileSync(path.join(root, "src/lib/peach-maps.test.ts"), "import { describe, expect, it } from \"vitest\";\nimport { findAddress, mapsUrlForText } from \"./peach-maps.ts\";\n\ndescribe(\"findAddress\", () => {\n  it.each([\"1701 SW. 25 th st # 2\", \"im at 421 Lakeview Drive Apt 101\", \"come to 2200 N Ocean Blvd, Fort Lauderdale, FL 33305\", \"880 NE 69th St unit 4B\", \"1500 Weston Rd\"])(\"finds %s\", (t) => {\n    expect(findAddress(t)).not.toBeNull();\n  });\n  it.each([\"5 more mins on the way\", \"I have 2 cats\", \"$200 for the night\", \"call me 954 555 1234\", \"its 10 minutes away\", \"3 guys at the place\", \"be there in 20\"])(\"ignores %s\", (t) => {\n    expect(findAddress(t)).toBeNull();\n  });\n  it(\"keeps the unit\", () => expect(findAddress(\"1701 SW. 25 th st # 2\")?.text).toBe(\"1701 SW. 25 th st # 2\"));\n});\n\ndescribe(\"mapsUrlForText\", () => {\n  it(\"searches the address in Google Maps\", () =>\n    expect(mapsUrlForText(\"1701 SW. 25 th st # 2\")).toBe(\"https://www.google.com/maps/search/?api=1&query=1701%20SW.%2025%20th%20st%20%23%202\"));\n  it(\"turns a shared Apple Maps pin into Google Maps coordinates\", () =>\n    expect(mapsUrlForText(\"https://maps.apple.com/place?coordinate=26.171022,-80.1234\")).toBe(\"https://www.google.com/maps/search/?api=1&query=26.171022%2C-80.1234\"));\n  it(\"is null for plain chat\", () => expect(mapsUrlForText(\"wyd\")).toBeNull());\n});\n");

  // Tap an address in a text bubble to open it in Google Maps (single tap; double tap still reacts).
  const textPath = path.join(msgDir, "TextMessage.svelte");
  let tm = fs.readFileSync(textPath, "utf8");
  tm = replaceOnce(tm, 'import MessageBubble from "./MessageBubble.svelte";', `import MessageBubble from "./MessageBubble.svelte";
	import { findAddress, googleMapsUrl } from "#lib/peach-maps.ts";
	import { openExternalLink } from "#lib/platform/link-opener.ts";
	import { singleClick } from "./single-click";`);
  tm = replaceOnce(tm, '\tlet { message }: { message: TextMessage["body"] } = $props();', `\tlet { message }: { message: TextMessage["body"] } = $props();
	const place = $derived(findAddress(message.text));
	function openPlace(event: MouseEvent) {
		event.preventDefault();
		if (place) openExternalLink(googleMapsUrl(place.text));
	}`);
  tm = replaceOnce(tm, '\t>{message.text}</span\n\t>', `\t>{#if place}{message.text.slice(0, place.start)}<a
			href={googleMapsUrl(place.text)}
			data-slot="peach-address-link"
			onclick={openPlace}
			{@attach singleClick}
			class="underline underline-offset-2">{place.text}</a
		>{message.text.slice(place.end)}{:else}{message.text}{/if}</span
	>`);
  fs.writeFileSync(textPath, tm);

  // Long press: "Open in Google Maps" first, whenever the message has an address or a maps link.
  const menuPath = path.join(msgDir, "MessageContextMenu.svelte");
  let mm = fs.readFileSync(menuPath, "utf8");
  mm = replaceOnce(mm, 'import FlagIcon from "phosphor-svelte/lib/FlagIcon";', 'import FlagIcon from "phosphor-svelte/lib/FlagIcon";\n\timport MapPinIcon from "phosphor-svelte/lib/MapPinIcon";\n\timport { mapsUrlForText } from "#lib/peach-maps.ts";\n\timport { openExternalLink } from "#lib/platform/link-opener.ts";');
  mm = replaceOnce(mm, '\tconst doubleTapTaken = ', '\tconst peachMapsUrl = $derived(mapsUrlForText(textContent));\n\tconst doubleTapTaken = ');
  mm = replaceOnce(mm, '\t\t{#if onReply}\n', `\t\t{#if peachMapsUrl}
			<Button
				variant="ghost"
				role="menuitem"
				data-slot="peach-open-google-maps"
				onclick={() => {
					const url = peachMapsUrl;
					props.onClose();
					if (url) openExternalLink(url);
				}}
			>
				<MapPinIcon />
				Open in Google Maps
			</Button>
		{/if}
		{#if onReply}
`);
  fs.writeFileSync(menuPath, mm);

  // Shared pins open Google Maps on iPhone too.
  const locPath = path.join(msgDir, "LocationMessage.svelte");
  let lm = fs.readFileSync(locPath, "utf8");
  lm = replaceOnce(lm, 'return `https://maps.apple.com/?ll=${message.lat},${message.lon}&q=${message.lat},${message.lon}`;', 'return `https://www.google.com/maps/search/?api=1&query=${message.lat},${message.lon}`;');
  fs.writeFileSync(locPath, lm);
  const locTest = path.join(msgDir, "LocationMessage.svelte.test.ts");
  fs.writeFileSync(locTest, replaceOnce(fs.readFileSync(locTest, "utf8"),
    '"https://maps.apple.com/?ll=51.507456,-0.127812&q=51.507456,-0.127812"',
    '"https://www.google.com/maps/search/?api=1&query=51.507456,-0.127812"'));
}
fs.appendFileSync(path.join(root, "src/layout.css"), `
/* Paperclip: an early rule forced it white for the old blue button; on the glass circles that made it invisible. */
:root[data-peach-skin="stealth-imessage"] [data-slot="open-peach-attachment"] button svg { color:#3a3a3c!important; fill:#3a3a3c!important; }
:root[data-peach-skin="dark-stealth"] [data-slot="open-peach-attachment"] button svg { color:#e9e9ef!important; fill:#e9e9ef!important; }

/* Send: upstream paints composer icons with the muted grey, so the arrow came out grey on blue. */
:root:is([data-peach-skin="stealth-imessage"],[data-peach-skin="dark-stealth"]) [data-slot="message-composer-field"] button[type="submit"] svg { color:#fff!important; fill:#fff!important; }

/* Centered contact: the name and distance collapsed to zero width (the empty bubble under the photo). */
:root:is([data-peach-skin="stealth-imessage"],[data-peach-skin="dark-stealth"]) [data-slot="open-peach-header-profile"] { width:max-content!important; }
:root:is([data-peach-skin="stealth-imessage"],[data-peach-skin="dark-stealth"]) [data-slot="open-peach-header-profile"] [data-slot="card-header"] > :last-child { width:max-content; max-width:min(62vw,260px); }
:root:is([data-peach-skin="stealth-imessage"],[data-peach-skin="dark-stealth"]) [data-slot="open-peach-header-profile"] :is([role="heading"],[data-slot="card-description"]) { min-width:0; max-width:100%; flex:0 1 auto; }

/* Long-press menu: upstream is always 80% black; Light Stealth gets the light iOS menu. */
:root[data-peach-skin="stealth-imessage"] [data-slot="context-menu-panel"] {
  background:rgba(242,242,247,.9)!important; color:#000;
  -webkit-backdrop-filter:blur(28px) saturate(180%); backdrop-filter:blur(28px) saturate(180%);
  box-shadow:0 0 0 .5px rgba(0,0,0,.08),0 12px 32px rgba(0,0,0,.18);
}
:root[data-peach-skin="stealth-imessage"] [data-slot="context-menu-panel"] > * { color:#000!important; }
:root[data-peach-skin="stealth-imessage"] [data-slot="context-menu-panel"] > * + * { border-top:.5px solid rgba(0,0,0,.1); }

/* Keyboard: ask WebKit for the light keyboard in Light Stealth. */
:root[data-peach-skin="stealth-imessage"] :is(textarea,input) { color-scheme:light; }
`);
console.log("Google Maps for addresses + paperclip/send/header/menu fixes installed.");


// ── Dec 22: back button that always takes the tap, Albums first under the paperclip, notification app link.
// The back circle sits in the iOS swipe-back zone: a tap with a slight sideways wobble started a swipe that
// cancelled itself and took the tap with it. touch-action:none tells the app's swipe code to leave it alone,
// and the button acts on the touch itself instead of waiting for a click.
fs.writeFileSync(path.join(root, "src/lib/peach-back.ts"), `import { goto } from "$app/navigation";
import { navigating } from "$app/state";
import type { Attachment } from "svelte/attachments";

import { goBack } from "#lib/util/history.ts";

const REPEAT_MS = 350;
const RETRY_WINDOW_MS = 4000;
const SLOW_NAVIGATION_MS = 1500;
const SLIDE_OFF_PX = 70;

export function instantBack(parent: string): Attachment<HTMLElement> {
	return (node) => {
		let start: { id: number; x: number; y: number } | null = null;
		let firstAt = Number.NEGATIVE_INFINITY;
		let lastAt = Number.NEGATIVE_INFINITY;

		const go = () => {
			const now = performance.now();
			if (!location.pathname.startsWith(parent + "/")) return;
			if (now - lastAt < REPEAT_MS) return;
			lastAt = now;
			if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
			if (now - firstAt > RETRY_WINDOW_MS) {
				firstAt = now;
				goBack({ fallback: parent });
				return;
			}
			// Tapped again and still here: skip history and go straight to the inbox.
			if (navigating.type !== null && now - firstAt < SLOW_NAVIGATION_MS) return;
			void goto(parent, { replace: true });
		};

		const release = () => {
			start = null;
			delete node.dataset.pressed;
		};
		const onStart = (event: TouchEvent) => {
			const touch = event.changedTouches[0];
			if (!touch || start) return;
			event.preventDefault();
			start = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
			node.dataset.pressed = "";
		};
		const onEnd = (event: TouchEvent) => {
			const from = start;
			const touch = [...event.changedTouches].find(({ identifier }) => identifier === from?.id);
			if (!from || !touch) return;
			event.preventDefault();
			release();
			const dx = touch.clientX - from.x;
			const dy = touch.clientY - from.y;
			if (dx < -SLIDE_OFF_PX || Math.abs(dy) > SLIDE_OFF_PX) return;
			go();
		};

		node.addEventListener("touchstart", onStart, { passive: false });
		node.addEventListener("touchend", onEnd, { passive: false });
		node.addEventListener("touchcancel", release);
		return () => {
			node.removeEventListener("touchstart", onStart);
			node.removeEventListener("touchend", onEnd);
			node.removeEventListener("touchcancel", release);
		};
	};
}
`);
{
  let n = fs.readFileSync(navPath, "utf8");
  n = replaceOnce(n, 'import { topChrome } from "#lib/util/screen-chrome.svelte.ts";', 'import { instantBack } from "#lib/peach-back.ts";\n\timport { topChrome } from "#lib/util/screen-chrome.svelte.ts";');
  n = replaceOnce(n, '\t\tclass="-me-2 flex h-full w-19 items-center justify-center rounded-full -outline-offset-2"\n\t>', '\t\tclass="-me-2 flex h-full w-19 items-center justify-center rounded-full -outline-offset-2"\n\t\t{@attach instantBack("/chat")}\n\t>');
  fs.writeFileSync(navPath, n);

  // Paperclip: Albums is the first tab and the one that opens; Media is second.
  const menuPath = path.join(dir, "attachments/ComposerAttachmentsMenu.svelte");
  let m = fs.readFileSync(menuPath, "utf8");
  m = replaceOnce(m, 'let selectedTab = $state<Tab>("media");', 'let selectedTab = $state<Tab>("albums");');
  const tabMarkup = (value) => {
    const found = m.match(new RegExp(`\\t\\t\\t<MediaSheetTab value="${value}">[\\s\\S]*?</MediaSheetTab>\\n`));
    if (!found) throw new Error("Unexpected upstream source: attachment tab " + value);
    return found[0];
  };
  const mediaTab = tabMarkup("media"), albumsTabMarkup = tabMarkup("albums");
  m = replaceOnce(m, mediaTab + albumsTabMarkup, albumsTabMarkup + mediaTab);
  fs.writeFileSync(menuPath, m);

  // Sideloaded copies get notifications through the free companion app: link straight to its install page.
  peachPatch("src/routes/(protected)/(navbar)/settings/(subpage)/app/notifications/HelperFastModeSetting.svelte", '"https://opengrind.org/guides/notifications#ios"', '"https://testflight.apple.com/join/8buEYddV"');
  peachPatch("src/routes/(protected)/(navbar)/settings/(subpage)/app/notifications/HelperFastModeSetting.svelte", '{t("common.actions.learnMore")}', 'Get it on TestFlight');
}
fs.appendFileSync(path.join(root, "src/layout.css"), `
/* Back: 48px circle, and the tap area reaches the screen corner and past the circle on every side. */
[data-slot="open-peach-chat-header"] a[href="/chat"] { position:relative; touch-action:none; -webkit-touch-callout:none; -webkit-user-drag:none; }
[data-slot="open-peach-chat-header"] a[href="/chat"]::before { content:""; position:absolute; inset:-40px -28px -18px -14px; }
:root:is([data-peach-skin="stealth-imessage"],[data-peach-skin="dark-stealth"]) [data-slot="open-peach-chat-header"] a[href="/chat"] { flex:0 0 48px!important; width:48px!important; min-width:48px!important; height:48px!important; transition:transform .12s; }
:root:is([data-peach-skin="stealth-imessage"],[data-peach-skin="dark-stealth"]) [data-slot="open-peach-chat-header"] a[href="/chat"] svg { width:26px!important; height:26px!important; }
[data-slot="open-peach-chat-header"] a[href="/chat"][data-pressed] { transform:scale(.9); opacity:.75; }
`);
console.log("Instant back button, Albums-first paperclip and notification app link installed.");

// ── Dec 22: send button acts on the touch itself too, with a bigger circle and tap area.
fs.writeFileSync(path.join(root, "src/lib/peach-send.ts"), `import type { Attachment } from "svelte/attachments";

const SLIDE_OFF_PX = 40;

/** Submits on touch release, so a wobbly tap or a moving keyboard can't lose it. Slide off to cancel. */
export const instantSubmit: Attachment<HTMLElement> = (node) => {
	if (!(node instanceof HTMLButtonElement)) return;
	let start: { id: number; x: number; y: number } | null = null;

	const release = () => {
		start = null;
		delete node.dataset.pressed;
	};
	const onStart = (event: TouchEvent) => {
		const touch = event.changedTouches[0];
		if (!touch || start || node.disabled) return;
		// Also keeps the text field focused, so the keyboard stays up.
		event.preventDefault();
		start = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
		node.dataset.pressed = "";
	};
	const onEnd = (event: TouchEvent) => {
		const from = start;
		const touch = [...event.changedTouches].find(({ identifier }) => identifier === from?.id);
		if (!from || !touch) return;
		event.preventDefault();
		release();
		if (Math.hypot(touch.clientX - from.x, touch.clientY - from.y) > SLIDE_OFF_PX) return;
		if (!node.disabled) node.form?.requestSubmit(node);
	};

	node.addEventListener("touchstart", onStart, { passive: false });
	node.addEventListener("touchend", onEnd, { passive: false });
	node.addEventListener("touchcancel", release);
	return () => {
		node.removeEventListener("touchstart", onStart);
		node.removeEventListener("touchend", onEnd);
		node.removeEventListener("touchcancel", release);
	};
};
`);
{
  const submitPath = path.join(dir, "ComposerSubmitButton.svelte");
  let s = fs.readFileSync(submitPath, "utf8");
  s = replaceOnce(s, 'import { t } from "#lib/i18n/index.ts";', 'import { t } from "#lib/i18n/index.ts";\n\timport { instantSubmit } from "#lib/peach-send.ts";');
  s = replaceOnce(s, '\tkeepsSoftKeyboardUp\n', '\tkeepsSoftKeyboardUp\n\t{@attach instantSubmit}\n');
  fs.writeFileSync(submitPath, s);
}
fs.appendFileSync(path.join(root, "src/layout.css"), `
/* Send: 38px circle (was 32), and the tap area runs past it to the screen edge. It stops short of the sparkle on the left. */
[data-slot="message-composer-field"] button[type="submit"] { touch-action:none; -webkit-touch-callout:none; }
[data-slot="message-composer-field"] button[type="submit"]::before { content:""; position:absolute; inset:-10px -16px -14px -2px; }
:root:is([data-peach-skin="stealth-imessage"],[data-peach-skin="dark-stealth"]) [data-slot="message-composer-field"] button[type="submit"] { padding:3px!important; transition:transform .12s; }
:root:is([data-peach-skin="stealth-imessage"],[data-peach-skin="dark-stealth"]) [data-slot="message-composer-field"] button[type="submit"] svg { width:21px!important; height:21px!important; }
[data-slot="message-composer-field"] button[type="submit"][data-pressed] { transform:scale(.88); opacity:.8; }
`);
console.log("Instant send button installed.");

// ── Dec 22: ✦ over typed text, times only after a gap, Sniffies screen, light keyboard.
// 1) ✦ with text already typed: window.confirm() never shows in the iOS web view, so it silently did nothing.
//    Now the draft goes in and an Undo brings the typed text back.
{
  let b = fs.readFileSync(buttonPath, "utf8");
  b = replaceOnce(b, '  import { onDestroy } from "svelte";', '  import { onDestroy } from "svelte";\n  import { toast } from "svelte-sonner";');
  b = replaceOnce(b, '    if (oldDraft.trim() && !window.confirm("Replace your existing draft with a Peach suggestion?")) return;\n', '');
  b = replaceOnce(b, 'if (reply) { generatedDraft = reply; onDraft(reply); }', `if (reply) {
        generatedDraft = reply; onDraft(reply);
        if (oldDraft.trim()) toast("Peach replaced what you typed", { duration: 8000, action: { label: "Undo", onClick: () => { if (!destroyed && draft === reply) onDraft(oldDraft); } } });
      }`);
  fs.writeFileSync(buttonPath, b);

  // 2) A time shows on the newest message, before a 15 minute gap, at the end of a day, and on anything unsent.
  const listPath = path.join(chatDir, "messages/MessagesList.svelte");
  let l = fs.readFileSync(listPath, "utf8");
  l = replaceOnce(l, '{#each chronological as message (message.messageId)}\n', `{#each chronological as message, position (message.messageId)}
		{@const nextMessage = chronological[position + 1]}
		{@const showTime =
			nextMessage === undefined ||
			message.status !== "sent" ||
			nextMessage.timestamp - message.timestamp >= 15 * 60 * 1000 ||
			layoutByMessageId.get(nextMessage.messageId)?.dayStart !== undefined}
`);
  l = replaceOnce(l, '\t\t\t{dayStart}\n\t\t\tstatus={message.status}', '\t\t\t{dayStart}\n\t\t\t{showTime}\n\t\t\tstatus={message.status}');
  fs.writeFileSync(listPath, l);
  const messagePath = path.join(chatDir, "messages/message/Message.svelte");
  let m = fs.readFileSync(messagePath, "utf8");
  m = replaceOnce(m, '\t\tdayStart,\n\t\tstatus,', '\t\tdayStart,\n\t\tshowTime = true,\n\t\tstatus,');
  m = replaceOnce(m, '\t\tdayStart?: number;\n\t\tstatus?:', '\t\tdayStart?: number;\n\t\tshowTime?: boolean;\n\t\tstatus?:');
  m = replaceOnce(m, '\t\t\tclass={[\n\t\t\t\t"mx-3 mt-0.5 text-xs text-muted-foreground",\n\t\t\t\t{ "text-right": isOut },\n\t\t\t]}', '\t\t\tclass={showTime\n\t\t\t\t? ["mx-3 mt-0.5 text-xs text-muted-foreground", { "text-right": isOut }]\n\t\t\t\t: "sr-only"}');
  fs.writeFileSync(messagePath, m);

  // 3) Native side: Sniffies screen (own web view, Peach in an isolated script world) and light/dark chrome.
  fs.copyFileSync(new URL("./peach_native.rs", import.meta.url), path.join(root, "src-tauri/src/peach_native.rs"));
  fs.copyFileSync(new URL("./peach_sniffies_bar.js", import.meta.url), path.join(root, "src-tauri/src/peach_sniffies_bar.js"));
  fs.copyFileSync(new URL("./peach_alerts.rs", import.meta.url), path.join(root, "src-tauri/src/peach_alerts.rs"));
  peachPatch("src-tauri/src/lib.rs", 'mod photo;\n', '#[cfg(target_os = "ios")]\nmod peach_alerts;\n#[cfg(target_os = "ios")]\nmod peach_native;\nmod photo;\n');
  peachPatch("src-tauri/src/lib.rs", '            system_gestures::back_swipe::set_back_swipe_armed,\n', `            system_gestures::back_swipe::set_back_swipe_armed,
            #[cfg(target_os = "ios")]
            peach_native::peach_sniffies_show,
            #[cfg(target_os = "ios")]
            peach_native::peach_sniffies_open,
            #[cfg(target_os = "ios")]
            peach_native::peach_light_interface,
            #[cfg(target_os = "ios")]
            peach_native::peach_sniffies_chat,
            #[cfg(target_os = "ios")]
            peach_alerts::peach_sniffies_wanted,
            #[cfg(target_os = "ios")]
            peach_alerts::peach_push_offered,
            #[cfg(target_os = "ios")]
            peach_alerts::peach_push_accept,
            #[cfg(target_os = "ios")]
            peach_alerts::peach_push_declined,
`);
  // Sniffies alerts: start with the app, share its one background refresh, show while open, and open on tap.
  peachPatch("src-tauri/src/lib.rs", '            api::push::ios::install();\n', '            api::push::ios::install();\n            #[cfg(target_os = "ios")]\n            peach_alerts::install(app.handle());\n');
  peachPatch("src-tauri/src/api/push/helper/ios/refresh.rs", 'pub(in crate::api::push) fn submit(due_seconds: i64) {\n', 'pub(in crate::api::push) fn submit(due_seconds: i64) {\n\tlet due_seconds = crate::peach_alerts::earliest(due_seconds);\n');
  peachPatch("src-tauri/src/api/push/ios.rs", 'pub async fn refreshed() -> bool {\n', 'pub fn ask_for_refresh(due_seconds: i64) {\n\thelper::ios::refresh::submit(due_seconds);\n}\n\npub async fn refreshed() -> bool {\n\tcrate::peach_alerts::refresh_began();\n');
  // Grindr's signup first: iOS gives about 30 seconds, and a slow Sniffies check used to eat them.
  peachPatch("src-tauri/src/api/push/ios.rs", '\trefreshed.unwrap_or(false)\n', '\tcrate::peach_alerts::refreshed().await;\n\trefreshed.unwrap_or(false)\n');
  peachPatch("src-tauri/src/api/push/ios.rs", '\t\t\tlet presented = match delivery::this_build() {\n', `\t\t\tif crate::peach_alerts::is_ours(
				&notification.request().identifier().to_string(),
			) {
				completion.call((UNNotificationPresentationOptions::Banner
					| UNNotificationPresentationOptions::List
					| UNNotificationPresentationOptions::Sound,));
				return;
			}
			let presented = match delivery::this_build() {
`);
  peachPatch("src-tauri/src/api/push/ios.rs", '\t\t\tmatch delivery::this_build() {\n\t\t\t\tSome(IosDelivery::Direct) => direct::tapped(response),\n', `\t\t\tif crate::peach_alerts::tapped(
				&response.notification().request().identifier().to_string(),
			) {
				completion.call(());
				return;
			}
			match delivery::this_build() {
				Some(IosDelivery::Direct) => direct::tapped(response),
`);
  peachPatch("src-tauri/src/background_task/ios.rs", '\t\t\t\t\t\t|mtm, _| backgrounded(mtm),\n', '\t\t\t\t\t\t|mtm, _| {\n\t\t\t\t\t\t\tcrate::peach_alerts::left(mtm);\n\t\t\t\t\t\t\tbackgrounded(mtm);\n\t\t\t\t\t\t},\n');
  // Links from the Peach Alerts web app: its own scheme, so a stock Open Grind on the same phone can't catch them.
  for (const plist of ["src-tauri/Info.ios.plist", "src-tauri/gen/apple/open-grind_iOS/Info.plist"]) {
    peachPatch(plist, '\t\t\t\t<string>opengrind</string>\n', '\t\t\t\t<string>opengrind</string>\n\t\t\t\t<string>peachapp</string>\n');
  }
  peachPatch("src-tauri/src/api/push/helper/ios.rs", '\ttao::platform::ios::set_open_url_handler(move |url| {\n', '\ttao::platform::ios::set_open_url_handler(move |url| {\n\t\tif crate::peach_alerts::opened(url) {\n\t\t\treturn;\n\t\t}\n');
  // Without this key iOS kills the app when a page offers "Take Photo".
  peachPatch("src-tauri/Info.ios.plist", '\t<key>NSLocationWhenInUseUsageDescription</key>', '\t<key>NSCameraUsageDescription</key>\n\t<string>Peach uses your camera when you take a photo to send in Sniffies.</string>\n\t<key>NSLocationWhenInUseUsageDescription</key>');
  fs.writeFileSync(path.join(root, "src/lib/peach-sniffies.ts"), `import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { toast } from "svelte-sonner";

import { loadPeachSettings } from "#lib/peach-settings.ts";
import { currentPlatform } from "#lib/platform/os.ts";

const PEACH_SCRIPT = "https://peach-shadow-updates.vercel.app/peach/peach.user.js";
const SCRIPT_TIMEOUT_MS = 15_000;

let opening = false;

async function peachScript(): Promise<string | null> {
	try {
		const response = await fetch(PEACH_SCRIPT, { credentials: "omit", signal: AbortSignal.timeout(SCRIPT_TIMEOUT_MS) });
		const source = response.ok ? await response.text() : "";
		return source.includes("==UserScript==") ? source : null;
	} catch (error) {
		console.error(error);
		return null;
	}
}

async function peachToken(): Promise<string | null> {
	try {
		return (await loadPeachSettings()).config?.token ?? null;
	} catch (error) {
		console.error(error);
		return null;
	}
}

/** A tapped Sniffies alert opens its chat, also when the tap is what started the app. */
export function followSniffiesAlerts(): () => void {
	if (currentPlatform() !== "ios") return () => {};
	const connect = async () => {
		const waiting = "peach-push";
		toast.loading("Signing up for Sniffies alerts", { id: waiting, duration: Infinity });
		try {
			await invoke("peach_push_accept");
			toast.success("Sniffies alerts are on. Peach Alerts will show them.", { id: waiting, duration: 6000 });
		} catch (error) {
			toast.error(String(error), { id: waiting, duration: 12000, action: { label: "Try again", onClick: () => void connect() } });
		}
	};
	const open = async () => {
		if (await invoke<boolean>("peach_push_offered")) {
			toast("Send your Sniffies alerts to Peach Alerts?", {
				id: "peach-push",
				description: "Only say yes if you just tapped Connect there.",
				duration: Infinity,
				action: { label: "Turn on", onClick: (event: MouseEvent) => { event.preventDefault(); void connect(); } },
				cancel: { label: "No", onClick: () => void invoke("peach_push_declined").catch(console.error) },
			});
		}
		const profile = await invoke<string | null>("peach_sniffies_wanted");
		if (profile === null) return;
		await openSniffies();
		if (profile) await invoke("peach_sniffies_chat", { profile });
	};
	const listening = listen("peach-open-sniffies", () => void open().catch(console.error));
	void open().catch(console.error);
	return () => void listening.then((stop) => stop()).catch(console.error);
}

export async function openSniffies(): Promise<void> {
	if (opening || currentPlatform() !== "ios") return;
	opening = true;
	const waiting = "peach-sniffies";
	try {
		if (await invoke<boolean>("peach_sniffies_show")) return;
		toast.loading("Opening Sniffies with Peach", { id: waiting });
		const [script, token] = await Promise.all([peachScript(), peachToken()]);
		await invoke("peach_sniffies_open", { script, token });
		toast.dismiss(waiting);
		if (script === null) toast.error("Peach didn't load, so this is plain Sniffies. Close Peach fully and try again.");
	} catch (error) {
		console.error(error);
		toast.error("Couldn't open Sniffies: " + String(error), { id: waiting });
	} finally {
		opening = false;
	}
}
`);
  const barPath = path.join(root, "src/lib/components/shared/NavBar.svelte");
  let n = fs.readFileSync(barPath, "utf8");
  n = replaceOnce(n, '\timport FireIcon from "phosphor-svelte/lib/FireIcon";', '\timport FireIcon from "phosphor-svelte/lib/FireIcon";\n\timport MapTrifoldIcon from "phosphor-svelte/lib/MapTrifoldIcon";');
  n = replaceOnce(n, '\timport { softKeyboardShrinksPage }', '\timport { openSniffies } from "#lib/peach-sniffies.ts";\n\timport { softKeyboardShrinksPage }');
  n = replaceOnce(n, '"interest", "inbox", "me"] as const', '"interest", "inbox", "sniffies", "me"] as const');
  n = replaceOnce(n, `					{@render dot(t("shell.navBar.a11y.unreadMessages"))}
				{/if}
			</a>
`, `					{@render dot(t("shell.navBar.a11y.unreadMessages"))}
				{/if}
			</a>
			<a
				href="https://sniffies.com/"
				data-slot="peach-sniffies-tab"
				data-active={false}
				onclick={(event) => {
					event.preventDefault();
					void openSniffies();
				}}
				{@attach tabs.item("sniffies")}
			>
				<MapTrifoldIcon weight="fill" />
				{@render label("Sniffies")}
			</a>
`);
  fs.writeFileSync(barPath, n);

  const shellPath = path.join(root, "src/routes/(protected)/+layout.svelte");
  let shell = fs.readFileSync(shellPath, "utf8");
  shell = replaceOnce(shell, '\timport { startOnlineHeartbeat }', '\timport { followSniffiesAlerts } from "#lib/peach-sniffies.ts";\n\timport { startOnlineHeartbeat }');
  shell = replaceOnce(shell, '\t$effect(() => listenForMedia());\n', '\t$effect(() => listenForMedia());\n\t$effect(() => followSniffiesAlerts());\n');
  fs.writeFileSync(shellPath, shell);

  // 4) Light Stealth: light keyboard and dark status bar text, from the system rather than CSS.
  let a = fs.readFileSync(path.join(root, "src/lib/peach-appearance.ts"), "utf8");
  a = replaceOnce(a, 'document.documentElement.dataset.peachSkin=skin;', 'document.documentElement.dataset.peachSkin=skin; matchNativeChrome(skin);');
  a = `import { invoke } from "@tauri-apps/api/core";
import { currentPlatform } from "#lib/platform/os.ts";
function matchNativeChrome(skin: PeachSkinId) {
	try {
		if (currentPlatform() !== "ios") return;
		void invoke("peach_light_interface", { light: skin === "stealth-imessage" }).catch(console.error);
	} catch (error) { console.error(error); }
}
` + a;
  fs.writeFileSync(path.join(root, "src/lib/peach-appearance.ts"), a);
}
console.log("Peach Undo, gap-only times, Sniffies screen and light keyboard installed.");

// Play, pause, stop and Next for the Grindr inbox (patches/play). Ed still sends every message himself.
{
  // Words written under a photo or an album are words too.
  const replySource = fs.readFileSync(clientPath, "utf8");
  const oldText = '"text" in m.body && typeof m.body.text === "string" ? m.body.text : "";';
  fs.writeFileSync(clientPath, replaceOnce(replySource, oldText, oldText.replace(': "";', ': wordsUnderMedia(m.body);'))
    + `
function wordsUnderMedia(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const b = body as Record<string, unknown>;
  const words = b.photoContentReply ?? b.albumContentReply;
  return typeof words === "string" ? words : "";
}
`);
  const from = (name) => fs.readFileSync(new URL("./play/" + name, import.meta.url), "utf8");
  fs.writeFileSync(path.join(root, "src/lib/peach-play.svelte.ts"), from("peach-play.svelte.ts"));
  fs.writeFileSync(path.join(root, "src/lib/peach-queue-options.ts"), from("peach-queue-options.ts"));
  const chatDir = path.join(root, "src/routes/(protected)/chat");
  fs.writeFileSync(path.join(chatDir, "PeachPlayBar.svelte"), from("PeachPlayBar.svelte"));
  const screenPath = path.join(chatDir, "[conversationId]/ConversationScreen.svelte");
  let screen = fs.readFileSync(screenPath, "utf8");
  screen = replaceOnce(screen, '\timport ConversationMessages from "./messages/ConversationMessages.svelte";', '\timport ConversationMessages from "./messages/ConversationMessages.svelte";\n\timport { peachPlay } from "#lib/peach-play.svelte.ts";\n\timport PeachPlayBar from "../PeachPlayBar.svelte";');
  // The bar is 48px tall and sits 8px above the composer: keep his last message above it.
  screen = replaceOnce(screen, "\t<ConversationMessages\n\t\t{composerHeight}\n", "\t<ConversationMessages\n\t\tcomposerHeight={composerHeight + (!leaving && peachPlay.covers(conversationState.conversationId) ? 56 : 0)}\n");
  screen = replaceOnce(screen, "\t<MessageComposer\n", "\t{#if !leaving}<PeachPlayBar chat={conversationState} {composer} bottom={composerHeight} />{/if}\n\t<MessageComposer\n");
  fs.writeFileSync(screenPath, screen);
  const inboxPath = path.join(chatDir, "+layout@(protected).svelte");
  let inbox = fs.readFileSync(inboxPath, "utf8");
  inbox = replaceOnce(inbox, '\timport ConversationsList from "./ConversationsList.svelte";', '\timport ConversationsList from "./ConversationsList.svelte";\n\timport PeachPlayBar from "./PeachPlayBar.svelte";');
  inbox = replaceOnce(inbox, '\t\t\t\t\t<ConversationsList {covered} filtersLocked={uncovering} />\n', '\t\t\t\t\t<ConversationsList {covered} filtersLocked={uncovering} />\n\t\t\t\t\t{#if !covered}<PeachPlayBar />{/if}\n');
  fs.writeFileSync(inboxPath, inbox);
}
console.log("Peach Play installed for the Grindr inbox.");

// He asks for nudes: every album goes (patches/auto-nudes).
{
  const from = (name) => fs.readFileSync(new URL("./auto-nudes/" + name, import.meta.url), "utf8");
  fs.writeFileSync(path.join(root, "src/lib/peach-nude-ask.ts"), from("peach-nude-ask.ts"));
  fs.writeFileSync(path.join(root, "src/lib/peach-auto-nudes.svelte.ts"), from("peach-auto-nudes.svelte.ts"));
  fs.writeFileSync(path.join(peachSettingsDir, "PeachAutoNudesSetting.svelte"), from("PeachAutoNudesSetting.svelte"));
  const settings = path.join(peachSettingsDir, "+page.svelte");
  const page = fs.readFileSync(settings, "utf8").replace('<script lang="ts">\n', '<script lang="ts">\n    import PeachAutoNudesSetting from "./PeachAutoNudesSetting.svelte";\n');
  fs.writeFileSync(settings, page.trimEnd() + "\n\n<PeachAutoNudesSetting />\n");
  peachPatch("src/lib/chat/conversations-context.svelte.ts", 'import { announceMessage } from "#lib/push/announce.ts";', 'import { peachAutoNudes } from "#lib/peach-auto-nudes.svelte.ts";\nimport { announceMessage } from "#lib/push/announce.ts";');
  peachPatch("src/lib/chat/conversations-context.svelte.ts", '\t\t\t\tif (inView) return;\n', '\t\t\t\tpeachAutoNudes.arrived(message, profileId);\n\t\t\t\tif (inView) return;\n');
}
console.log("Peach sends albums when he asks for nudes.");

installNeedsReply(root);
console.log("Peach Needs Reply inbox filter installed.");

// Photos in a chat: one viewer for the whole chat, so he can swipe between them like an album. Upstream gives
// every photo its own one-photo viewer. Expiring photos stay out: opening one spends a view.
{
  peachPatch("src/lib/util/photoswipe/gallery-lightbox.ts", 'function scaleThumbSize({', `/** Like applyThumbnailHandoff, but for one photo among many: only the one on screen hides. */
function applyChatPhotoHandoff({
	lightbox,
	gallery,
}: {
	lightbox: PhotoSwipeLightbox;
	gallery: HTMLElement;
}): void {
	let opened: HTMLElement | undefined;
	let hidden: HTMLElement | undefined;
	const current = () => {
		const pswp = lightbox.pswp;
		return pswp?.getItemData(pswp.currIndex).element;
	};
	const show = () => {
		if (hidden) hidden.style.visibility = "";
		hidden = undefined;
	};
	const hide = () => {
		show();
		hidden = current();
		if (hidden) hidden.style.visibility = "hidden";
	};
	lightbox.on("openingAnimationStart", () => {
		opened = current();
		hide();
	});
	lightbox.on("openingAnimationEnd", show);
	// Close onto the photo he swiped to, not the one he tapped.
	lightbox.on("close", () => {
		const photo = current();
		if (photo?.isConnected && photo !== opened)
			photo.scrollIntoView({ block: "center", behavior: "instant" });
	});
	lightbox.on("closingAnimationStart", hide);
	lightbox.on("closingAnimationEnd", show);
	lightbox.on("destroy", () => {
		show();
		if (gallery.contains(document.activeElement))
			current()?.focus({ preventScroll: true });
	});
}

function scaleThumbSize({`);
  const g = "src/lib/util/photoswipe/gallery-lightbox.ts";
  peachPatch(g, '\tcroppedThumbs,\n}: {\n\tlightbox: PhotoSwipeLightbox;\n\tgallery: HTMLElement;\n\tthumbScale: number;\n\tcroppedThumbs: boolean;\n}) {', '\tcroppedThumbs,\n\twholeChat,\n}: {\n\tlightbox: PhotoSwipeLightbox;\n\tgallery: HTMLElement;\n\tthumbScale: number;\n\tcroppedThumbs: boolean;\n\twholeChat: boolean;\n}) {');
  peachPatch(g, '\tapplyThumbnailHandoff({ lightbox, gallery });\n', '\tif (wholeChat) applyChatPhotoHandoff({ lightbox, gallery });\n\telse applyThumbnailHandoff({ lightbox, gallery });\n');
  peachPatch(g, '\tcroppedThumbs = false,\n}: {\n\tgallery: HTMLElement;\n\tthumbScale?: number;\n\tcroppedThumbs?: boolean;\n}', '\tcroppedThumbs = false,\n\twholeChat = false,\n}: {\n\tgallery: HTMLElement;\n\tthumbScale?: number;\n\tcroppedThumbs?: boolean;\n\twholeChat?: boolean;\n}');
  peachPatch(g, '\t\t\t\tchildren: "a[href]",', '\t\t\t\tchildren: wholeChat ? "a[href][data-chat-photo]" : "a[href]",');
  peachPatch(g, 'configure({ lightbox, gallery, thumbScale, croppedThumbs });', 'configure({\n\t\t\t\tlightbox,\n\t\t\t\tgallery,\n\t\t\t\tthumbScale,\n\t\t\t\tcroppedThumbs,\n\t\t\t\twholeChat,\n\t\t\t});');
  const messages = "src/routes/(protected)/chat/[conversationId]/messages/";
  peachPatch(messages + "message/ImageMessage.svelte", '\t\tif (!gallery) return;\n', '\t\tif (!gallery) return;\n\t\t// The chat\'s own viewer opens this one. Only the copy in the long-press menu needs its own.\n\t\tif (!media.clone && gallery.closest("[data-chat-gallery]")) return;\n');
  peachPatch(messages + "message/ImageMessage.svelte", '\t\tclass="item relative block"\n', '\t\tdata-chat-photo={media.clone ? undefined : ""}\n\t\tclass="item relative block"\n');
  peachPatch(messages + "MessagesList.svelte", '<div class="flex flex-col gap-1 empty:hidden" {@attach roving.container}>', '<div\n\tclass="flex flex-col gap-1 empty:hidden"\n\tdata-chat-gallery\n\t{@attach roving.container}\n\t{@attach (gallery: HTMLElement) =>\n\t\tattachGalleryLightbox({ gallery, wholeChat: true })}\n>');
  peachPatch(messages + "MessagesList.svelte", '\timport { focusIsLost }', '\timport { attachGalleryLightbox } from "#lib/util/photoswipe/gallery-lightbox.ts";\n\timport { focusIsLost }');
  console.log("Chat photos swipe like an album.");
}

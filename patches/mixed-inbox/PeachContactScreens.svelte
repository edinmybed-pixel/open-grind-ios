<script lang="ts">
	import CaretLeftIcon from "phosphor-svelte/lib/CaretLeftIcon";
	import { goto } from "$app/navigation";

	import { getProfile } from "#lib/api/users/profiles.ts";
	import { matureContentCovered } from "#lib/components/mature-content/mature-content.ts";
	import { sexualPositions } from "#lib/model/users/profiles.ts";
	import { contacts, decoys, profilePhotos, sentPhotos, type Contact, type Photo } from "#lib/peach-contacts.svelte.ts";
	import { openSniffiesChat } from "#lib/peach-sniffies.ts";
	import { dismissOnBackGesture } from "#lib/platform/back-gesture-event.svelte.ts";
	import { openLightbox } from "#lib/util/photoswipe/index.ts";
	import PeachDecoyAvatar from "./PeachDecoyAvatar.svelte";

	const peek = $derived(contacts.peek);
	const gallery = $derived(contacts.gallery);
	const card = $derived(contacts.card);
	let profile = $state.raw<Photo[]>([]);
	let sent = $state.raw<Photo[]>([]);
	let next = $state<string | null>(null);
	let loading = $state(false);
	let failed = $state(false);
	let viewer: AbortController | null = null;
	let more = $state<string[]>([]);
	let editing = $state(false);
	let newName = $state("");
	const covered = $derived(matureContentCovered());

	async function loadSent(who: Contact, from: string | null) {
		loading = true;
		try {
			const page = await sentPhotos(who, from);
			if (contacts.gallery !== who) return;
			const known = new Set(sent.map((photo) => photo.full));
			sent = [...sent, ...page.sent.filter((photo) => !known.has(photo.full))];
			next = page.next;
		} catch (error) {
			console.error(error);
			failed = true;
		} finally {
			if (contacts.gallery === who) loading = false;
		}
	}
	$effect(() => {
		const who = gallery;
		profile = [];
		sent = [];
		next = null;
		failed = false;
		if (!who) return;
		void profilePhotos(who)
			.then((photos) => { if (contacts.gallery === who) profile = photos; })
			.catch((error) => { console.error(error); if (contacts.gallery === who) failed = true; });
		void loadSent(who, null);
		return () => viewer?.abort();
	});
	$effect(() => {
		const who = card;
		more = [];
		editing = false;
		if (!who || who.app !== "G") return;
		void getProfile(Number(who.profileId)).then((him) => {
			if (contacts.card !== who) return;
			const position = him.sexualPosition ? (sexualPositions as Record<number, string>)[him.sexualPosition] : null;
			more = [
				[him.showAge ? him.age : null, position?.toLowerCase()].filter(Boolean).join(" · "),
				[him.height ? `${Math.floor(him.height / 30.48)}'${Math.round((him.height % 30.48) / 2.54)}` : null, him.weight ? `${Math.round(him.weight / 453.592)} lb` : null].filter(Boolean).join(" · "),
			].filter(Boolean);
		}).catch(console.error);
	});
	$effect(() => {
		// Coming back lands on the list, not on his photos.
		const hide = () => { if (document.hidden) contacts.close(); };
		document.addEventListener("visibilitychange", hide);
		decoys.tellAlerts();
		return () => document.removeEventListener("visibilitychange", hide);
	});
	dismissOnBackGesture({ active: () => gallery !== null, dismiss: () => (contacts.gallery = null), layer: "overlay" });
	dismissOnBackGesture({ active: () => card !== null && gallery === null, dismiss: () => (contacts.card = null), layer: "overlay" });

	function view(index: number) {
		viewer?.abort();
		viewer = new AbortController();
		void openLightbox({
			items: [...profile, ...sent].map((photo) => ({ src: photo.full, msrc: photo.thumb })),
			index,
			signal: viewer.signal,
			onClosed: () => {},
		}).catch(console.error);
	}
	function openChat(who: Contact) {
		contacts.close();
		if (who.app === "S") void openSniffiesChat(who.profileId);
		else if (who.conversationId) void goto(`/chat/${who.conversationId}`);
	}
	function saveName() {
		if (card) decoys.rename(card.key, newName);
		editing = false;
	}
	const chat = $derived(card?.inbox?.entries.find((entry) => entry.data.conversationId === card.conversationId)?.data);
</script>

{#snippet grid(title: string, photos: Photo[], offset: number)}
	{#if photos.length > 0}
		<h2>{title}</h2>
		<div class="grid">
			{#each photos as photo, i (photo.full)}
				<button type="button" aria-label="{title} photo {i + 1}" onclick={() => view(offset + i)}>
					<img src={photo.thumb} alt="" loading="lazy" draggable="false" referrerpolicy="no-referrer" />
				</button>
			{/each}
		</div>
	{/if}
{/snippet}

{#if card}
	<section class="screen" data-slot="peach-decoy-card" aria-label="Contact">
		<div class="top">
			<button type="button" class="round" aria-label="Back" onclick={() => (contacts.card = null)}><CaretLeftIcon size={22} weight="bold" /></button>
			<div class="big"><PeachDecoyAvatar who={card} /></div>
			{#if editing}
				<button type="button" class="round" onclick={saveName}>Done</button>
			{:else}
				<button type="button" class="round" onclick={() => { newName = decoys.name(card.key); editing = true; }}>Edit</button>
			{/if}
		</div>
		{#if editing}
			<input class="rename" aria-label="Contact name" maxlength={40} bind:value={newName} onkeydown={(event) => { if (event.key === "Enter") saveName(); }} />
		{:else}
			<h1>{decoys.name(card.key)}</h1>
		{/if}
		<div class="group notes"><small>notes</small>
			{#if card.info}<p>({card.info})</p>{/if}
			{#each more as line (line)}<p>({line})</p>{/each}
		</div>
		<div class="group"><button type="button" class="line" onclick={() => openChat(card)}>Message</button></div>
		<div class="group"><div class="line"><span>Line</span><span class="quiet">{card.app}</span></div></div>
		{#if card.app === "G"}
			<div class="group">
				{#if chat && card.inbox}
					<label class="line">Hide Alerts <input type="checkbox" checked={chat.muted} onchange={(event) => void card.inbox?.setMuted({ conversationIds: [chat.conversationId], muted: event.currentTarget.checked })} /></label>
					<label class="line">Keep at Top <input type="checkbox" checked={chat.pinned} onchange={(event) => void card.inbox?.setPinned({ conversationIds: [chat.conversationId], pinned: event.currentTarget.checked })} /></label>
				{/if}
				<button type="button" class="line" onclick={() => { const id = card.profileId; contacts.close(); void goto(`/profile/${id}`); }}>Full Profile</button>
			</div>
		{/if}
	</section>
{/if}

{#if gallery}
	<section class="screen over" data-slot="peach-decoy-gallery" aria-label="Photos">
		<div class="top">
			<button type="button" class="round" aria-label="Back" onclick={() => (contacts.gallery = null)}><CaretLeftIcon size={22} weight="bold" /></button>
			<button type="button" class="who" onclick={() => { const who = gallery; contacts.gallery = null; contacts.card = who; }}>
				<strong>Photos</strong><em>({decoys.name(gallery.key)})</em>
			</button>
			<span class="round blank"></span>
		</div>
		{#if covered}
			<p class="note">Photos are covered. Turn on mature content in Settings to see them.</p>
		{:else}
			{@render grid("Profile", profile, 0)}
			{@render grid("Sent to you", sent, profile.length)}
			{#if loading}<p class="note" role="status">Loading…</p>
			{:else if next !== null}<button type="button" class="note older" onclick={() => { if (gallery) void loadSent(gallery, next); }}>Look for older ones</button>
			{:else if profile.length + sent.length === 0 && !failed}<p class="note">No photos yet</p>{/if}
			{#if failed}<p class="note" role="status">Some photos didn't load. Go back and try again.</p>{/if}
		{/if}
	</section>
{/if}

{#if peek}
	{@const picture = contacts.picture(peek)}
	<div class="peek" data-slot="peach-decoy-peek" aria-hidden="true">
		<div class="face">
			{#if covered}<span>Covered</span>
			{:else if picture}<img src={picture} alt="" draggable="false" referrerpolicy="no-referrer" />
			{:else}<span>{contacts.found.has(peek.key) ? "No photos" : "Loading…"}</span>{/if}
		</div>
		{#if peek.last}<p>{peek.last}</p>{/if}
	</div>
{/if}

<style>
	.screen { --lift:color-mix(in srgb, var(--foreground) 11%, var(--background)); position:fixed; inset:0; z-index:60; overflow-y:auto; background:var(--background); color:var(--foreground); padding:calc(var(--safe-area-top) + 10px) 16px calc(var(--safe-area-bottom) + 24px); }
	.over { z-index:61; }
	.top { display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:12px; }
	.round { min-width:46px; height:46px; padding:0 14px; border-radius:23px; background:var(--lift); display:flex; align-items:center; justify-content:center; font-weight:500; }
	.blank { background:none; }
	.big { width:88px; height:88px; }
	.big :global(.decoy) { font-size:32px; }
	h1 { text-align:center; font-size:27px; font-weight:700; margin-bottom:18px; }
	.rename { display:block; width:100%; margin-bottom:18px; padding:10px; font-size:20px; text-align:center; border-radius:12px; background:var(--lift); }
	.group { background:var(--lift); border-radius:22px; padding:4px 18px; margin-bottom:14px; }
	.notes { padding:12px 18px; }
	.notes p, .who em { font-style:italic; color:var(--muted-foreground); }
	.notes p { line-height:1.6; }
	small, .quiet { color:var(--muted-foreground); font-size:13px; }
	.line { display:flex; width:100%; min-height:48px; align-items:center; justify-content:space-between; text-align:start; font-size:17px; }
	.line + .line { border-top:1px solid var(--border); }
	.line input { appearance:none; width:51px; height:31px; border-radius:16px; background:color-mix(in srgb, var(--foreground) 25%, transparent); position:relative; }
	.line input::after { content:""; position:absolute; top:2px; left:2px; width:27px; height:27px; border-radius:50%; background:#fff; transition:transform .15s; }
	.line input:checked { background:#34c759; }
	.line input:checked::after { transform:translateX(20px); }
	.who { display:flex; flex-direction:column; align-items:center; min-height:46px; }
	.who em { font-size:13px; }
	h2 { font-size:15px; color:var(--muted-foreground); margin:14px 0 8px; }
	.grid { display:grid; grid-template-columns:repeat(3,1fr); gap:3px; margin:0 -16px; }
	.grid button { aspect-ratio:1; background:var(--lift); overflow:hidden; }
	.grid img { width:100%; height:100%; object-fit:cover; }
	.note { display:block; width:100%; padding:22px 0; text-align:center; color:var(--muted-foreground); }
	.older { text-decoration:underline; }
	.peek { position:fixed; inset:0; z-index:62; pointer-events:none; background:rgb(0 0 0 / .8); display:flex; flex-direction:column; align-items:center; justify-content:center; gap:18px; color:#fff; }
	.face { width:min(76vw,320px); aspect-ratio:1; border-radius:50%; overflow:hidden; background:#3a3a3c; display:flex; align-items:center; justify-content:center; }
	.face img { width:100%; height:100%; object-fit:cover; }
	.peek p { max-width:80vw; text-align:center; font-size:16px; }
</style>

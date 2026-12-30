import { goto } from "$app/navigation";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { writable } from "svelte/store";
import { toast } from "svelte-sonner";

import { loadPeachSettings, savePeachSettings } from "#lib/peach-settings.ts";
import { currentPlatform } from "#lib/platform/os.ts";

const PEACH_SCRIPT = "https://peach-shadow-updates.vercel.app/peach/peach.user.js";
const SCRIPT_TIMEOUT_MS = 15_000;

export type SniffiesTab = "chat" | "map" | "people";

const grindrDestinations = {
	grindr: "/",
	rightNow: "/right-now",
	interest: "/interest/taps",
	inbox: "/chat",
	settings: "/settings",
} as const;
type GrindrTab = keyof typeof grindrDestinations;

export const sniffiesUnread = writable(false);
let opening: Promise<void> | undefined;
let navigation = 0;
let grindrUnread: boolean | undefined;

export function shareGrindrUnread(unread: boolean): void {
	if (grindrUnread === unread) return;
	grindrUnread = unread;
	void invoke("peach_sniffies_grindr_unread", { unread }).catch((error) => {
		if (grindrUnread === unread) grindrUnread = undefined;
		console.error(error);
	});
}

export function followSplitBar(): () => void {
	if (currentPlatform() !== "ios") return () => {};
	const listeners = [
		listen<GrindrTab>("peach-split-grindr", ({ payload }) => {
			if (Object.hasOwn(grindrDestinations, payload)) {
				void goto(grindrDestinations[payload]).catch(console.error);
			}
		}),
		listen<boolean>("peach-split-unread", ({ payload }) => sniffiesUnread.set(payload)),
	];
	return () => {
		for (const listener of listeners) void listener.then((stop) => stop()).catch(console.error);
	};
}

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

/** A tapped pair link connects Peach, for both the Grindr side and the Sniffies side. */
export function followPairLink(): () => void {
	if (currentPlatform() !== "ios") return () => {};
	const id = "peach-pair";
	const pair = async (key: string, genInstruction: string) => {
		try {
			await savePeachSettings(key, genInstruction, true);
			await invoke("peach_sniffies_pair", { token: key });
			toast.success("Peach is connected.", { id, duration: 4000 });
		} catch (error) {
			toast.error("Couldn't connect Peach: " + String(error), { id, duration: 8000 });
		}
	};
	const open = async () => {
		const key = await invoke<string | null>("peach_pair_key");
		if (!key) return;
		const saved = (await loadPeachSettings()).config;
		const gen = saved?.genInstruction ?? "";
		if (!saved || saved.token === key) return pair(key, gen);
		toast("Replace the Peach key on this phone?", {
			id,
			description: "Only say yes if you just tapped your own pair link.",
			duration: Infinity,
			action: { label: "Replace", onClick: () => void pair(key, gen) },
			cancel: { label: "No", onClick: () => {} },
		});
	};
	const failed = (error: unknown) => toast.error("Couldn't connect Peach: " + String(error), { id });
	const listening = listen("peach-pair", () => void open().catch(failed));
	void open().catch(failed);
	return () => void listening.then((stop) => stop()).catch(console.error);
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
		await showSniffies();
		if (profile) await invoke("peach_sniffies_chat", { profile });
		else await invoke("peach_sniffies_tab", { tab: "chat" });
	};
	const listening = listen("peach-open-sniffies", () => void open().catch(console.error));
	void open().catch(console.error);
	return () => void listening.then((stop) => stop()).catch(console.error);
}

async function showSniffies(): Promise<void> {
	if (opening) return opening;
	const waiting = "peach-sniffies";
	opening = (async () => {
		if (await invoke<boolean>("peach_sniffies_show")) return;
		toast.loading("Opening Sniffies with Peach", { id: waiting });
		try {
			const [script, token] = await Promise.all([peachScript(), peachToken()]);
			await invoke("peach_sniffies_open", { script, token });
			if (script === null) toast.error("Peach didn't load, so this is plain Sniffies. Close Peach fully and try again.");
		} finally {
			toast.dismiss(waiting);
		}
	})();
	try {
		await opening;
	} finally {
		opening = undefined;
	}
}

export async function openSniffies(tab: SniffiesTab): Promise<void> {
	if (currentPlatform() !== "ios") return;
	const request = ++navigation;
	try {
		await showSniffies();
		if (request === navigation) await invoke("peach_sniffies_tab", { tab });
	} catch (error) {
		console.error(error);
		toast.error("Couldn't open Sniffies: " + String(error), { id: "peach-sniffies" });
	}
}

/** One man's chat, from the mixed inbox. */
export async function openSniffiesChat(profile: string): Promise<void> {
	if (currentPlatform() !== "ios") return;
	const request = ++navigation;
	try {
		await showSniffies();
		if (request === navigation) await invoke("peach_sniffies_chat", { profile });
	} catch (error) {
		console.error(error);
		toast.error("Couldn't open that chat: " + String(error), { id: "peach-sniffies" });
	}
}

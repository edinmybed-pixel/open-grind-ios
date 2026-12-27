// Copy into upstream's e2e/ after install-peach-composer.mjs, next to peach-play.spec.ts.
import { expect, test, type Page } from "@playwright/test";
import { emitMessageSent, installEventInjection, installTauriShim } from "./support/app";
import { AVATAR_HOST, CHAT_MEDIA_HOST, serveImages } from "./support/media";

type Asked = { profile_id: string; messages: { direction: string; text: string }[] };

async function playFirstChat(page: Page, hold?: Promise<void>): Promise<Asked[]> {
	const asked: Asked[] = [];
	await serveImages(page, CHAT_MEDIA_HOST);
	await serveImages(page, AVATAR_HOST);
	await page.route("**/api/peach-ai-reply", async (route) => {
		if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
		const body = route.request().postDataJSON() as Asked;
		asked.push(body);
		await hold;
		await route.fulfill({ json: { ok: true, decision: "reply", reply: `answer to: ${body.messages.at(-1)?.text}` }, headers: { "access-control-allow-origin": "*" } });
	});
	await installTauriShim(page, { platform: "ios" });
	await installEventInjection(page);
	await page.addInitScript(() => {
		const t = (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, ...a: unknown[]) => unknown } }).__TAURI_INTERNALS__;
		const old = t.invoke.bind(t);
		t.invoke = (c, ...a) => c === "peach_settings_load" ? Promise.resolve({ token: "peach_dev_" + "x".repeat(30), genInstruction: "" }) : old(c, ...a);
	});
	await page.goto("/chat");
	await page.locator('[data-slot="peach-play"]').getByRole("button", { name: /Play/ }).click();
	await expect(page).toHaveURL(/\/chat\/.+/);
	if (!hold) await expect(box(page)).toHaveValue(/^answer to: /);
	return asked;
}

const box = (page: Page) => page.getByRole("textbox").last();

const heWrites = (page: Page, asked: Asked[], text: string) => arrives(page, asked, text, true);
const edSends = (page: Page, asked: Asked[], text: string) => arrives(page, asked, text, false);

async function arrives(page: Page, asked: Asked[], text: string, fromHim: boolean): Promise<void> {
	const conversationId = decodeURIComponent(page.url().split("/chat/")[1] ?? "");
	const isHim = (id: number) => asked.some((a) => a.profile_id === `grindr:${id}`);
	const senderId = conversationId.split(":").map(Number).find((id) => isHim(id) === fromHim);
	await emitMessageSent(page, {
		type: "Text", messageId: `${Date.now()}:${text}`, conversationId, senderId, timestamp: Date.now(),
		unsent: false, reactions: [], body: { text }, chat1Type: "text", replyToMessage: null, replyPreview: null, dynamic: false,
	});
	await expect(page.locator('[data-slot="message-bubble"]').filter({ hasText: text })).toBeVisible();
}

test("he writes again before Ed sends: Peach's old draft is replaced", async ({ page }) => {
	const asked = await playFirstChat(page);
	await heWrites(page, asked, "Are you free later?");
	await expect(box(page)).toHaveValue("answer to: Are you free later?");
});

test("he writes again: a draft Ed changed is left alone", async ({ page }) => {
	const asked = await playFirstChat(page);
	await box(page).fill("my own words");
	await heWrites(page, asked, "Are you free later?");
	await page.waitForTimeout(1500);
	await expect(box(page)).toHaveValue("my own words");
});

test("the player never sits on the last message", async ({ page }) => {
	const asked = await playFirstChat(page);
	await heWrites(page, asked, "a last message long enough to reach across the chat and under the player bar");
	await expect(async () => {
		const bubble = await page.locator('[data-slot="message-bubble"]').last().boundingBox();
		const bar = await page.locator('[data-slot="peach-play"]').last().boundingBox();
		expect(bubble && bar && bubble.y + bubble.height).toBeLessThanOrEqual(bar?.y ?? 0);
	}).toPass({ timeout: 5000 });
	if (process.env.PEACH_SHOT) await page.screenshot({ path: process.env.PEACH_SHOT });
});

test("Pause while Peach is writing keeps the reply out until Resume", async ({ page }) => {
	let release = () => {};
	const asked = await playFirstChat(page, new Promise<void>((resolve) => { release = resolve; }));
	const bar = page.locator('[data-slot="peach-play"]').last();
	await expect(bar).toContainText("Writing");
	await expect.poll(() => asked.length).toBeGreaterThan(0);
	await bar.getByRole("button", { name: "Pause" }).click();
	release();
	await expect(bar).not.toContainText("Writing");
	await page.waitForTimeout(500);
	await expect(box(page)).toHaveValue("");
	await bar.getByRole("button", { name: "Resume" }).click();
	await expect(box(page)).toHaveValue(/^answer to: /);
});

test("he writes back right after Ed sends: Play stays with him", async ({ page }) => {
	const asked = await playFirstChat(page);
	const chat = page.url();
	await box(page).fill("");
	await edSends(page, asked, "talk later");
	await heWrites(page, asked, "wait, one thing");
	await page.waitForTimeout(1500);
	expect(page.url()).toBe(chat);
	await expect(box(page)).toHaveValue("answer to: wait, one thing");
});

test("Ed sends and he stays quiet: Play moves on", async ({ page }) => {
	const asked = await playFirstChat(page);
	const chat = page.url();
	await box(page).fill("");
	await edSends(page, asked, "talk later");
	await expect(page).not.toHaveURL(chat);
});

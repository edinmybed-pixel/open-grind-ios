// Copy into upstream's e2e/ after install-peach-composer.mjs, next to peach-play.spec.ts.
import { expect, test, type Page } from "@playwright/test";
import { emitMessageSent, installEventInjection, installTauriShim } from "./support/app";
import { AVATAR_HOST, CHAT_MEDIA_HOST, serveImages } from "./support/media";

type Asked = { profile_id: string; messages: { direction: string; text: string }[] };

async function playFirstChat(page: Page): Promise<Asked[]> {
	const asked: Asked[] = [];
	await serveImages(page, CHAT_MEDIA_HOST);
	await serveImages(page, AVATAR_HOST);
	await page.route("**/api/peach-ai-reply", async (route) => {
		if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
		const body = route.request().postDataJSON() as Asked;
		asked.push(body);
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
	await expect(box(page)).toHaveValue(/^answer to: /);
	return asked;
}

const box = (page: Page) => page.getByRole("textbox").last();

async function heWrites(page: Page, asked: Asked[], text: string): Promise<void> {
	const conversationId = decodeURIComponent(page.url().split("/chat/")[1] ?? "");
	const him = conversationId.split(":").map(Number).find((id) => asked.some((a) => a.profile_id === `grindr:${id}`));
	await emitMessageSent(page, {
		type: "Text", messageId: `${Date.now()}:late`, conversationId, senderId: him, timestamp: Date.now(),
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

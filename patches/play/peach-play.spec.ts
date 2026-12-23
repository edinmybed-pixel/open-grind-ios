import { expect, test } from "@playwright/test";
import { installTauriShim } from "./support/app";
import { AVATAR_HOST, CHAT_MEDIA_HOST, serveImages } from "./support/media";

test("Peach Play walks unread chats with replies written, and sends nothing itself", async ({ page }) => {
	const asked: { profile_id: string; messages: { text: string }[] }[] = [];
	await serveImages(page, CHAT_MEDIA_HOST);
	await serveImages(page, AVATAR_HOST);
	await page.route("**/api/peach-ai-reply", async (route) => {
		if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
		const body = route.request().postDataJSON();
		asked.push(body);
		await route.fulfill({ json: { ok: true, decision: "reply", reply: `reply ${asked.length} for ${body.profile_id}` }, headers: { "access-control-allow-origin": "*" } });
	});
	await installTauriShim(page, { platform: "ios" });
	await page.addInitScript(() => {
		const w = window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, ...a: unknown[]) => unknown } };
		const wrap = () => { const t = w.__TAURI_INTERNALS__; if (!t?.invoke) return; const old = t.invoke.bind(t); t.invoke = (c, ...a) => c === "peach_settings_load" ? Promise.resolve({ token: "peach_dev_" + "x".repeat(30), genInstruction: "" }) : old(c, ...a); };
		wrap();
	});
	page.on("console", (m) => { if (m.type() === "error") console.log("C", m.text().slice(0, 260)); });
	page.on("pageerror", (e) => console.log("PE", e.message.slice(0, 260)));
	await page.goto("/chat");
	await page.waitForTimeout(6000);
	await page.screenshot({ path: "/tmp/bt/g0.png" });
	const play = page.locator('[data-slot="peach-play"]').getByRole("button", { name: /Play/ });
	await expect(play).toBeVisible();
	await page.waitForTimeout(800);
	await page.screenshot({ path: "/tmp/bt/g1.png" });
	await play.click();
	await expect(page).toHaveURL(/\/chat\/.+/);
	const first = page.url();
	await page.waitForTimeout(4000); await page.screenshot({ path: "/tmp/bt/g2.png" }); console.log("BAR", await page.locator('[data-slot="peach-play"]').allInnerTexts(), asked.length, await page.locator("[data-sonner-toast]").allInnerTexts());
	const box = page.getByRole("textbox").last();
	await expect(box).toHaveValue(/^reply \d+ for grindr:/);
	await page.waitForTimeout(800);
	await page.screenshot({ path: "/tmp/bt/g2.png" });
	const firstText = await box.inputValue();
	const visited = [first];
	for (let i = 0; i < 12; i++) {
		const next = page.locator('[data-slot="peach-play"]').last().getByRole("button", { name: /Skip|Next|Done/ });
		await next.click();
		await page.waitForTimeout(900);
		if (/\/chat$/.test(page.url())) break;
		expect(visited).not.toContain(page.url());
		visited.push(page.url());
		await expect(page.getByRole("textbox").last()).toHaveValue(/^reply \d+ for grindr:|^$/);
	}
	console.log("visited", visited.length, "asked", asked.length, "first", firstText);
	await expect(page).toHaveURL(/\/chat$/);
	expect(new Set(asked.map((a) => a.profile_id)).size).toBe(asked.length);

	// Go back: the same guys, with the replies already written.
	const back = page.locator('[data-slot="peach-play"]').getByRole("button", { name: /Go back over/ });
	await expect(back).toBeVisible();
	await page.screenshot({ path: "/tmp/bt/g3.png" });
	const askedBefore = asked.length;
	await back.click();
	await expect(page).toHaveURL(/\/chat\/.+/);
	expect(visited).toContain(page.url());
	await expect(page.getByRole("textbox").last()).toHaveValue(/^reply \d+ for grindr:/);
	expect(asked.length).toBe(askedBefore);
	await page.screenshot({ path: "/tmp/bt/g4.png" });

	// Stop, then Play the Needs Reply list: chats already opened count too.
	await page.locator('[data-slot="peach-play"]').last().getByRole("button", { name: "Stop" }).click();
	await page.goto("/chat");
	await page.getByRole("button", { name: "Needs Reply" }).click();
	await expect(page.getByText("Checking who messaged last")).toHaveCount(0, { timeout: 30_000 });
	await page.waitForTimeout(800);
	await page.screenshot({ path: "/tmp/bt/g5.png" });
	const rows = await page.locator("[data-conversation-id]").count();
	const label = await page.locator('[data-slot="peach-play"]').getByRole("button", { name: /Play/ }).innerText();
	console.log("needs reply rows", rows, "play", label);
	expect(rows).toBeGreaterThan(0);
});

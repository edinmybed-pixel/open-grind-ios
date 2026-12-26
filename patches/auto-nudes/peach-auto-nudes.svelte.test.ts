import { beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ getMyAlbums: vi.fn(), getAlbumShares: vi.fn(), shareAlbum: vi.fn(), getConversationMessages: vi.fn() }));
vi.mock("#lib/api/messaging/albums.ts", () => api);
vi.mock("#lib/api/messaging/messages.ts", () => api);
vi.mock("svelte-sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const ME = 1, HIM = 2;
let n = 0;
const msg = (senderId: number, text: string, extra = {}) => ({ messageId: `m${++n}`, conversationId: "c", senderId, timestamp: Date.now() - 60_000 + n, unsent: false, type: "Text", body: { text }, ...extra }) as never;
const album = (albumId: number, extra = {}) => ({ albumId, isShareable: true, content: [{}], ...extra });
const chat = (...messages: never[]) => api.getConversationMessages.mockResolvedValue({ messages, profile: { profileId: HIM, name: "Rob" } });
async function fresh() { vi.resetModules(); return (await import("./peach-auto-nudes.svelte.ts")).peachAutoNudes; }
const shared = () => api.shareAlbum.mock.calls.map(([c]) => c.albumId);

beforeEach(() => {
	vi.clearAllMocks(); localStorage.clear();
	api.getMyAlbums.mockResolvedValue({ albums: [album(10), album(11), album(12, { isShareable: false }), album(13, { content: [] })] });
	api.getAlbumShares.mockResolvedValue({ profileIds: [] });
	api.shareAlbum.mockResolvedValue(undefined);
});

it("sends every shareable album to him, once per ask, even after a restart", async () => {
	chat(msg(HIM, "Wassup"), msg(HIM, "Trade nudes ?"), msg(HIM, "", { type: "Image", body: {} }));
	const first = await fresh();
	await Promise.all([first.check("c", ME), first.check("c", ME)]);
	expect(shared()).toEqual([10, 11]);
	expect(api.shareAlbum.mock.calls.every(([c]) => c.profileIds.length === 1 && c.profileIds[0] === HIM)).toBe(true);
	await (await fresh()).check("c", ME);
	expect(shared()).toEqual([10, 11]);
});
it("skips albums he already has", async () => {
	chat(msg(HIM, "nudes?"));
	api.getAlbumShares.mockImplementation(async (id: number) => ({ profileIds: id === 10 ? [HIM] : [] }));
	await (await fresh()).check("c", ME);
	expect(shared()).toEqual([11]);
});
it.each([
	["a refusal", () => [msg(HIM, "dont send nudes")]],
	["a take-back", () => [msg(HIM, "send nudes"), msg(HIM, "nvm")]],
	["Ed already answered", () => [msg(HIM, "nudes?"), msg(ME, "maybe later")]],
	["an old ask", () => [msg(HIM, "nudes?", { timestamp: Date.now() - 2 * 86_400_000 })]],
	["an unsent ask", () => [msg(HIM, "nudes?", { unsent: true })]],
	["someone under 18", () => [msg(HIM, "im 17"), msg(HIM, "send nudes")]],
	["a face pic ask", () => [msg(HIM, "face pic?")]],
])("holds on %s", async (_, messages) => {
	chat(...messages());
	await (await fresh()).check("c", ME);
	expect(shared()).toEqual([]);
});
it("does nothing when switched off, and stops after two failures without retrying", async () => {
	chat(msg(HIM, "nudes?"));
	const off = await fresh(); off.on = false;
	await off.check("c", ME);
	expect(shared()).toEqual([]);
	off.on = true;
	api.getMyAlbums.mockResolvedValue({ albums: [album(10), album(11), album(14)] });
	api.shareAlbum.mockRejectedValue(new Error("x"));
	await off.check("c", ME); await off.check("c", ME);
	expect(shared()).toEqual([10, 11]);
});

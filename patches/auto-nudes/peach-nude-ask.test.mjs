// node --experimental-strip-types --test patches/auto-nudes/peach-nude-ask.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { askIndex, minorTalk } from "./peach-nude-ask.ts";
test("same calls as the Sniffies side", () => {
	for (const t of ["Trade nudes ?", "nudes?", "send ur ass", "mándame tus nudes", "wanna trade?", "lemme see ur dick"]) assert.equal(askIndex([t]), 0, t);
	for (const t of ["", "dont send nudes", "wanna see my dick?", "face pic?", "pics?", "give me that dick tonight", "nice ass"]) assert.equal(askIndex([t]), -1, t);
	assert.equal(askIndex(["Merry Christmas", "Wassup", "Trade nudes ?", ""]), 2);
	assert.equal(askIndex(["send nudes", "nvm"]), -1);
});
test("age guard", () => {
	assert.equal(minorTalk([{ mine: false, text: "I'm 17" }]), true);
	assert.equal(minorTalk([{ mine: false, text: "im 17 min away" }, { mine: false, text: "im 34" }]), false);
});

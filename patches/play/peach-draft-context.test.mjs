import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { closedCourtesyTurn, localClock, messageAge, wrongTimeGreeting } from "./peach-draft-context.ts";

const msg = (direction, text, media_present = false) => ({direction, text, media_present});
const courtesy = [msg("incoming", "nice profile"), msg("outgoing", "Thanks man"), msg("incoming", "Yw")];

test("automatic Play recognizes a completed thank-you exchange", () => {
  assert.equal(closedCourtesyTurn(courtesy), true);
  for (const latest of [msg("incoming", "Yw!"), msg("incoming", "You're welcome"), msg("incoming", "np")]) {
    assert.equal(closedCourtesyTurn([...courtesy.slice(0,-1), latest]), true);
  }
});
test("questions, media, unproven acknowledgments and next turns stay actionable", () => {
  for (const latest of [msg("incoming", "Yw. Are you free?"), msg("incoming", "Yw", true), msg("incoming", "How are you?")]) {
    assert.equal(closedCourtesyTurn([...courtesy.slice(0,-1),latest]), false);
  }
  assert.equal(closedCourtesyTurn([msg("incoming", "Yw")]), false);
  assert.equal(closedCourtesyTurn([msg("outgoing", "can you host?"), msg("incoming", "of course")]), false);
});
test("device-local afternoon and message ages are accurate", () => {
  const now = new Date(2026,11,31,16,17,0);
  assert.match(localClock(now), /4:17 PM/);
  assert.equal(messageAge(now.getTime()-193*60000, now.getTime()), "3 hours ago");
  assert.equal(messageAge(now.getTime(), now.getTime()), "just now");
  assert.equal(messageAge(undefined, now.getTime()), "");
});
test("night small talk is blocked at 4:17 PM, not at 9 PM; future plans remain valid", () => {
  const afternoon = new Date(2026,11,31,16,17);
  assert.equal(wrongTimeGreeting("How’s your night going?", afternoon), true);
  assert.equal(wrongTimeGreeting("How’s your night going?", new Date(2026,11,31,21,17)), false);
  assert.equal(wrongTimeGreeting("Are you free tonight?", afternoon), false);
  assert.equal(wrongTimeGreeting("How's your day going?", afternoon), false);
});
test("Play and its prefetch use automatic mode; sparkle uses manual mode; device context goes to the API", () => {
  const installer = readFileSync(new URL("../install-peach-composer.mjs", import.meta.url), "utf8");
  const play = readFileSync(new URL("./peach-play.svelte.ts", import.meta.url), "utf8");
  assert.match(installer, /config: PeachConfig, automatic = false/);
  assert.match(installer, /source: automatic \? "automatic" : "manual"/);
  assert.match(installer, /now_local: localClock\(now\)/);
  assert.match(installer, /ago: messageAge\(timestamp, now.getTime\(\)\)/);
  assert.match(installer, /automatic && \(latest\?\.direction !== "incoming" \|\| closedCourtesyTurn\(messages\)\)/);
  assert.match(play, /requestReply\(thread as ConversationState, "normal", controller.signal, config, true\)/);
  assert.match(play, /!wrongTimeGreeting\(ready.reply\)/);
});

test("generated client suppresses closed automatic turns before fetch and preserves explicit manual draft", async () => {
  const { stripTypeScriptTypes } = await import("node:module");
  const installer = readFileSync(new URL("../install-peach-composer.mjs", import.meta.url), "utf8");
  const start = installer.indexOf("const client = ") + "const client = ".length;
  const end = installer.indexOf(";\nconst button =", start);
  assert.ok(start > 0 && end > start);
  let client = new Function("endpoint", "return " + installer.slice(start, end))(new URL("https://example.com/api/peach-ai-reply"));
  client = client.replace(/^import .*;$/gm, "").replace(/^export /gm, "")
    .replace("mode: Mode, signal: AbortSignal)", "mode: Mode, signal: AbortSignal, config: {token:string;genInstruction:string}, automatic = false)")
    .replace("if (!sessionToken)", "if (!config.token)")
    .replace('mode === "gen" ? genInstruction : ""','mode === "gen" ? config.genInstruction : ""')
    .replace('"Bearer " + sessionToken','"Bearer " + config.token');
  const calls = [];
  const mockFetch = async (_url, request) => {
    calls.push(JSON.parse(request.body));
    return {ok:true, json: async () => ({ok:true,decision:"reply",reply:"What are you up to?"})};
  };
  const requestReply = new Function("closedCourtesyTurn","localClock","messageAge","wrongTimeGreeting","fetch",
    stripTypeScriptTypes(client) + ";return requestReply;")(closedCourtesyTurn,localClock,messageAge,wrongTimeGreeting,mockFetch);
  const now = Date.now();
  const state = {loading:false, profile:{profileId:2}, ourProfileId:1, messages:[
    {status:"sent",type:"Text",body:{text:"Yw"},senderId:2,messageId:"3",timestamp:now},
    {status:"sent",type:"Text",body:{text:"Thanks man"},senderId:1,messageId:"2",timestamp:now-1000},
    {status:"sent",type:"Text",body:{text:"nice profile"},senderId:2,messageId:"1",timestamp:now-180*60000}
  ]};
  const signal = new AbortController().signal, config = {token:"fake",genInstruction:""};
  assert.equal(await requestReply(state,"normal",signal,config,true),null);
  assert.equal(calls.length,0);
  assert.equal(await requestReply(state,"normal",signal,config),"What are you up to?");
  assert.equal(calls.at(-1).source,"manual");
  state.messages[0].body.text = "Are you free later?";
  assert.equal(await requestReply(state,"normal",signal,config,true),"What are you up to?");
  assert.equal(calls.at(-1).source,"automatic");
  assert.equal(calls.at(-1).reason,"play");
  assert.equal(calls.at(-1).messages[0].ago,"3 hours ago");
  assert.ok(calls.at(-1).now_local);
});

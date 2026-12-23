import test from "node:test";
import assert from "node:assert/strict";
import { NeedsReplyIndex, latestDirection } from "./peach-needs-reply.ts";
const row = (id,activity=100) => ({id, activity, participants:[2]});
const message = (id,senderId,timestamp=100,extra={}) => ({conversationId:id,senderId,timestamp,type:"Text",...extra});
const flush = () => new Promise(resolve=>setImmediate(resolve));

test("latest sender, not unread status or draft text, determines eligibility", () => {
  assert.equal(latestDirection(row("read"),1,[message("read",2)]),"incoming");
  assert.equal(latestDirection(row("unread"),1,[message("unread",2,100,{type:"Image"})]),"incoming");
  assert.equal(latestDirection(row("out"),1,[message("out",2,90),message("out",1)]),"outgoing");
  assert.equal(latestDirection(row("out"),1,[message("out",1),message("out",2,90)]),"outgoing");
  assert.equal(latestDirection(row("unknown"),1,[message("other-chat",2)]),"unknown");
  assert.equal(latestDirection(row("unknown"),1,[message("unknown",99)]),"unknown");
  assert.equal(latestDirection(row("unsent"),1,[message("unsent",2,100,{unsent:true})]),"unknown");
  assert.equal(latestDirection(row("stale"),1,[message("stale",2,99)]),"unknown");
  assert.equal(latestDirection(row("tie"),1,[message("tie",2),message("tie",1)]),"unknown");
});

test("disabled filter reads nothing; active scans serially, reuses fresh cache, and reports only directions", async () => {
  const pending=[], calls=[];
  let state;
  const scan=new NeedsReplyIndex({cached:id=>id==="cached"?[message(id,2)]:[],read:id=>{
    calls.push(id);return new Promise(resolve=>pending.push({id,resolve}));
  },changed:s=>state=s});
  const rows=[row("cached"),row("read"),row("out")];
  scan.update(false,1,rows);
  assert.deepEqual(calls,[]);
  scan.update(true,1,rows);
  assert.deepEqual(calls,["read"]);
  assert.equal(state.results.get("cached").direction,"incoming");
  scan.update(true,1,rows);
  assert.deepEqual(calls,["read"]);
  pending.shift().resolve([message("read",2)]);await flush();
  assert.deepEqual(calls,["read","out"]);
  pending.shift().resolve([message("out",1)]);await flush();
  assert.equal(state.pending,0);
  assert.equal(state.results.get("read").direction,"incoming");
  assert.equal(state.results.get("out").direction,"outgoing");
  scan.update(true,1,rows);assert.deepEqual(calls,["read","out"]);
  scan.dispose();
});

test("an outgoing latest message invalidates an earlier incoming result", async () => {
  let state,calls=[];
  const scan=new NeedsReplyIndex({cached:()=>[],read:async id=>{calls.push(id);return [message(id,calls.length===1?2:1,calls.length===1?100:200)]},changed:s=>state=s});
  scan.update(true,1,[row("a")]);await flush();
  assert.equal(state.results.get("a").direction,"incoming");
  scan.update(true,1,[row("a",200)]);await flush();
  assert.equal(state.results.get("a").direction,"outgoing");
  assert.equal(calls.length,2);
});

test("disable or account switch discards stale responses; no post-disable reads", async () => {
  let state, calls=[], resolve;
  const scan=new NeedsReplyIndex({cached:()=>[],read:id=>{calls.push(id);return new Promise(r=>{resolve=r;});},changed:s=>state=s});
  scan.update(true,1,[row("a"),row("b")]);
  scan.update(false,1,[row("a"),row("b")]);resolve([message("a",2)]);await flush();
  assert.deepEqual(calls,["a"]);
  assert.equal(state.results.has("a"),false);
  scan.update(true,1,[row("a")]);
  scan.update(true,2,[{id:"a",activity:100,participants:[1]}]);
  resolve([message("a",2)]);await flush();
  assert.deepEqual(calls,["a","a","a"]);
  resolve([message("a",2)]);await flush();
  assert.equal(state.results.get("a").direction,"outgoing");
});

test("three failed reads stop the scan rather than repeatedly contacting the service", async () => {
  let state,calls=0;
  const scan=new NeedsReplyIndex({cached:()=>[],read:async()=>{calls++;throw Error("offline");},changed:s=>state=s});
  scan.update(true,1,Array.from({length:10},(_,i)=>row("a"+i)));await flush();
  assert.equal(calls,3);
  assert.equal(state.pending,0);
  assert.equal(state.unknown,10);
  assert.equal(state.blocked,true);
  scan.update(true,1,Array.from({length:11},(_,i)=>row("a"+i)));await flush();
  assert.equal(calls,3);
  assert.equal(state.unknown,11);
  scan.update(false,1,[row("a0")]);
  scan.update(true,1,[row("a0")]);await flush();
  assert.equal(calls,4);
});

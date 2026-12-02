import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const [repo, fake, dest] = process.argv.slice(2);
const report = (name, what, value) => {
  const line = JSON.stringify({ time: new Date().toISOString(), name, what, value }) + "\n";
  appendFileSync(join(dest, "live.jsonl"), line);
  process.stdout.write(line);
};

async function journey(name, probe) {
  const home = resolve(dest, name, "home");
  mkdirSync(home, { recursive: true });
  assert(!realpathSync(home).toLowerCase().endsWith(".tkitchen"));
  const boardDb = join(home, "board.db");
  const kitchenDb = join(home, "kitchen.db");
  let child, base;
  const cookies = {};
  const log = (what, value) => report(name, what, value);
  async function start() {
    base = await new Promise((ok, fail) => {
      const c = spawn(process.execPath, [
        "--import", pathToFileURL(fake).href, join(repo, "modules/cli/lib/adapters/main.ts"),
        "board", "--port", "0", "--host", "127.0.0.1", "--public-url", "http://127.0.0.1"
      ], { cwd: repo, env: {
        ...process.env, TKITCHEN_HOME: home, TKITCHEN_GITHUB_CLIENT_ID: "verify-client",
        TKITCHEN_GITHUB_CLIENT_SECRET: "verify-secret", TKITCHEN_BOARD_OWNER_GITHUB_ID: "42",
        FAKE_GITHUB_USERS: JSON.stringify({ owner: [42,"owner"], alice: [2,"alice"], bob: [99,"bob"] }),
        FAKE_GITHUB_LOG: join(home, "..", "fake-github.log")
      }, stdio: ["ignore", "pipe", "pipe"] });
      child = c;
      let stdout = "";
      const timer = setTimeout(() => fail(new Error("board did not start")), 15_000);
      c.on("error", fail);
      c.on("exit", (code, sig) => {
        clearTimeout(timer);
        log("exit", {pid: c.pid, code, sig});
        fail(new Error("board exited before readiness"));
      });
      c.stdout.on("data", chunk => {
        stdout += chunk;
        const m = /board at (http:\/\/\S+)/.exec(stdout);
        if (m) { clearTimeout(timer); ok(m[1].replace(/\/$/, "")); }
      });
      for (const stream of [c.stdout,c.stderr]) stream.on("data", chunk => {
        appendFileSync(join(home,"..","board.log"), chunk);
      });
    });
    log("started", {pid:child.pid, base, home});
  }
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child,"exit");
    child.kill("SIGKILL");
    await exited;
  }
  async function call(who, method, path, payload) {
    const headers = { cookie: cookies[who] ?? "", "x-request-id": "q10-" + name };
    if (payload !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(base + path, {
      method, headers, body: payload === undefined ? undefined : JSON.stringify(payload), redirect: "manual",
      signal: AbortSignal.timeout(20_000)
    });
    const set = res.headers.getSetCookie().map(c => c.split(";")[0]);
    const jar = new Map((cookies[who] ?? "").split("; ").filter(Boolean).map(c=>[c.slice(0,c.indexOf("=")), c]));
    for (const c of set) jar.set(c.slice(0,c.indexOf("=")), c);
    cookies[who] = [...jar.values()].join("; ");
    const body = await res.text();
    let json;
    try { json = JSON.parse(body); } catch {}
    log("http", {who,method,path:path.split("?")[0],payload,status:res.status,json});
    return {status:res.status,json,location:res.headers.get("location")};
  }
  async function signIn(who) {
    const a = await call(who,"GET","/v1/auth/github");
    assert.equal(a.status,302);
    const state = new URL(a.location).searchParams.get("state");
    assert.equal((await call(who,"GET","/v1/auth/github/callback?code="+who+"&state="+encodeURIComponent(state))).status,302);
    const me = await call(who,"GET","/v1/me");
    assert.equal(me.status,200);
  }
  function rows(dbFile, sql, ...params) {
    const db = new DatabaseSync(dbFile, {readOnly:true});
    try { return db.prepare(sql).all(...params); } finally { db.close(); }
  }
  const letters = () => rows(boardDb, "SELECT * FROM waiter_delivery ORDER BY entry_id");
  const events = () => rows(kitchenDb, "SELECT * FROM event ORDER BY seq");
  const lock = (dbFile) => {
    const db = new DatabaseSync(dbFile);
    db.exec("BEGIN IMMEDIATE");
    const t = performance.now();
    log("write lock acquired", dbFile);
    return () => {
      db.exec("ROLLBACK");
      db.close();
      log("write lock released", {dbFile, heldMs:Math.round(performance.now()-t)});
    };
  };
  async function waitRow(predicate, ms) {
    const end = performance.now()+ms;
    let prior;
    do {
      const list=letters();
      const row=list[0];
      if (JSON.stringify(row)!==prior) {
        prior=JSON.stringify(row);
        log("letter observation", row);
      }
      if (predicate(row)) return row;
      await delay(35);
    } while(performance.now()<end);
    throw new Error("letter condition timed out: "+prior);
  }
  try {
    await start();
    for (const user of ["owner","alice","bob"]) await signIn(user);
    const created = await call("owner","POST","/v1/cards",{title:"q10 "+name});
    assert.equal(created.status,201);
    const card = created.json.card.id;
    const invite=await call("owner","POST","/v1/cards/"+card+"/invite");
    assert.equal((await call("alice","POST","/v1/invites/"+invite.json.token+"/redeem")).status,200);
    const path="/v1/cards/"+card+"/messages";
    const post=async () => {
      const res=await call("owner","POST",path,{text:"@waiter q10 "+name,orderSlip:"q10-"+name+"-slip"});
      assert.equal(res.status,201);
      return res.json.message.id;
    };
    const retry=(who,id,method="POST")=>call(who,method,path+"/"+id+"/waiter-retry");
    const idFor=(entry)=>createHash("sha256").update("board-waiter\0"+card+"\0"+entry).digest("hex");
    await probe({start,stop,post,retry,letters,events,waitRow,lockKitchen:()=>lock(kitchenDb),lockBoard:()=>lock(boardDb),idFor,log});
  } finally {
    await stop();
  }
}

const outcomes=await Promise.allSettled([
  journey("over-15s", async ({post,lockKitchen,letters,events,log})=>{
    const unlock=lockKitchen();
    let pending;
    const postResult = post();
    try {
      await delay(22_500);
      pending=letters()[0];
      log("22.5s still locked", {letter:pending, events:events()});
    } finally { unlock(); }
    await postResult;
    log("response after unlock; terminal may follow", letters());
    assert.equal(pending?.status,"failed","D23/W3: remained pending after >22 s locked, not failed around 15 s");
  }),
  journey("full-giveup", async ({post,retry,lockKitchen,letters,events,waitRow,log,idFor})=>{
    const unlock=lockKitchen();
    const t=performance.now();
    let entry;
    try {
      entry=await post();
      const failed=await waitRow(r=>r?.status==="failed",46_000);
      assert.equal(failed.attempts,5);
      assert.deepEqual(events(),[]);
      log("terminal failure", { elapsedMs:Math.round(performance.now()-t),failed });
      const before={letters:letters(), events:events()};
      const rejected=await retry("bob",entry);
      assert.equal(rejected.status,403);
      assert.deepEqual({letters:letters(), events:events()},before);
      assert.equal((await retry("alice",entry,"GET")).status,405);
      assert.deepEqual({letters:letters(), events:events()},before);
    } finally { unlock(); }
    const recovered=await retry("alice",entry);
    assert.equal(recovered.status,202);
    assert.deepEqual(recovered.json,{ok:true,status:"sending"});
    const delivered=await waitRow(r=>r?.status==="delivered",3_000);
    assert.equal(delivered.entry_id,entry);
    assert.equal(delivered.attempts,0);
    assert.deepEqual(events().map(r=>[r.source,r.id]),[["board",idFor(entry)]]);
    const before={letters:letters(), events:events()};
    assert.equal((await retry("alice",entry)).status,409);
    assert.deepEqual({letters:letters(), events:events()},before);
    log("same letter, one Trigger; duplicate rejected", before);
  }),
  journey("crash-lock", async ({start,stop,post,retry,lockKitchen,lockBoard,events,letters,waitRow,idFor,log})=>{
    const unlock=lockKitchen();
    let entry, unlockBoard;
    try {
      entry=await post();
      assert.equal(letters()[0].attempts,1);
      unlockBoard=lockBoard();
    } finally { unlock(); }
    try {
      const end=performance.now()+3500;
      while(events().length===0 && performance.now()<end) await delay(20);
      assert.deepEqual(events().map(r=>r.id),[idFor(entry)]);
      assert.equal(letters()[0].status,"pending");
      log("kill window: Kitchen committed, mailbox cannot mark", {letter:letters()[0], event:events()[0]});
      await stop();
    } finally { unlockBoard(); }
    const hold=lockKitchen();
    try {
      await start();
      const received=await waitRow(r=>r?.status==="delivered" || r?.status==="failed",46_000);
      assert.equal(received.status,"delivered");
      assert.equal(received.attempts,5);
      assert.deepEqual(events().map(r=>r.id),[idFor(entry)]);
      log("reconciled with lock still held", {letter:received,event:events()[0]});
    } finally { hold(); }
  })
]);
for (const [index,result] of outcomes.entries()) report("summary",["over-15s","full-giveup","crash-lock"][index],
  result.status==="fulfilled" ? "PASS" : {status:"FAIL",reason:String(result.reason)});
if (outcomes.some(r=>r.status==="rejected")) process.exitCode=1;

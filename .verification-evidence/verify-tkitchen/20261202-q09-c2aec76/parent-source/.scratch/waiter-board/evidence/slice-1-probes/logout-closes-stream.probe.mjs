// Probe (FB contract): ending a session closes the live streams opened with it.
// Usage: node logout-closes-stream.probe.mjs <boardBaseUrl> <sessionCookieOfAlice> <sessionCookieOfOwner> <cardId>
// Alice must be a member of <cardId>. Exit 0 = rule holds, 1 = rule broken.
const [base, aliceCookie, ownerCookie, cardId] = process.argv.slice(2);
const ctl = new AbortController();
const res = await fetch(base + "/v1/stream", { headers: { cookie: aliceCookie }, signal: ctl.signal });
if (res.status !== 200) {
  console.log("FAIL setup: stream status " + res.status);
  process.exit(1);
}
const reader = res.body.getReader();
let text = "";
let ended = false;
const pump = (async () => {
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
  } catch {}
  ended = true;
})();
await new Promise((r) => setTimeout(r, 200));
const logout = await fetch(base + "/v1/auth/logout", { method: "POST", headers: { cookie: aliceCookie } });
await new Promise((r) => setTimeout(r, 300));
const post = await fetch(base + "/v1/cards/" + cardId + "/messages", {
  method: "POST",
  headers: { cookie: ownerCookie, "content-type": "application/json" },
  body: JSON.stringify({ text: "posted after alice signed out" }),
});
await new Promise((r) => setTimeout(r, 300));
const leaked = text.includes("posted after alice signed out");
console.log(JSON.stringify({ logout: logout.status, post: post.status, streamEndedAfterLogout: ended, leakedPostLogoutMessage: leaked }));
ctl.abort();
await pump;
const ok = logout.status === 200 && ended && !leaked;
console.log(ok ? "PASS ending a session closes its streams" : "FAIL stream outlived its session");
process.exit(ok ? 0 : 1);

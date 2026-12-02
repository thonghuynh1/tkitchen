// Setup for logout-closes-stream.probe.mjs against a board started with fake-github-fetch.mjs (users owner=42, alice=2).
// Usage: node logout-probe-setup.mjs <base>  -> prints: <aliceCookie> <ownerCookie> <cardId>
const base = process.argv[2];
async function signIn(code) {
  const s = await fetch(base + "/v1/auth/github?returnTo=/", { redirect: "manual" });
  const state = new URL(s.headers.get("location")).searchParams.get("state");
  const jar = s.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const cb = await fetch(base + "/v1/auth/github/callback?code=" + code + "&state=" + state, { redirect: "manual", headers: { cookie: jar } });
  return cb.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("tkitchen_session="));
}
const owner = await signIn("owner");
const alice = await signIn("alice");
const j = (r) => r.json();
const card = (await j(await fetch(base + "/v1/cards", { method: "POST", headers: { cookie: owner, "content-type": "application/json" }, body: JSON.stringify({ title: "Logout probe" }) }))).card;
const inv = await j(await fetch(base + "/v1/cards/" + card.id + "/invite", { method: "POST", headers: { cookie: owner } }));
await fetch(base + "/v1/invites/" + inv.token + "/redeem", { method: "POST", headers: { cookie: alice } });
console.log(alice, owner, card.id);

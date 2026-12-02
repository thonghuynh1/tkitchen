param($Root,$E)
$raw=Get-Content "$Root/modules/board-http/tests/live-chat.test.ts" -Raw
$raw=$raw.Substring(0,$raw.IndexOf('describe("board live chat and SSE"'))
$raw=$raw.Replace('"../../','"'+$Root+'/modules/').Replace('"../adapters.ts"','"'+$Root+'/modules/board-http/adapters.ts"').Replace('"../index.ts"','"'+$Root+'/modules/board-http/index.ts"')
$raw=$raw.Replace('const fixedClock = { now: (): Date => new Date(1_700_000_000_000) };', 'let nowMs = 1_700_000_000_000; const fixedClock = { now: (): Date => new Date(nowMs) };')
$raw=$raw.Replace('ownerId: userIdFromGithub(ownerGithubNum),', 'ownerId: userIdFromGithub(ownerGithubNum), sessionTtlMs: 1000,')
$test=@'
it("session expiry closes the board SSE stream without waiting for the next keepalive", async () => {
  const session = await signIn("alice");
  const stream = await openSse(session);
  try {
    nowMs += 1001;
    const me = await requestJson("/v1/me", { session });
    const end = await Promise.race([
      stream.nextFrame().then((frame) => frame === null ? "closed" : "frame"),
      new Promise((resolve) => setTimeout(() => resolve("still open"), 300)),
    ]);
    console.log(JSON.stringify({ meStatus: me.status, transport: end, openHandles: liveHub.connectionCount() }));
    expect(me.status).toBe(401);
    expect(end).toBe("closed");
  } finally {
    await stream.close();
  }
});
'@
($raw+$test) | Set-Content "$E/after-expiry.probe.test.ts"

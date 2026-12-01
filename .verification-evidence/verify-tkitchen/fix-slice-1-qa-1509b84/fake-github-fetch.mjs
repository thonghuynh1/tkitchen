import { appendFileSync } from "node:fs";

const TOKEN_URL = "https://github.com/login/oauth/access_token";
const USER_URL = "https://api.github.com/user";
const users = JSON.parse(process.env.FAKE_GITHUB_USERS ?? "{}");
const logPath = process.env.FAKE_GITHUB_LOG;
const realFetch = globalThis.fetch;

function record(entry) {
  if (logPath) appendFileSync(logPath, JSON.stringify(entry) + "\n");
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input.url;
  if (url === TOKEN_URL) {
    const body = JSON.parse(String(init?.body ?? "{}"));
    record({ url, code: body.code, redirect_uri: body.redirect_uri, client_id: body.client_id });
    if (!(body.code in users)) return json(200, { error: "bad_verification_code" });
    return json(200, { access_token: "tok-" + body.code, token_type: "bearer" });
  }
  if (url === USER_URL) {
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    const code = auth.replace(/^Bearer tok-/, "");
    record({ url, code });
    const person = users[code];
    if (!person) return json(401, { message: "Bad credentials" });
    return json(200, { id: person[0], login: person[1] });
  }
  if (url.startsWith("https://github.com") || url.startsWith("https://api.github.com")) {
    record({ url, refused: true });
    return json(404, { message: "not faked" });
  }
  return realFetch(input, init);
};

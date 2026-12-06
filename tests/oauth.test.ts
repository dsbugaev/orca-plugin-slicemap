// From dsbugaev/bb-plugin-slicemap v0.3.3 (commit 8c14000), tests/oauth.test.ts.
// Orca changes: the loopback callback address, the secrets-backed store (lib/private-store.ts)
// instead of bb's credential file, and the RFC 9207, refresh-log and unsent-refresh tests at the end.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { callbackUrl, createOAuthClient, parseWorkspaces, requestNotSent, serverUrl, transportFailure } from "../lib/oauth.ts";
import { oauthFixture } from "./fixtures/oauth-server.ts";
import { memorySecrets, secretStore } from "../lib/private-store.ts";

async function setup(t: TestContext, extra: { log?: (line: string) => void; fetch?: typeof fetch; sleep?: (ms: number, signal: AbortSignal) => Promise<void> } = {}) {
  const fixture = await oauthFixture();
  t.after(() => fixture.close());
  let saved: unknown;
  let clock = Date.now();
  const client = await createOAuthClient({
    baseUrl: () => fixture.base,
    redirectUri: () => "http://127.0.0.1:47613/slicemap/callback",
    store: { read: async () => saved, write: async (value) => { saved = structuredClone(value); } },
    changed() {}, now: () => clock, ...extra,
  });
  t.after(() => client.dispose());
  async function connect(options?: { deny?: boolean; workspaces?: string[] }) {
    const begun = await client.begin();
    const callback = await fixture.authorize(begun.authorizeUrl, options);
    return client.callback(callback.searchParams);
  }
  return { fixture, client, connect, saved: () => saved as Record<string, unknown>, advance: (ms: number) => { clock += ms; } };
}

test("server and callback addresses reject remote HTTP, userinfo, fragments and non-loopback callbacks", () => {
  assert.equal(serverUrl("https://app.slicemap.dev/"), "https://app.slicemap.dev");
  assert.equal(serverUrl("http://localhost:3000"), "http://localhost:3000");
  for (const value of ["http://remote.invalid", "https://name:password@app.slicemap.dev", "https://app.slicemap.dev/#secret", "javascript:alert(1)"]) assert.throws(() => serverUrl(value));
  assert.equal(callbackUrl(47613), "http://127.0.0.1:47613/slicemap/callback");
  for (const port of [0, -1, 65536, 1.5, Number.NaN]) assert.throws(() => callbackUrl(port));
});

test("DCR, random state, PKCE S256 and automatic code exchange connect several workspaces", async (t) => {
  const { fixture, client } = await setup(t);
  const begun = await client.begin();
  const url = new URL(begun.authorizeUrl);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("resource"), `${fixture.base}/api/mcp`);
  assert.equal(url.searchParams.get("scope"), "mcp");
  assert.match(url.searchParams.get("state")!, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(url.searchParams.has("code_verifier"), false);
  assert.equal(fixture.registrations[0].slicemap_account_name, true);
  const back = await fixture.authorize(begun.authorizeUrl);
  assert.equal((await client.callback(back.searchParams)).ok, true);
  const workspaces = parseWorkspaces(await client.rpc("slicemap_workspace_overview"));
  assert.deepEqual(workspaces.map((w) => w.name), ["My workspace", "Юайти"]);
  assert.equal(client.status().connected, true);
  assert.equal(client.status().accountName, null, "email and workspace names are not account-name fallbacks");
  assert.deepEqual(fixture.counts, { registrations: 1, exchanges: 1, refreshes: 0, revocations: 0 });
  assert.doesNotMatch(JSON.stringify({ begun, status: client.status(), workspaces }), /sm_oat_|sm_ort_/);
});

test("the opt-in account name is private session data and survives refresh with an absent or unrelated name", async (t) => {
  const { fixture, client, connect, advance, saved } = await setup(t);
  fixture.controls.accountName = "  Fixture Person  ";
  await connect();
  assert.equal(fixture.registrations[0].slicemap_account_name, true);
  assert.equal(client.status().accountName, "Fixture Person");
  assert.equal((saved().session as any).accountName, "Fixture Person");
  advance(3600_000);
  await client.rpc("slicemap_workspace_overview");
  assert.equal(client.status().accountName, "Fixture Person", "refresh does not return the optional name");
  fixture.controls.refreshAccountName = "Unrelated refresh identity";
  advance(3600_000);
  await client.rpc("slicemap_workspace_overview");
  assert.equal(client.status().accountName, "Fixture Person", "refresh cannot change the authorization identity");
  assert.equal((saved().session as any).accountName, "Fixture Person");
  assert.doesNotMatch(JSON.stringify(client.status()), /sm_oat_|sm_ort_/);
  await client.disconnect();
  assert.equal(client.status().accountName, null);
});

test("new consent replaces the account name and never inherits it when the new response omits it", async (t) => {
  const { fixture, client, connect, saved } = await setup(t);
  fixture.controls.accountName = "First Person";
  await connect();
  fixture.controls.accountName = "Second Person";
  await connect({ workspaces: ["beta"] });
  assert.equal(client.status().accountName, "Second Person");
  for (const value of [undefined, "", "   ", 42, null]) {
    fixture.controls.accountName = value;
    assert.equal((await connect()).ok, true);
    assert.equal(client.status().accountName, null);
    assert.equal((saved().session as any).accountName, null);
  }
});

test("older sessions without a name keep working and their next consent upgrades the DCR opt-in", async (t) => {
  const { fixture, client, connect, saved } = await setup(t);
  await connect();
  const legacy: any = structuredClone(saved());
  delete legacy.registration.accountNameRequested;
  delete legacy.session.accountName;
  legacy.session.expiresAt = 0;
  await client.dispose();
  let state = legacy;
  const replacement = await createOAuthClient({
    baseUrl: () => fixture.base,
    redirectUri: () => "http://127.0.0.1:47613/slicemap/callback",
    store: { read: async () => state, write: async (value) => { state = structuredClone(value); } }, changed() {},
  });
  t.after(() => replacement.dispose());
  assert.equal(replacement.status().connected, true);
  assert.equal(replacement.status().accountName, null);
  await replacement.rpc("slicemap_workspace_overview");
  assert.equal(fixture.counts.refreshes, 1);
  assert.equal(replacement.status().accountName, null);
  fixture.controls.accountName = "Person After Upgrade";
  const begun = await replacement.begin();
  assert.equal(fixture.counts.registrations, 2);
  assert.equal(fixture.registrations.at(-1)?.slicemap_account_name, true);
  const callback = await fixture.authorize(begun.authorizeUrl);
  assert.equal((await replacement.callback(callback.searchParams)).ok, true);
  assert.equal(replacement.status().accountName, "Person After Upgrade");
});

test("a one-workspace token accepts the legacy overview shape and scoped door calls", async (t) => {
  const { client, connect, fixture } = await setup(t);
  await connect({ workspaces: ["beta"] });
  assert.deepEqual(parseWorkspaces(await client.rpc("slicemap_workspace_overview")).map((w) => w.slug), ["beta"]);
  await client.rpc("slicemap_get_story", { storyId: "BB-1", workspace: "beta" });
  assert.equal(fixture.calls.at(-1)?.params.workspace, "beta");
});

test("a multi-workspace token refuses an unscoped story command", async (t) => {
  const { client, connect } = await setup(t);
  await connect();
  await assert.rejects(client.rpc("slicemap_get_story", { storyId: "AA-1" }), { code: "workspace_required" });
});

test("wrong or duplicated state never spends the code or consumes the valid attempt; callback replay is refused", async (t) => {
  const { client, fixture } = await setup(t);
  const begun = await client.begin();
  const back = await fixture.authorize(begun.authorizeUrl);
  const bad = new URLSearchParams(back.searchParams);
  bad.set("state", "wrong");
  assert.equal((await client.callback(bad)).ok, false);
  const duplicate = new URLSearchParams(back.searchParams);
  duplicate.append("state", duplicate.get("state")!);
  assert.equal((await client.callback(duplicate)).ok, false);
  assert.equal(fixture.counts.exchanges, 0);
  assert.equal((await client.callback(back.searchParams)).ok, true);
  assert.equal((await client.callback(back.searchParams)).ok, false);
  assert.equal(fixture.counts.exchanges, 1);
});

test("expired, cancelled and superseded attempts cannot connect", async (t) => {
  const { client, fixture, advance } = await setup(t);
  const first = await client.begin();
  const back = await fixture.authorize(first.authorizeUrl);
  advance(10 * 60_000 + 1);
  assert.equal((await client.callback(back.searchParams)).ok, false);
  const second = await client.begin();
  const back2 = await fixture.authorize(second.authorizeUrl);
  await client.cancel();
  assert.equal((await client.callback(back2.searchParams)).ok, false);
  const third = await client.begin();
  const back3 = await fixture.authorize(third.authorizeUrl);
  const fourth = await client.begin();
  assert.notEqual(new URL(third.authorizeUrl).searchParams.get("state"), new URL(fourth.authorizeUrl).searchParams.get("state"));
  assert.equal((await client.callback(back3.searchParams)).ok, false);
  assert.equal(fixture.counts.exchanges, 0);
});

test("denied consent and rejected code preserve an existing connection", async (t) => {
  const { client, connect, fixture } = await setup(t);
  await connect();
  assert.equal((await connect({ deny: true })).ok, false);
  assert.equal(client.status().connected, true);
  fixture.controls.rejectCode = true;
  assert.equal((await connect()).ok, false);
  assert.equal(client.status().connected, true);
  assert.equal(fixture.counts.revocations, 0);
});

test("duplicate codes, unexpected metadata, rejected DCR and invalid token responses fail closed", async (t) => {
  const { client, fixture } = await setup(t);
  fixture.controls.badMetadata = true;
  await assert.rejects(client.begin(), { code: "invalid_metadata" });
  assert.equal(fixture.counts.registrations, 0);
  fixture.controls.badMetadata = false;
  fixture.controls.failRegistration = true;
  await assert.rejects(client.begin(), { code: "registration_failed" });
  fixture.controls.failRegistration = false;
  let begun = await client.begin();
  let back = await fixture.authorize(begun.authorizeUrl);
  back.searchParams.append("code", "other");
  assert.equal((await client.callback(back.searchParams)).ok, false);
  assert.equal(fixture.counts.exchanges, 0);
  fixture.controls.badTokens = true;
  begun = await client.begin();
  back = await fixture.authorize(begun.authorizeUrl);
  assert.equal((await client.callback(back.searchParams)).ok, false);
  assert.equal(client.status().connected, false);
});

test("parallel expiry refreshes rotate only once, persist the next pair and serve all callers", async (t) => {
  const { client, fixture, connect, advance, saved } = await setup(t);
  await connect();
  const before = saved().session;
  advance(3600_000);
  fixture.controls.tokenDelay = 20;
  await Promise.all(Array.from({ length: 12 }, () => client.rpc("slicemap_workspace_overview")));
  assert.equal(fixture.counts.refreshes, 1);
  assert.notDeepEqual(saved().session, before);
  assert.equal(client.status().connected, true);
});

test("parallel 401 responses share one rotation and retry with the newest access token", async (t) => {
  const { client, fixture, connect } = await setup(t);
  await connect();
  fixture.expireAllAccess();
  fixture.controls.tokenDelay = 20;
  await Promise.all(Array.from({ length: 12 }, () => client.rpc("slicemap_workspace_overview")));
  assert.equal(fixture.counts.refreshes, 1);
  assert.equal(client.status().connected, true);
});

test("rejected or lost rotation is never retried with the spent refresh token", async (t) => {
  const { client, fixture, connect, advance } = await setup(t);
  await connect();
  advance(3600_000);
  fixture.controls.loseRefreshResponse = true;
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => client.rpc("slicemap_workspace_overview")));
  assert.equal(results.every((r) => r.status === "rejected"), true);
  assert.equal(fixture.counts.refreshes, 1);
  assert.equal(client.status().connected, false);
  fixture.controls.loseRefreshResponse = false;
  await connect();
  advance(3600_000);
  fixture.controls.rejectRefresh = true;
  await assert.rejects(client.rpc("slicemap_workspace_overview"), { code: "reconnect_required" });
  await assert.rejects(client.rpc("slicemap_workspace_overview"), { code: "not_connected" });
  assert.equal(fixture.counts.refreshes, 2);
});

test("revoked or forbidden grants fail without a silent workspace fallback", async (t) => {
  const { client, fixture, connect } = await setup(t);
  await connect();
  fixture.controls.forbid = true;
  await assert.rejects(client.rpc("slicemap_get_story", { workspace: "beta" }), { code: "forbidden" });
  assert.equal(fixture.counts.refreshes, 0);
  fixture.controls.forbid = false;
  fixture.controls.revokeAll = true;
  await assert.rejects(client.rpc("slicemap_workspace_overview"), { code: "reconnect_required" });
  assert.equal(fixture.counts.refreshes, 1);
  assert.equal(client.status().connected, false);
});

test("Change workspaces keeps the old grant until success, revokes it, and uses the new selection", async (t) => {
  const { client, fixture, connect } = await setup(t);
  await connect();
  await connect({ workspaces: ["beta"] });
  assert.equal(fixture.counts.registrations, 1);
  assert.equal(fixture.counts.revocations, 1);
  assert.deepEqual(parseWorkspaces(await client.rpc("slicemap_workspace_overview")).map((w) => w.slug), ["beta"]);
});

test("disconnect revokes grants; failed revocation is visible and retryable", async (t) => {
  const { client, fixture, connect, saved } = await setup(t);
  await connect();
  fixture.controls.failRevoke = true;
  await assert.rejects(client.disconnect(), { code: "revocation_failed" });
  assert.equal(client.status().connected, true);
  await connect({ workspaces: ["beta"] });
  assert.match(client.status().error!, /previous grant/);
  fixture.controls.failRevoke = false;
  await client.disconnect();
  assert.equal(client.status().connected, false);
  assert.equal(saved().session, null);
  assert.deepEqual(saved().revocations, []);
  await assert.rejects(client.rpc("slicemap_workspace_overview"), { code: "not_connected" });
});

test("malformed/duplicate workspace responses are refused instead of choosing a workspace", () => {
  assert.throws(() => parseWorkspaces({ workspaces: [{ slug: "a", name: "A" }] }));
  const ws = { slug: "a", name: "A", projects: [] };
  assert.throws(() => parseWorkspaces({ workspaces: [ws, ws] }));
});

test("interrupted refresh after a process restart requires reconnect without spending the old token", async (t) => {
  const { client, connect, saved, fixture } = await setup(t);
  await connect();
  const state = { ...saved(), rotationPending: true };
  await client.dispose();
  const replacement = await createOAuthClient({
    baseUrl: () => fixture.base, redirectUri: () => "http://127.0.0.1:38886/callback", changed() {},
    store: { read: async () => state, write: async () => {} },
  });
  t.after(() => replacement.dispose());
  assert.equal(replacement.status().connected, false);
  assert.equal(replacement.status().canDisconnect, true);
  await assert.rejects(replacement.rpc("slicemap_workspace_overview"), { code: "not_connected" });
  assert.equal(fixture.counts.refreshes, 0);
  await replacement.disconnect();
  assert.equal(fixture.counts.revocations, 1);
});

test("unwritable credentials fail closed in memory and never replay a rotation", async (t) => {
  const { client, connect, saved, fixture } = await setup(t);
  await connect();
  const state = saved();
  (state.session as any).expiresAt = 0;
  const replacement = await createOAuthClient({
    baseUrl: () => fixture.base, redirectUri: () => "http://127.0.0.1:38886/callback", changed() {},
    store: { read: async () => state, write: async () => { throw new Error("fixture disk full"); } },
  });
  t.after(() => replacement.dispose());
  await assert.rejects(replacement.rpc("slicemap_workspace_overview"));
  assert.equal(replacement.status().connected, false);
  await assert.rejects(replacement.rpc("slicemap_workspace_overview"), { code: "credential_store_unavailable" });
  assert.equal(fixture.counts.refreshes, 0);
  await client.dispose();
});

test("two clients over the same secrets share rotation and reread the saved credentials before use", async (t) => {
  const fixture = await oauthFixture();
  const secrets = memorySecrets();
  let clock = Date.now();
  const options = { baseUrl: () => fixture.base, redirectUri: () => "http://127.0.0.1:38886/callback", changed() {}, now: () => clock };
  const first = await createOAuthClient({ ...options, store: secretStore(secrets) });
  const begun = await first.begin();
  await first.callback((await fixture.authorize(begun.authorizeUrl)).searchParams);
  const second = await createOAuthClient({ ...options, store: secretStore(secrets) });
  t.after(async () => { await first.dispose(); await second.dispose(); await fixture.close(); });
  clock += 3600_000;
  fixture.controls.tokenDelay = 20;
  await Promise.all(Array.from({ length: 10 }, (_, index) => (index % 2 ? first : second).rpc("slicemap_workspace_overview")));
  assert.equal(fixture.counts.refreshes, 1);
  await first.disconnect();
  await assert.rejects(second.rpc("slicemap_workspace_overview"), { code: "not_connected" });
  assert.equal(fixture.counts.refreshes, 1);
});

test("the secrets store keeps tokens only in the secret, as JSON, and refuses unreadable data", async () => {
  const secrets = memorySecrets();
  const store = secretStore(secrets, "oauth-test");
  assert.equal(await store.read(), undefined);
  await store.write({ version: 1, session: { accessToken: "sm_oat_x" } });
  assert.deepEqual(JSON.parse(secrets.data["oauth-test"]!), { version: 1, session: { accessToken: "sm_oat_x" } });
  assert.deepEqual(await store.read(), { version: 1, session: { accessToken: "sm_oat_x" } });
  secrets.data["oauth-test"] = "{not json";
  await assert.rejects(store.read());
});

test("RFC 9207: the browser's answer must name this issuer; otherwise the code is never exchanged", async (t) => {
  const { fixture, client, connect } = await setup(t);
  fixture.controls.declareIss = true;
  fixture.controls.issParameter = "issuer";
  assert.equal((await connect()).ok, true, "a matching iss connects");
  assert.equal(fixture.counts.exchanges, 1);

  for (const [label, iss] of [["another server", "https://evil.invalid"], ["twice", ["issuer", "issuer"]], ["missing although announced", null]] as const) {
    fixture.controls.issParameter = iss as string | string[] | null;
    const begun = await client.begin();
    const back = await fixture.authorize(begun.authorizeUrl);
    const result = await client.callback(back.searchParams);
    assert.equal(result.ok, false, label);
    assert.match(result.message, /unexpected server/, label);
    assert.equal(fixture.counts.exchanges, 1, `${label}: the code is not exchanged`);
    assert.equal(client.status().pending, false, `${label}: the attempt is over`);
  }
  assert.equal(client.status().connected, true, "the earlier connection is kept");

  fixture.controls.declareIss = false;
  fixture.controls.issParameter = null;
  assert.equal((await connect()).ok, true, "a server that does not announce iss may leave it out");
});

// The live server (06.12.2026) announces authorization_response_iss_parameter_supported and sends
// iss=https%3A%2F%2Fapp.slicemap.dev, without a trailing slash, in the browser's answer.
test("RFC 9207 against the real server's exact iss, whatever form the server address has in Settings", async () => {
  const real = "https://app.slicemap.dev";
  const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${real}/.well-known/oauth-authorization-server`) {
      return answer({ issuer: real, authorization_endpoint: `${real}/oauth/authorize`, token_endpoint: `${real}/api/oauth/token`, registration_endpoint: `${real}/api/oauth/register`, revocation_endpoint: `${real}/api/oauth/revoke`, code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], authorization_response_iss_parameter_supported: true });
    }
    if (url === `${real}/api/oauth/register`) return answer({ client_id: "sm_client_test" }, 201);
    if (url === `${real}/api/oauth/token`) return answer({ access_token: "sm_oat_live", refresh_token: "sm_ort_live", token_type: "Bearer", expires_in: 3600, scope: "mcp" });
    return answer({ error: "not_found" }, 404);
  }) as typeof fetch;
  for (const setting of ["https://app.slicemap.dev", "https://app.slicemap.dev/", "HTTPS://APP.SLICEMAP.DEV/"]) {
    let saved: unknown;
    const client = await createOAuthClient({
      baseUrl: () => serverUrl(setting), // what worker/main.ts stores from the setting
      redirectUri: () => "http://127.0.0.1:47613/slicemap/callback",
      store: { read: async () => saved, write: async (value) => { saved = structuredClone(value); } },
      changed() {}, fetch: fakeFetch,
    });
    try {
      const state = new URL((await client.begin()).authorizeUrl).searchParams.get("state")!;
      const back = new URLSearchParams(`code=live_code&state=${encodeURIComponent(state)}&iss=https%3A%2F%2Fapp.slicemap.dev`);
      const result = await client.callback(back);
      assert.equal(result.ok, true, `${setting}: ${result.message}`);
      assert.equal(client.status().connected, true, setting);

      const again = new URL((await client.begin()).authorizeUrl).searchParams.get("state")!;
      const slash = await client.callback(new URLSearchParams(`code=c2&state=${encodeURIComponent(again)}&iss=https%3A%2F%2Fapp.slicemap.dev%2F`));
      assert.equal(slash.ok, false, `${setting}: an iss with a trailing slash is another string and is refused`);
    } finally {
      await client.dispose();
    }
  }
});

test("every token refresh logs its outcome by kind, and the log never holds a token, code or state", async (t) => {
  const logs: string[] = [];
  let tokenFailure: "dns" | "timeout" | null = null;
  const fetchFor = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (tokenFailure && url.endsWith("/api/oauth/token")) {
      if (tokenFailure === "dns") throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("getaddrinfo ENOTFOUND app.slicemap.dev"), { code: "ENOTFOUND" }) });
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }
    return fetch(input, init);
  }) as typeof fetch;
  const { client, fixture, advance, saved } = await setup(t, { log: (line) => logs.push(line), fetch: fetchFor, sleep: async () => {} });
  const secrets: string[] = [];
  const connect = async () => {
    const begun = await client.begin();
    const authorize = new URL(begun.authorizeUrl).searchParams;
    const callback = await fixture.authorize(begun.authorizeUrl);
    secrets.push(authorize.get("state")!, authorize.get("code_challenge")!, callback.searchParams.get("code")!);
    assert.equal((await client.callback(callback.searchParams)).ok, true);
  };
  const sessionSecrets = () => {
    const session = saved().session as { accessToken: string; refreshToken: string } | null;
    if (session) secrets.push(session.accessToken, session.refreshToken);
  };
  const refresh = async () => {
    sessionSecrets();
    advance(3600_000);
    await client.rpc("slicemap_workspace_overview").catch(() => undefined);
    sessionSecrets();
  };

  await connect();
  await refresh();
  fixture.controls.rejectRefresh = true;
  await refresh();
  fixture.controls.rejectRefresh = false;
  await connect();
  fixture.controls.loseRefreshResponse = true;
  await refresh();
  fixture.controls.loseRefreshResponse = false;
  await connect();
  tokenFailure = "dns";
  await refresh();
  tokenFailure = null;
  await connect();
  tokenFailure = "timeout";
  await refresh();

  assert.deepEqual(logs, [
    "token refresh: ok",
    "token refresh failed: server answered 400 invalid_grant; the session was closed",
    logs[2],
    "token refresh failed: not sent (ENOTFOUND); the session was kept, trying again in 2 s",
    "token refresh failed: not sent (ENOTFOUND); the session was kept, trying again in 5 s",
    "token refresh failed: not sent (ENOTFOUND); the session was kept, the next call tries again",
    "token refresh failed: timeout, no answer in 20 s; the session was closed",
  ]);
  assert.match(logs[2]!, /^token refresh failed: connection failed( \([A-Z_]+\))?; the session was closed$/, "a lost answer after the request was sent");
  assert.ok(secrets.length >= 10 && secrets.every((secret) => typeof secret === "string" && secret.length >= 8));
  for (const line of logs) {
    for (const secret of secrets) assert.equal(line.includes(secret), false, `a secret reached the log: ${line}`);
    assert.doesNotMatch(line, /sm_oat_|sm_ort_|state=|code=/);
  }
});

test("failure kinds name only Node's error codes", () => {
  const failed = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(`connect ${code} 10.0.0.1:443 token=sm_ort_secret`), { code }) });
  assert.equal(transportFailure(failed("ECONNREFUSED")), "not sent (ECONNREFUSED)");
  assert.equal(transportFailure(failed("UND_ERR_CONNECT_TIMEOUT")), "not sent (UND_ERR_CONNECT_TIMEOUT)");
  assert.equal(transportFailure(failed("ECONNRESET")), "connection failed (ECONNRESET)");
  assert.equal(transportFailure(failed("sm_ort_not_a_code")), "connection failed", "anything that is not an error code name is dropped");
  assert.equal(transportFailure(new DOMException("aborted", "AbortError")), "stopped by the plugin");
  assert.equal(transportFailure("plain text sm_oat_x"), "connection failed");
});

// A port nothing listens on: requests sent there fail in the real network stack (ECONNREFUSED).
async function closedPort(): Promise<number> {
  const { createServer } = await import("node:net");
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** A client whose token requests can be cut off; sleeps move its clock instead of waiting. */
async function unsentSetup(t: TestContext) {
  const logs: string[] = [];
  const pauses: number[] = [];
  const dead = `http://127.0.0.1:${await closedPort()}`;
  const network = { downFor: 0, tokenRequests: 0, mode: "refused" as "refused" | "connect-timeout" | "timeout" | "reset" };
  let move = (_ms: number) => {};
  const fetchFor = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/api/oauth/token") && new URLSearchParams(String(init?.body)).get("grant_type") === "refresh_token") {
      network.tokenRequests++;
      if (network.downFor > 0) {
        network.downFor--;
        if (network.mode === "refused") return fetch(`${dead}/api/oauth/token`, init); // the real network stack fails
        if (network.mode === "connect-timeout") {
          move(10_500);
          throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("Connect Timeout Error (attempted address: 10.255.255.1:443, timeout: 10000ms)"), { name: "ConnectTimeoutError", code: "UND_ERR_CONNECT_TIMEOUT" }) });
        }
        if (network.mode === "timeout") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
      }
    }
    return fetch(input, init);
  }) as typeof fetch;
  const setupResult = await setup(t, {
    log: (line) => logs.push(line),
    fetch: fetchFor,
    sleep: async (ms) => { pauses.push(ms); move(ms); },
  });
  move = setupResult.advance;
  return { ...setupResult, logs, pauses, network };
}

test("waking from sleep with no network yet: a refresh that never left keeps the session and tries again after a pause", async (t) => {
  const { client, connect, advance, saved, fixture, logs, pauses, network } = await unsentSetup(t);
  await connect();
  const before = (saved().session as { refreshToken: string }).refreshToken;
  advance(8 * 3600_000); // the Mac slept; the access token expired long ago
  network.downFor = 1; // the first refresh after waking finds no network
  await client.rpc("slicemap_workspace_overview");
  assert.deepEqual(pauses, [2_000]);
  assert.equal(network.tokenRequests, 2);
  assert.equal(fixture.counts.refreshes, 1, "the first request never reached the server");
  assert.notEqual((saved().session as { refreshToken: string }).refreshToken, before, "the unspent token rotated once the network was back");
  assert.equal(saved().rotationPending, false);
  assert.deepEqual(logs, [
    "token refresh failed: not sent (ECONNREFUSED); the session was kept, trying again in 2 s",
    "token refresh: ok",
  ]);
});

test("still no network after the pauses: the session stays, through a restart too, and the next call refreshes it", async (t) => {
  const { client, connect, advance, saved, fixture, logs, pauses, network } = await unsentSetup(t);
  await connect();
  const before = (saved().session as { refreshToken: string }).refreshToken;
  advance(8 * 3600_000);
  network.downFor = 100;
  await assert.rejects(client.rpc("slicemap_workspace_overview"), { code: "unreachable" });
  assert.deepEqual(pauses, [2_000, 5_000], "three tries within 10 s");
  assert.equal(network.tokenRequests, 3);
  assert.equal(fixture.counts.refreshes, 0);
  assert.equal(client.status().connected, true);
  assert.equal(client.status().error, null, "no Connect again");
  assert.equal(saved().rotationPending, false, "the in-flight mark is cleared, so a restart keeps the session");
  assert.equal((saved().session as { refreshToken: string }).refreshToken, before);
  assert.equal(logs.at(-1), "token refresh failed: not sent (ECONNREFUSED); the session was kept, the next call tries again");

  // Calls right behind the failed try do not repeat it.
  await assert.rejects(client.rpc("slicemap_workspace_overview"), { code: "unreachable" });
  assert.equal(network.tokenRequests, 3);

  // A restarted worker reads the same credentials and is still connected.
  const replacement = await createOAuthClient({
    baseUrl: () => fixture.base, redirectUri: () => "http://127.0.0.1:47613/slicemap/callback", changed() {},
    store: { read: async () => structuredClone(saved()), write: async () => {} },
  });
  t.after(() => replacement.dispose());
  assert.equal(replacement.status().connected, true);

  // The network is back: the next call (after the short hold) spends the old, unspent token.
  network.downFor = 0;
  advance(6_000);
  await client.rpc("slicemap_workspace_overview");
  assert.equal(fixture.counts.refreshes, 1);
  assert.notEqual((saved().session as { refreshToken: string }).refreshToken, before);
  assert.equal(logs.at(-1), "token refresh: ok");
});

test("a connect timeout is not sent either, but takes 10 s, so the next call retries instead of a pause", async (t) => {
  const { client, connect, advance, fixture, logs, pauses, network } = await unsentSetup(t);
  await connect();
  advance(3600_000);
  network.mode = "connect-timeout";
  network.downFor = 1;
  await assert.rejects(client.rpc("slicemap_workspace_overview"), { code: "unreachable" });
  assert.deepEqual(pauses, []);
  assert.equal(network.tokenRequests, 1);
  assert.equal(client.status().connected, true);
  assert.deepEqual(logs, ["token refresh failed: not sent (UND_ERR_CONNECT_TIMEOUT); the session was kept, the next call tries again"]);
  advance(6_000);
  await client.rpc("slicemap_workspace_overview");
  assert.equal(fixture.counts.refreshes, 1);
});

test("parallel calls with no network share one try and keep the session", async (t) => {
  const { client, connect, advance, network } = await unsentSetup(t);
  await connect();
  advance(3600_000);
  network.downFor = 100;
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => client.rpc("slicemap_workspace_overview")));
  assert.equal(results.every((r) => r.status === "rejected" && (r.reason as { code?: string }).code === "unreachable"), true);
  assert.equal(network.tokenRequests, 3, "one try of three requests, not one per call");
  assert.equal(client.status().connected, true);
});

test("a refresh that may have reached the server (a timeout after sending, a reset, a lost answer) closes the session and is never retried", async (t) => {
  for (const mode of ["timeout", "reset"] as const) {
    const { client, connect, advance, fixture, logs, pauses, network } = await unsentSetup(t);
    await connect();
    advance(3600_000);
    network.mode = mode;
    network.downFor = 1;
    await assert.rejects(client.rpc("slicemap_workspace_overview"), { code: "reconnect_required" });
    assert.equal(network.tokenRequests, 1, `${mode}: no second request`);
    assert.deepEqual(pauses, []);
    assert.equal(client.status().connected, false);
    assert.match(logs.at(-1)!, /; the session was closed$/);
    await assert.rejects(client.rpc("slicemap_workspace_overview"), { code: "not_connected" });
    assert.equal(fixture.counts.refreshes, 0);
  }
  const { client, connect, advance, fixture, network } = await unsentSetup(t);
  await connect();
  advance(3600_000);
  fixture.controls.loseRefreshResponse = true; // the server rotated, the answer was lost
  await assert.rejects(client.rpc("slicemap_workspace_overview"), { code: "reconnect_required" });
  assert.equal(network.tokenRequests, 1);
  assert.equal(client.status().connected, false);
});

test("a reload during the pause stops the try and keeps the unspent session", async (t) => {
  const fixture = await oauthFixture();
  t.after(() => fixture.close());
  let saved: any;
  let clock = Date.now();
  const dead = `http://127.0.0.1:${await closedPort()}`;
  let pausing: () => void = () => {};
  const paused = new Promise<void>((resolve) => { pausing = resolve; });
  const client = await createOAuthClient({
    baseUrl: () => fixture.base, redirectUri: () => "http://127.0.0.1:47613/slicemap/callback", changed() {}, now: () => clock,
    store: { read: async () => saved, write: async (value) => { saved = structuredClone(value); } },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const refresh = url.endsWith("/api/oauth/token") && new URLSearchParams(String(init?.body)).get("grant_type") === "refresh_token";
      return fetch(refresh ? `${dead}/api/oauth/token` : input, init);
    }) as typeof fetch,
    sleep: (_ms, signal) => new Promise((_resolve, reject) => { pausing(); signal.addEventListener("abort", () => reject(signal.reason)); }),
  });
  const begun = await client.begin();
  await client.callback((await fixture.authorize(begun.authorizeUrl)).searchParams);
  clock += 3600_000;
  const call = client.rpc("slicemap_workspace_overview");
  await paused;
  const disposed = client.dispose();
  await assert.rejects(call, { code: "disposed" });
  await disposed;
  assert.equal(saved.rotationPending, false);
  assert.notEqual(saved.session, null);
});

test("failure kinds: only a request that surely never left counts as not sent", () => {
  const failed = (code: string, message = `connect ${code} 10.0.0.1:443`) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(message), { code }) });
  const refusedTwice = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new AggregateError([failed("ECONNREFUSED").cause, failed("ECONNREFUSED").cause]), { code: "ECONNREFUSED" }) });
  for (const cause of [failed("ENOTFOUND"), failed("EAI_AGAIN"), failed("ENETUNREACH"), failed("EADDRNOTAVAIL"), refusedTwice, failed("UND_ERR_CONNECT_TIMEOUT"),
    failed("DEPTH_ZERO_SELF_SIGNED_CERT"), failed("CERT_NOT_YET_VALID"), failed("ERR_TLS_CERT_ALTNAME_INVALID"), failed("ERR_SSL_WRONG_VERSION_NUMBER"),
    failed("ECONNRESET", "Client network socket disconnected before secure TLS connection was established")]) {
    assert.equal(requestNotSent(cause), true, transportFailure(cause));
  }
  assert.equal(transportFailure(refusedTwice), "not sent (ECONNREFUSED)");
  assert.equal(transportFailure(failed("ECONNRESET", "Client network socket disconnected before secure TLS connection was established")), "not sent (ECONNRESET before TLS was set up)");
  for (const cause of [failed("ECONNRESET", "read ECONNRESET"), failed("UND_ERR_SOCKET", "other side closed"), failed("ETIMEDOUT"), failed("EPIPE"),
    new DOMException("The operation was aborted due to timeout", "TimeoutError"), new DOMException("aborted", "AbortError"), "plain text"]) {
    assert.equal(requestNotSent(cause), false, transportFailure(cause));
  }
});

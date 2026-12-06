// The worker end to end over Orca's mock host and the test OAuth issuer from bb's tests:
// browser sign-in through the loopback receiver, tokens kept in secrets, the board and Start.
import { assert, hostError, mockHost, mountWorker, test } from "orca/testing";
import nodeAssert from "node:assert/strict";
import * as main from "../worker/main.ts";
import { oauthFixture } from "./fixtures/oauth-server.ts";
import { SlicemapError } from "../lib/oauth.ts";
import { callbackReceiver } from "../worker/callback-server.ts";

type Answer = { ok: boolean; error?: { code: string; message: string; workspace?: string } } & Record<string, any>;

const projectList = {
  projects: [
    { id: "proj-1", name: "app", kind: "git", hostId: "local", path: "/nonexistent/app" },
    { id: "proj-2", name: "notes", kind: "folder", hostId: "local", path: "/nonexistent/notes" },
  ],
  truncated: false,
};

async function setup(results: Record<string, unknown> = {}) {
  const fixture = await oauthFixture();
  const host = mockHost({
    settings: { appUrl: fixture.base },
    results: {
      "secrets.protection": { status: "os-keyring" },
      "project.list": projectList,
      "workspace.readContext": { workspaceId: "identity:wt2:local:abc", branch: "main", displayName: "app", terminals: [] },
      "workspace.list": { workspaces: [{ id: "identity:wt2:local:abc", kind: "worktree", name: "app", projectId: "proj-1", path: "/nonexistent/app", branch: "main", hostId: "local" }], truncated: false },
      "workspace.create": { workspaceId: "identity:wt2:local:new" },
      ...results,
    },
  });
  const worker = await mountWorker(main, { host });
  const request = (name: string, input?: unknown) => worker.request(name as never, input as never) as Promise<Answer>;
  async function signIn(workspaces?: string[]) {
    const begun = await request("connection.begin");
    assert.equal(begun.ok, true, JSON.stringify(begun));
    const back = await fixture.authorize(begun.authorizeUrl, { workspaces });
    const page = await fetch(back);
    return { begun, back, page, html: await page.text() };
  }
  async function close() {
    await worker.deactivate();
    await fixture.close();
  }
  return { fixture, host, worker, request, signIn, close };
}

test("sign-in goes through the browser and the loopback receiver; tokens stay in secrets", async () => {
  const { fixture, host, request, signIn, close } = await setup();
  try {
    const before = await request("connection.get", {});
    assert.equal(before.ok, true);
    assert.equal(before.connection.connected, false);
    assert.equal(before.connection.host, new URL(fixture.base).host);

    const { begun, back, page, html } = await signIn();
    const authorize = new URL(begun.authorizeUrl);
    const redirect = new URL(authorize.searchParams.get("redirect_uri")!);
    assert.equal(redirect.hostname, "127.0.0.1");
    assert.equal(redirect.pathname, "/slicemap/callback");
    assert.equal(back.origin, redirect.origin, "the browser comes back to the worker's receiver");
    assert.equal(page.status, 200);
    assert.match(html, /Connected to Slicemap/);
    nodeAssert.doesNotMatch(html, /sm_oat_|sm_ort_|code=/);
    assert.equal(fixture.registrations[0]?.client_name, "Orca · Slicemap plugin");

    const after = await request("connection.get", {});
    assert.equal(after.connection.connected, true);
    assert.deepEqual(after.connection.workspaces.map((w: { name: string }) => w.name), ["My workspace", "Юайти"]);

    const data = host.data();
    assert.match(String(data.secrets.oauth), /sm_oat_fixture/);
    nodeAssert.doesNotMatch(JSON.stringify({ storage: data.storage, settings: data.settings }), /sm_oat_|sm_ort_/);
    nodeAssert.doesNotMatch(JSON.stringify(after), /sm_oat_|sm_ort_/);
  } finally {
    await close();
  }
});

test("a project linked by hand shows its board, and Start creates a worktree with the agent and prompt", async () => {
  const { host, request, signIn, close } = await setup();
  try {
    await signIn();
    const projects = await request("projects.get");
    assert.equal(projects.ok, true);
    assert.deepEqual(projects.view.projects.map((p: { id: string }) => p.id), ["proj-1"], "folders have no worktrees");
    assert.equal(projects.view.focusedProjectId, "proj-1");
    assert.equal(projects.view.links["proj-1"].slug, null);

    const linked = await request("projects.link", { projectId: "proj-1", link: { workspace: "alpha", slug: "project-a" } });
    assert.equal(linked.ok, true, JSON.stringify(linked));
    assert.deepEqual([linked.link.slug, linked.link.workspace, linked.link.source], ["project-a", "alpha", "manual"]);

    const board = await request("board.get", { projectId: "proj-1", release: null });
    assert.equal(board.ok, true, JSON.stringify(board));
    assert.equal(board.board.next.story.number, "AA-1");
    assert.equal(board.board.workspaceName, "My workspace");

    // Orca applies its branch prefix setting at creation; the worker reads the branch back.
    host.respond("workspace.list", {
      workspaces: [
        { id: "identity:wt2:local:abc", kind: "worktree", name: "app", projectId: "proj-1", path: "/nonexistent/app", branch: "main", hostId: "local" },
        { id: "identity:wt2:local:new", kind: "worktree", name: "aa-1-story-my-workspace", projectId: "proj-1", path: "/nonexistent/new", branch: "sam/aa-1-story-my-workspace", hostId: "local" },
      ],
      truncated: false,
    });
    const started = await request("story.start", { projectId: "proj-1", storyId: "story-alpha", agent: "codex" });
    assert.equal(started.ok, true, JSON.stringify(started));
    assert.equal(started.name, "aa-1-story-my-workspace");
    assert.equal(started.branch, "sam/aa-1-story-my-workspace");
    const call = host.callsOf("workspace.create")[0] as Record<string, unknown>;
    assert.equal(call.projectId, "proj-1");
    assert.equal(call.name, "aa-1-story-my-workspace");
    assert.equal(call.agent, "codex");
    assert.equal(call.open, true);
    assert.equal("setup" in call, false, "setup follows the project's settings unless the person skips it");
    assert.match(String(call.prompt), /slicemap_skill/);
    assert.match(String(call.prompt), /sm-walk/);
    assert.match(String(call.prompt), /AA-1/);
    assert.match(String(call.prompt), /alpha/);
  } finally {
    await close();
  }
});

test("a setup script that needs a decision offers a start without it; other refusals name Orca's reason", async () => {
  const { host, request, signIn, close } = await setup({
    "workspace.create": () => { throw hostError("action_failed", "this project's setup script needs a decision; pass setup: 'skip' or create it in Orca"); },
  });
  try {
    await signIn();
    await request("projects.link", { projectId: "proj-1", link: { workspace: "alpha", slug: "project-a" } });
    const refused = await request("story.start", { projectId: "proj-1", storyId: "story-alpha", agent: "claude" });
    assert.equal(refused.ok, false);
    assert.equal(refused.error?.code, "setup_decision", JSON.stringify(refused));
    host.respond("workspace.create", () => { throw hostError("action_failed", "disk full"); });
    const failed = await request("story.start", { projectId: "proj-1", storyId: "story-alpha", agent: "claude", skipSetup: true });
    assert.equal(failed.error?.code, "create_failed");
    assert.equal(failed.error?.message, "Orca could not create the worktree: disk full.");
    const last = host.callsOf("workspace.create").at(-1) as Record<string, unknown>;
    assert.equal(last.setup, "skip");
  } finally {
    await close();
  }
});

test("revoked access, a lost workspace and an unreachable server come back with their action", async () => {
  const { fixture, request, signIn, close } = await setup();
  try {
    await signIn();
    await request("projects.link", { projectId: "proj-1", link: { workspace: "beta", slug: "project-b" } });

    fixture.controls.availableWorkspaces = ["alpha"];
    await request("connection.get", { refresh: true });
    const lost = await request("board.get", { projectId: "proj-1", release: null, refresh: true });
    assert.equal(lost.error?.code, "workspace_unavailable");
    assert.equal(lost.error?.workspace, "Юайти", "named by the workspace name saved with the link");

    fixture.controls.revokeAll = true;
    const revoked = await request("connection.get", { refresh: true });
    assert.equal(revoked.connection.connected, false);
    assert.match(String(revoked.connection.notice), /revoked/);
  } finally {
    await close();
  }
});

test("an unreachable server is reported as such when connecting", async () => {
  const host = mockHost({ settings: { appUrl: "http://127.0.0.1:9" }, results: { "secrets.protection": { status: "os-keyring" } } });
  const worker = await mountWorker(main, { host });
  try {
    const begun = (await worker.request("connection.begin" as never)) as Answer;
    assert.equal(begun.ok, false);
    assert.equal(begun.error?.code, "unreachable");
  } finally {
    await worker.deactivate();
  }
});

test("without an OS key store the plugin says so and does not start a sign-in", async () => {
  const host = mockHost({ results: { "secrets.protection": { status: "unavailable" } } });
  const worker = await mountWorker(main, { host });
  try {
    const view = (await worker.request("connection.get" as never, {} as never)) as Answer;
    assert.equal(view.connection.problem.code, "secrets_unavailable");
    const begun = (await worker.request("connection.begin" as never)) as Answer;
    assert.equal(begun.error?.code, "secrets_unavailable");
  } finally {
    await worker.deactivate();
  }
});

test("disconnect revokes the grant and clears the session from secrets", async () => {
  const { fixture, host, request, signIn, close } = await setup();
  try {
    await signIn();
    const done = await request("connection.disconnect");
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.equal(fixture.counts.revocations, 1);
    const saved = JSON.parse(String(host.data().secrets.oauth));
    assert.equal(saved.session, null);
    assert.equal((await request("connection.get", {})).connection.connected, false);
  } finally {
    await close();
  }
});

test("a status check while a sign-in starts keeps the receiver listening (regression 06.12.2026)", async () => {
  const { fixture, request, close } = await setup();
  try {
    // Hold begin() on the issuer's metadata: oauth.ts notifies `changed` before the attempt exists,
    // and the panel answers that notification with connection.get.
    fixture.controls.metadataDelay = 300;
    const begin = request("connection.begin");
    await new Promise((resolve) => setTimeout(resolve, 60));
    const during = await request("connection.get", {});
    assert.equal(during.ok, true);
    const begun = await begin;
    assert.equal(begun.ok, true, JSON.stringify(begun));
    await request("connection.get", {});
    const back = await fixture.authorize(begun.authorizeUrl);
    const page = await fetch(back);
    assert.equal(page.status, 200, "the browser reaches the receiver after the status checks");
    assert.equal((await request("connection.get", {})).connection.connected, true);
  } finally {
    await close();
  }
});

test("a refused consent closes the receiver; an answer with a wrong state leaves it open (review 2)", async () => {
  const { fixture, request, close } = await setup();
  try {
    const begun = await request("connection.begin");
    const back = await fixture.authorize(begun.authorizeUrl);
    const stale = new URL(back);
    stale.searchParams.set("state", "an-old-tab");
    assert.equal((await fetch(stale)).status, 400, "a wrong state is refused");
    assert.equal((await fetch(back)).status, 200, "the receiver still takes the real answer");

    const denied = await request("connection.begin");
    const refused = await fixture.authorize(denied.authorizeUrl, { deny: true });
    assert.equal((await fetch(refused)).status, 400);
    await nodeAssert.rejects(fetch(refused), "after a refused consent the port is closed");
  } finally {
    await close();
  }
});

test("an unreadable saved sign-in says so and can be reset (review 5)", async () => {
  const fixture = await oauthFixture();
  const host = mockHost({
    settings: { appUrl: fixture.base },
    secrets: { oauth: "{not json" },
    results: { "secrets.protection": { status: "os-keyring" } },
  });
  const worker = await mountWorker(main, { host });
  try {
    const view = (await worker.request("connection.get" as never, {} as never)) as Answer;
    assert.equal(view.connection.problem.code, "credentials_invalid");
    assert.match(view.connection.problem.message, /can't be read/);
    const disconnect = (await worker.request("connection.disconnect" as never)) as Answer;
    assert.equal(disconnect.error?.code, "credentials_invalid");
    assert.equal(((await worker.request("connection.reset" as never)) as Answer).ok, true);
    assert.equal("oauth" in host.data().secrets, false, "the unreadable secret is gone");
    const after = (await worker.request("connection.get" as never, {} as never)) as Answer;
    assert.equal(after.connection.problem, null);
    assert.equal(((await worker.request("connection.begin" as never)) as Answer).ok, true);
  } finally {
    await worker.deactivate();
    await fixture.close();
  }
});

test("a saved link to a workspace that left the grant is explained by name (review 1)", async () => {
  const { fixture, request, signIn, close } = await setup();
  try {
    await signIn();
    await request("projects.link", { projectId: "proj-1", link: { workspace: "beta", slug: "project-b" } });
    fixture.controls.availableWorkspaces = ["alpha"];
    await request("connection.get", { refresh: true });
    const view = await request("projects.get");
    const link = view.view.links["proj-1"];
    assert.equal(link.workspace, null);
    assert.equal(link.problem.code, "workspace_unavailable");
    assert.equal(link.problem.workspace, "Юайти", "the saved workspace name, not its slug");
  } finally {
    await close();
  }
});

test("the focused Orca project follows the workspace in focus", async () => {
  const { host, request, close } = await setup();
  try {
    assert.equal((await request("projects.focused")).projectId, "proj-1");
    host.respond("workspace.readContext", null);
    assert.equal((await request("projects.focused")).projectId, null);
  } finally {
    await close();
  }
});

test("disconnect_required becomes an error the panel answers with Disconnect", () => {
  const info = main.toError(new SlicemapError("disconnect_required", "Use Disconnect to remove earlier grants before connecting again."));
  assert.equal(info.code, "disconnect_required");
  assert.equal(main.toError(new SlicemapError("invalid_credentials", "x")).code, "credentials_invalid");
  assert.equal(main.toError(new SlicemapError("credential_store_unavailable", "x")).code, "secrets_unavailable");
});

test("while a sign-in waits, the receiver makes a host call every interval so Orca keeps the worker (review 14)", async () => {
  let calls = 0;
  const receiver = callbackReceiver({
    onCallback: async () => ({ ok: true, message: "" }),
    preferredPort: 0,
    keepAwake: async () => { calls += 1; },
    keepAwakeMs: 20,
  });
  await receiver.start();
  await new Promise((resolve) => setTimeout(resolve, 75));
  receiver.stop("test");
  const seen = calls;
  nodeAssert.ok(seen >= 2, `keepAwake ran ${seen} times in 75 ms`);
  await new Promise((resolve) => setTimeout(resolve, 60));
  nodeAssert.equal(calls, seen, "it stops with the receiver");
});

test("variant A: a project with two maps shows one map, picked by default or by hand and kept in the link", async () => {
  const { fixture, host, request, signIn, close } = await setup();
  try {
    fixture.controls.secondMap = { firstActive: false };
    await signIn();
    await request("projects.link", { projectId: "proj-1", link: { workspace: "alpha", slug: "project-a" } });

    const byDefault = await request("board.get", { projectId: "proj-1", release: null });
    assert.equal(byDefault.ok, true, JSON.stringify(byDefault));
    assert.deepEqual(byDefault.board.maps.map((m: { title: string }) => m.title), ["Main map", "Second map"]);
    assert.equal(byDefault.board.mapId, "map2-alpha", "no pick and no .slicemap.json: the map with an active release");
    assert.equal(byDefault.board.next.story.number, "AA-2");
    assert.deepEqual([byDefault.board.next.criteriaDone, byDefault.board.next.criteriaTotal], [1, 2]);
    assert.match(byDefault.board.next.url, /\/m\/map2-alpha\?story=story2-alpha$/);
    const stories = (board: { groups: Array<{ stories: Array<{ number: string }> }> }) => board.groups.flatMap((g) => g.stories.map((s) => s.number));
    assert.deepEqual(stories(byDefault.board), ["AA-2"], "the other map's story is not on this board");
    assert.deepEqual(byDefault.board.releases.map((r: { name: string }) => r.name), ["Later", "__backlog__"]);
    const flow = fixture.calls.filter((c) => c.tool === "slicemap_flow_state").at(-1)!;
    assert.deepEqual(flow.params, { projectSlug: "project-a", storyMapId: "map2-alpha", reconciliation: "map", workspace: "alpha" });

    const picked = await request("projects.map", { projectId: "proj-1", mapId: "map-alpha" });
    assert.equal(picked.ok, true, JSON.stringify(picked));
    assert.deepEqual((host.data().storage as Record<string, any>).projectMaps["proj-1"], { workspace: "alpha", slug: "project-a", server: fixture.base, mapId: "map-alpha" });
    const main = await request("board.get", { projectId: "proj-1", release: null });
    assert.equal(main.board.mapId, "map-alpha");
    assert.equal(main.board.release, "Now", "the picked map has no active release, so the board opens its first release");
    assert.deepEqual(stories(main.board), ["AA-1"]);
    assert.equal(main.board.next, null, "no next story without an active release");
    assert.equal((await request("board.get", { projectId: "proj-1", release: "Later" })).board.release, "Now", "the other map's release is not a choice here");

    const unknown = await request("projects.map", { projectId: "proj-1", mapId: "map-gone" });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.error?.code, "failed");

    // A new link starts from its default map again.
    await request("projects.link", { projectId: "proj-1", link: { workspace: "alpha", slug: "project-a" } });
    assert.equal((host.data().storage as Record<string, any>).projectMaps["proj-1"], undefined);
    assert.equal((await request("board.get", { projectId: "proj-1", release: null })).board.mapId, "map2-alpha");
  } finally {
    await close();
  }
});

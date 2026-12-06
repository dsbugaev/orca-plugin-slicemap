import { afterEach, assert, mockHost, mount, test, type TestPanel } from "orca/testing";
import type { Fail } from "./protocol.ts";
import * as panelModule from "./panel.tsx";
import { connected, linkedProjects, sportsClubBoard } from "./fixtures.ts";

let panel: TestPanel | undefined;
afterEach(async () => { await panel?.unmount(); panel = undefined; });
const ok = <T extends object>(value: T) => ({ ok: true as const, ...value });
const result = ok({ workspaceId: "mock-created", name: "club-6-copy", branch: "sam/club-6-copy-2" });
const success = { text: "Started CLUB-6 in club-6-copy, branch sam/club-6-copy-2." };
const context = { context: { branch: "sam/club-6-copy-2", displayName: "club-6-copy", terminals: [] } };
const pause = () => new Promise(resolve => setTimeout(resolve, 30));
async function until(check: () => boolean) {
  const end = Date.now() + 2000;
  while (!check()) { if (Date.now() > end) throw new Error("mock handler did not run"); await pause(); }
}
type StartReply = typeof result | Fail;
function mock(initialFocus: string | null = "p-club", startAnswer: () => StartReply | Promise<StartReply> = () => result) {
  let focused = initialFocus;
  let focusedAnswer: (() => { ok: true; projectId: string | null } | Promise<{ ok: true; projectId: string | null }>) | null = null;
  let starts = 0;
  let focusReads = 0;
  const host = mockHost({ requests: {
    "connection.get": ok({ connection: connected }),
    "projects.get": () => ok({ view: { ...linkedProjects, projects: [...linkedProjects.projects, { id: "p-third", name: "third", hostId: "local", local: true }], links: { ...linkedProjects.links, "p-third": { ...linkedProjects.links["p-club"]!, projectId: "p-third" } }, focusedProjectId: focused } }),
    "projects.focused": () => { focusReads++; return focusedAnswer ? focusedAnswer() : ok({ projectId: focused }); },
    "board.get": ({ projectId }) => ok({ board: { ...sportsClubBoard, projectId } }),
    "story.start": () => { starts++; return startAnswer(); },
  }});
  return { host, focus: (value: string | null) => { focused = value; },
    deferFocus: (answer: NonNullable<typeof focusedAnswer>) => { focusedAnswer = answer; }, starts: () => starts, focusReads: () => focusReads };
}
async function openStart() {
  await panel!.press({ label: "Start CLUB-6" });
  await panel!.select({ label: "Agent" }, "codex");
}

test("success is rendered and survives same-project activation, hydration, visibility and settings refresh", async () => {
  const f = mock();
  panel = await mount(panelModule, { host: f.host });
  await openStart();
  await panel.press({ testId: "confirm-id-CLUB-6" });
  assert.ok(panel.find(success));
  await panel.emit("workspace.changed", context);
  assert.ok(panel.find(success), "activation in the same project must not clear success");
  await panel.setVisible(false);
  await panel.setVisible(true);
  assert.ok(panel.find(success), "visibility alone does not reset plain atoms");
  await panel.post("slicemap.changed", {});
  assert.ok(panel.find(success), "settings refresh alone does not clear success");
  assert.equal(f.starts(), 1);
  assert.deepEqual(panel.errors, []);
  assert.deepEqual(panel.refusals, []);
});

test("focus changes to the chosen project while Start is pending, then the response displays success", async () => {
  let finish: (() => void) | undefined;
  const f = mock("p-site", () => new Promise(resolve => { finish = () => resolve(result); }));
  panel = await mount(panelModule, { host: f.host });
  await panel.select({ label: "Orca project" }, "p-club");
  await openStart();
  const starting = panel.press({ testId: "confirm-id-CLUB-6" });
  await until(() => !!finish);
  f.focus("p-club");
  const event = panel.emit("workspace.changed", context);
  await until(() => f.focusReads() > 0);
  const rendering = panel.rerender();
  await pause();
  assert.equal(panel.find(success), null, "the mock has not answered yet");
  finish!();
  await Promise.all([starting, event, rendering]);
  assert.ok(panel.find(success));
  assert.equal(f.starts(), 1);
});

test("Start from no focused project preserves success when the first target focus arrives later", async () => {
  const f = mock(null);
  panel = await mount(panelModule, { host: f.host });
  await panel.select({ label: "Orca project" }, "p-club");
  await openStart();
  await panel.press({ testId: "confirm-id-CLUB-6" });
  assert.ok(panel.find(success));
  f.focus("p-club");
  await panel.emit("workspace.changed", context);
  assert.ok(panel.find(success));
  assert.equal(f.starts(), 1);
});

test("late focus in the displayed project preserves the exact success message", async () => {
  let finishStart: (() => void) | undefined;
  let finishFocus: (() => void) | undefined;
  const f = mock("p-site", () => new Promise(resolve => { finishStart = () => resolve(result); }));
  panel = await mount(panelModule, { host: f.host });
  await panel.select({ label: "Orca project" }, "p-club");
  await openStart();
  const starting = panel.press({ testId: "confirm-id-CLUB-6" });
  await until(() => !!finishStart);
  f.focus("p-club");
  f.deferFocus(() => new Promise(resolve => { finishFocus = () => resolve(ok({ projectId: "p-club" })); }));
  const event = panel.emit("workspace.changed", context);
  await until(() => !!finishFocus);
  finishStart!();
  await pause();
  const rendering = panel.rerender();
  await pause();
  assert.ok(panel.find(success), "the worker response has produced the message before the delayed focus reply");
  finishFocus!();
  await Promise.all([starting, event, rendering]);
  assert.ok(panel.find(success), "late focus must preserve the displayed project result");
  assert.ok(panel.find({ text: "Project: Personal · Sports Club" }));
  assert.equal(f.starts(), 1);
  assert.deepEqual(panel.errors, []);
});

test("late target focus before the next render preserves success", async () => {
  let finishStart: (() => void) | undefined;
  let finishFocus: (() => void) | undefined;
  const f = mock("p-site", () => new Promise(resolve => { finishStart = () => resolve(result); }));
  const draws: string[] = [];
  panel = await mount({ ...panelModule, default: () => {
    const tree = panelModule.default();
    draws.push(JSON.stringify(tree));
    return tree;
  } }, { host: f.host });
  await panel.select({ label: "Orca project" }, "p-club");
  await openStart();
  const starting = panel.press({ testId: "confirm-id-CLUB-6" });
  await until(() => !!finishStart);
  f.focus("p-club");
  f.deferFocus(() => new Promise(resolve => { finishFocus = () => resolve(ok({ projectId: "p-club" })); }));
  const event = panel.emit("workspace.changed", context);
  await until(() => !!finishFocus);
  finishStart!();
  await pause(); // no explicit test-runtime flush; focus arrives before the scheduled draw
  finishFocus!();
  await Promise.all([starting, event]);
  assert.ok(panel.find(success));
  assert.ok(draws.some(draw => draw.includes("Started CLUB-6")));
  assert.ok(panel.find({ text: "Project: Personal · Sports Club" }));
  assert.equal(f.starts(), 1);
});

test("unmounting and reopening after success loses the transient message without repeating Start", async () => {
  const f = mock();
  panel = await mount(panelModule, { host: f.host });
  await openStart();
  await panel.press({ testId: "confirm-id-CLUB-6" });
  assert.ok(panel.find(success));
  assert.deepEqual(panel.persisted.plugin, {});
  assert.deepEqual(panel.persisted.workspace, {});
  await panel.unmount();
  panel = await mount(panelModule, { host: f.host });
  assert.equal(panel.find(success), null);
  assert.equal(f.starts(), 1, "reopening does not call Start again");
});


test("focus in a third project clears the previous result", async () => {
  const f = mock("p-site");
  panel = await mount(panelModule, { host: f.host });
  await panel.select({ label: "Orca project" }, "p-club");
  await openStart();
  await panel.press({ testId: "confirm-id-CLUB-6" });
  assert.ok(panel.find(success));
  f.focus("p-third");
  await panel.emit("workspace.changed", context);
  assert.equal(panel.valueOf({ label: "Orca project" }), "p-third");
  assert.equal(panel.find(success), null);
  await panel.select({ label: "Orca project" }, "p-club");
  assert.equal(panel.find(success), null);
  assert.equal(f.starts(), 1);
});

for (const transition of ["workspace focus", "project list refresh"] as const) {
  test(`a late Start reply does not show the old branch after ${transition} switches projects`, async () => {
    let reply: (() => void) | undefined;
    const handPicked = transition === "workspace focus";
    const f = mock(handPicked ? "p-site" : "p-club", () => new Promise(resolve => { reply = () => resolve(result); }));
    panel = await mount(panelModule, { host: f.host });
    const pick = { label: "Orca project" };
    if (handPicked) await panel.select(pick, "p-club");
    await openStart();
    const starting = panel.press({ testId: "confirm-id-CLUB-6" });
    await until(() => !!reply);
    f.focus("p-third");
    const change = handPicked ? panel.emit("workspace.changed", context) : panel.post("slicemap.changed", {});
    await until(() => panel!.valueOf(pick) === "p-third");
    reply!();
    await Promise.all([change, starting]);
    assert.equal(panel.valueOf(pick), "p-third");
    assert.equal(Boolean(panel.find(success)), false, "found the old branch in the new project");
    assert.equal(f.starts(), 1);
  });
}

test("after a round trip, an old Start error cannot unblock or change a newer Start for the same story", async () => {
  const replies: Array<(answer: StartReply) => void> = [];
  const f = mock("p-club", () => new Promise(resolve => replies.push(resolve)));
  panel = await mount(panelModule, { host: f.host });
  await openStart();
  const confirm = { testId: "confirm-id-CLUB-6" };
  const pick = { label: "Orca project" };
  const first = panel.press(confirm);
  await until(() => replies.length === 1);
  const away = panel.select(pick, "p-third");
  await until(() => panel!.valueOf(pick) === "p-third");
  const back = panel.select(pick, "p-club");
  await until(() => panel!.valueOf(pick) === "p-club" && !!panel!.find({ label: "Start CLUB-6" }));
  const open = panel.press({ label: "Start CLUB-6" });
  await until(() => !!panel!.find({ text: "Start CLUB-6" }));
  assert.ok(panel.find(confirm), "the previous project visit must not keep this row busy");
  const second = panel.press(confirm);
  await until(() => replies.length === 2);
  const staleError = "This project's setup script needs a decision.";
  replies[0]!({ ok: false, error: { code: "setup_decision", message: staleError } });
  const render = panel.rerender();
  await pause();
  assert.ok(panel.find({ label: "Creating worktree..." }));
  assert.equal(panel.find(confirm), null);
  assert.equal(panel.find({ text: staleError }), null);
  replies[1]!(result);
  await Promise.all([first, second, away, back, open, render]);
  assert.ok(panel.find(success));
  assert.equal(f.starts(), 2);
});

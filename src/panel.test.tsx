// The panel over Orca's test kit, with the worker faked by `requests`.
import { afterEach, assert, mockHost, mount, test, type TestPanel } from "orca/testing";
import * as panelModule from "./panel.tsx";
import { coachAppBoard, connected, disconnected, linkedProjects, lostWorkspaceProjects, signingIn, sportsClubBoard, twoMapsBoard, unlinkedProjects } from "./fixtures.ts";

const disconnectedView = disconnected;

let panel: TestPanel | undefined;
afterEach(() => panel?.unmount());

const ok = <T extends object>(value: T) => ({ ok: true as const, ...value });
const AUTHORIZE = "https://app.slicemap.dev/oauth/authorize?client_id=sample";

test("6.1: Connect starts the browser sign-in and opens the page after the worker answers", async () => {
  let pending = false;
  const host = mockHost({
    requests: {
      "connection.get": () => ok({ connection: pending ? { ...signingIn, signInUrl: AUTHORIZE } : disconnected }),
      "connection.begin": () => { pending = true; return ok({ authorizeUrl: AUTHORIZE }); },
    },
    results: { "shell.openExternal": { opened: true } },
  });
  panel = await mount(panelModule, { host });
  assert.ok(panel.find({ role: "button", text: "Connect Slicemap" }));
  assert.ok(panel.find({ text: "Server: app.slicemap.dev" }));
  await panel.press({ role: "button", text: "Connect Slicemap" });
  assert.deepEqual(host.callsOf("shell.openExternal"), [{ url: AUTHORIZE }]);
  assert.ok(panel.find({ text: "Finish signing in at app.slicemap.dev and allow access." }));
  assert.ok(panel.find({ text: "Keep this tab open until you finish in the browser." }), "review 14: the receiver lives with the tab");
  assert.ok(panel.find({ text: "Open the sign-in page" }), "the link is the fallback when the browser did not open");
  assert.deepEqual(panel.refusals, []);
});

test("6.3: an unlinked project offers the Slicemap projects of every workspace and links one", async () => {
  let linkedWith: unknown = null;
  let view = unlinkedProjects;
  const host = mockHost({
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": () => ok({ view }),
      "projects.link": (input) => {
        linkedWith = input;
        view = linkedProjects;
        return ok({ link: linkedProjects.links["p-club"]! });
      },
      "board.get": ok({ board: sportsClubBoard }),
    },
  });
  panel = await mount(panelModule, { host });
  assert.ok(panel.find({ text: "Sam · 2 workspaces" }));
  assert.ok(panel.find({ text: "This project is not linked to a Slicemap map yet." }));
  await panel.select({ label: "Orca project" }, "p-club");
  await panel.select({ label: "Slicemap project" }, "personal|sports-club");
  await panel.press({ role: "button", text: "Link" });
  assert.deepEqual(linkedWith, { projectId: "p-club", link: { workspace: "personal", slug: "sports-club" } });
  assert.ok(panel.find({ text: "Project: Personal · Sports Club" }));
});

test("6.4 and 6.5: the release by stage, then Start confirms the branch and agent in the row", async () => {
  let startedWith: unknown = null;
  const host = mockHost({
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({ view: linkedProjects }),
      "board.get": ok({ board: sportsClubBoard }),
      "story.start": (input) => {
        startedWith = input;
        return ok({ workspaceId: "identity:wt2:local:new", name: "club-6-reminder-the-day-before-class", branch: "sam/club-6-reminder-the-day-before-class" });
      },
    },
  });
  panel = await mount(panelModule, { host });
  assert.ok(panel.find({ text: "CLUB-5  Class list with attendance" }));
  assert.ok(panel.find({ text: "In Development · AC 2/3 · ~45 min" }));
  assert.equal(panel.valueOf({ label: "Release" }), "First launch");
  assert.ok(panel.find({ text: "Start opens a new worktree with Claude Code on the sm-walk skill." }));

  await panel.press({ label: "Start CLUB-6" });
  assert.ok(panel.find({ text: "Start CLUB-6" }));
  assert.ok(panel.find({ text: "club-6-reminder-the-day-before-class" }));
  assert.equal(panel.valueOf({ label: "Agent" }), "claude");
  await panel.select({ label: "Agent" }, "codex");
  await panel.press({ testId: "confirm-id-CLUB-6" });
  assert.deepEqual(startedWith, { projectId: "p-club", storyId: "id-CLUB-6", agent: "codex", skipSetup: false });
  assert.ok(panel.find({ text: "Started CLUB-6 in club-6-reminder-the-day-before-class, branch sam/club-6-reminder-the-day-before-class." }), JSON.stringify(panel.summary()));
});

test("6.6: errors show the approved text with their action", async () => {
  let boardAnswers = 0;
  const host = mockHost({
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({ view: linkedProjects }),
      "board.get": () => {
        boardAnswers += 1;
        return boardAnswers === 1
          ? { ok: false as const, error: { code: "unreachable" as const, message: "Slicemap did not answer. Check the connection." } }
          : ok({ board: sportsClubBoard });
      },
    },
  });
  panel = await mount(panelModule, { host });
  assert.ok(panel.find({ text: "Slicemap did not answer. Check the connection." }));
  await panel.press({ role: "button", text: "Retry" });
  assert.ok(panel.find({ text: "CLUB-5  Class list with attendance" }), "Retry reloads the board");
});

test("6.6: a setup script that needs a decision can be skipped from the Start row", async () => {
  const calls: unknown[] = [];
  const host = mockHost({
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({ view: linkedProjects }),
      "board.get": ok({ board: sportsClubBoard }),
      "story.start": (input) => {
        calls.push(input);
        return calls.length === 1
          ? { ok: false as const, error: { code: "setup_decision" as const, message: "This project's setup script needs a decision before Orca can create the worktree." } }
          : ok({ workspaceId: "w", name: "club-5-class-list-with-attendance", branch: "club-5-class-list-with-attendance" });
      },
    },
  });
  panel = await mount(panelModule, { host });
  await panel.press({ role: "button", text: "Start" });
  await panel.press({ testId: "confirm-id-CLUB-5" });
  assert.ok(panel.find({ text: "This project's setup script needs a decision before Orca can create the worktree." }));
  await panel.press({ role: "button", text: "Start without setup script" });
  assert.equal((calls[1] as { skipSetup: boolean }).skipSetup, true);
  assert.ok(panel.find({ text: "Started CLUB-5 in club-5-class-list-with-attendance." }), "no branch suffix when it is the worktree name");
});

test("revoked access shows Connect again on the sign-in screen", async () => {
  const host = mockHost({
    requests: { "connection.get": ok({ connection: { ...disconnected, notice: "Slicemap access was revoked. Connect again." } }) },
  });
  panel = await mount(panelModule, { host });
  assert.ok(panel.find({ text: "Slicemap access was revoked." }));
  assert.ok(panel.find({ role: "button", text: "Connect again" }));
});

test("while a sign-in waits, the panel keeps asking the worker, which keeps its receiver alive", async () => {
  let asked = 0;
  const host = mockHost({
    requests: { "connection.get": () => { asked += 1; return ok({ connection: signingIn }); } },
  });
  panel = await mount(panelModule, { host });
  const before = asked;
  await new Promise((resolve) => setTimeout(resolve, 3400));
  await panel.settled();
  assert.ok(asked > before, `connection.get was asked ${asked - before} more times in 3.4 s`);
});

test("Connect shows the waiting state before the browser opens", async () => {
  let opened = false;
  const host = mockHost({
    requests: {
      "connection.get": () => ok({ connection: opened ? { ...signingIn, signInUrl: AUTHORIZE } : disconnected }),
      "connection.begin": ok({ authorizeUrl: AUTHORIZE }),
    },
    results: { "shell.openExternal": () => { opened = true; return { opened: true }; } },
  });
  panel = await mount(panelModule, { host });
  await panel.press({ role: "button", text: "Connect Slicemap" });
  assert.equal(opened, true);
  assert.ok(panel.find({ text: "Finish signing in at app.slicemap.dev and allow access." }));
});

test("review 1: a lost workspace is shown with Change workspaces, and the project can be chosen again", async () => {
  let boards = 0;
  const host = mockHost({
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({ view: lostWorkspaceProjects }),
      "board.get": () => { boards += 1; return ok({ board: sportsClubBoard }); },
      "connection.begin": ok({ authorizeUrl: AUTHORIZE }),
    },
    results: { "shell.openExternal": { opened: true } },
  });
  panel = await mount(panelModule, { host });
  assert.ok(panel.find({ text: 'Workspace "Personal" is no longer available.' }));
  assert.ok(panel.find({ label: "Slicemap project" }), "the chooser is offered");
  assert.equal(boards, 0);
  await panel.press({ role: "button", text: "Change workspaces" });
  assert.deepEqual(host.callsOf("shell.openExternal"), [{ url: AUTHORIZE }]);
});

test("review 3: the outcome of Change workspaces is shown while connected", async () => {
  const host = mockHost({
    requests: {
      "connection.get": ok({ connection: { ...connected, notice: "Sign-in was cancelled or refused. Your previous connection was kept." } }),
      "projects.get": ok({ view: linkedProjects }),
      "board.get": ok({ board: sportsClubBoard }),
    },
  });
  panel = await mount(panelModule, { host });
  assert.ok(panel.find({ text: "Sign-in was cancelled. Your previous connection was kept." }));
});

test("review 4: earlier access without a connection offers Disconnect", async () => {
  let disconnected = false;
  const host = mockHost({
    requests: {
      "connection.get": () => ok({ connection: { ...disconnectedView, canDisconnect: !disconnected } }),
      "connection.disconnect": () => { disconnected = true; return ok({}); },
    },
  });
  panel = await mount(panelModule, { host });
  assert.ok(panel.find({ text: "Access from an earlier sign-in is still active in Slicemap." }));
  await panel.press({ role: "button", text: "Disconnect" });
  assert.equal(disconnected, true);
  assert.equal(panel.find({ text: "Access from an earlier sign-in is still active in Slicemap." }), null);
});

test("review 5: an unreadable saved sign-in offers Reset sign-in and blocks Connect", async () => {
  let reset = false;
  const problem = { code: "credentials_invalid" as const, message: "The saved Slicemap sign-in can't be read." };
  const host = mockHost({
    requests: {
      "connection.get": () => ok({ connection: { ...disconnectedView, problem: reset ? null : problem } }),
      "connection.reset": () => { reset = true; return ok({}); },
    },
  });
  panel = await mount(panelModule, { host });
  assert.ok(panel.find({ text: "The saved Slicemap sign-in can't be read." }));
  await panel.press({ role: "button", text: "Reset sign-in" });
  assert.equal(reset, true);
  assert.equal(panel.find({ text: "The saved Slicemap sign-in can't be read." }), null);
});

test("review 7: the Orca project follows the workspace in focus; a hand-picked one holds until focus moves", async () => {
  let focused = "p-site";
  const view = {
    ...unlinkedProjects,
    projects: [...unlinkedProjects.projects, { id: "p-coach", name: "coach-app", hostId: "local", local: true }],
    links: { ...unlinkedProjects.links, "p-coach": { ...unlinkedProjects.links["p-site"]!, projectId: "p-coach" } },
  };
  const host = mockHost({
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": () => ok({ view: { ...view, focusedProjectId: focused } }),
      "projects.focused": () => ok({ projectId: focused }),
    },
  });
  panel = await mount(panelModule, { host });
  assert.equal(panel.valueOf({ label: "Orca project" }), "p-site");
  await panel.select({ label: "Orca project" }, "p-club");
  await panel.emit("workspace.changed", { context: { branch: "main", displayName: "club-website", terminals: [] } });
  assert.equal(panel.valueOf({ label: "Orca project" }), "p-club", "focus did not move to another project");
  focused = "p-coach";
  await panel.emit("workspace.changed", { context: { branch: "main", displayName: "coach-app", terminals: [] } });
  assert.equal(panel.valueOf({ label: "Orca project" }), "p-coach");
});

test("review 10: once the worktree may exist, the Start row offers no second Start", async () => {
  const host = mockHost({
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({ view: linkedProjects }),
      "board.get": ok({ board: sportsClubBoard }),
      "story.start": () => ({ ok: false as const, error: { code: "agent_failed" as const, message: "Orca created the worktree, but the agent did not start: claude is not installed." } }),
    },
  });
  panel = await mount(panelModule, { host });
  await panel.press({ label: "Start CLUB-6" });
  await panel.press({ testId: "confirm-id-CLUB-6" });
  assert.ok(panel.find({ text: "Orca created the worktree, but the agent did not start: claude is not installed." }));
  assert.equal(panel.find({ testId: "confirm-id-CLUB-6" }), null);
});

test("review 18: the next story card shows only for the active release", async () => {
  const host = mockHost({
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({ view: linkedProjects }),
      "board.get": ok({ board: { ...sportsClubBoard, release: "Next up" } }),
    },
  });
  panel = await mount(panelModule, { host });
  assert.equal(panel.find({ text: "In Development · AC 2/3 · ~45 min" }), null);
  assert.equal(panel.find({ text: "No open story in the active release." }), null);
});

// The race after Change: a board must never show under a project it was not loaded for, and a
// moment when Orca cannot tell the focus is not a move of the focus.
const twoLinked = {
  ...linkedProjects,
  links: {
    ...linkedProjects.links,
    "p-site": { projectId: "p-site", slug: "club-website", workspace: "personal", workspaceName: "Personal", projectName: "Club website", source: "file" as const, problem: null },
  },
};
const websiteBoard = { ...sportsClubBoard, projectId: "p-site", projectSlug: "club-website", projectName: "Club website", groups: [], next: null };

async function until(check: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("race: while the chosen project's board loads, the previous project's board is not shown under it", async () => {
  let answer: (() => void) | undefined;
  const host = mockHost({
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({ view: twoLinked }),
      "board.get": ({ projectId }) =>
        projectId === "p-club"
          ? ok({ board: sportsClubBoard })
          : new Promise((resolve) => { answer = () => resolve(ok({ board: websiteBoard })); }),
    },
  });
  panel = await mount(panelModule, { host });
  assert.ok(panel.find({ text: "Project: Personal · Sports Club" }));
  const choosing = panel.select({ label: "Orca project" }, "p-site");
  await until(() => answer !== undefined);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(panel.find({ text: "Project: Personal · Sports Club" }), null, JSON.stringify(panel.summary()));
  assert.equal(panel.find({ text: "CLUB-5  Class list with attendance" }), null, "no Sports Club story under club-website");
  assert.ok(panel.find({ text: "Project: Personal · Club website" }));
  answer!();
  await choosing;
  assert.ok(panel.find({ text: "Project: Personal · Club website" }));
  assert.equal(panel.find({ text: "CLUB-5  Class list with attendance" }), null);
});

test("race: a refresh that cannot read the focus does not undo the hand-picked project or close Change", async () => {
  let focusKnown = true;
  const host = mockHost({
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": () => ok({ view: { ...twoLinked, focusedProjectId: focusKnown ? "p-club" : null } }),
      "projects.focused": ok({ projectId: "p-club" }),
      "board.get": ({ projectId }) => ok({ board: projectId === "p-club" ? sportsClubBoard : websiteBoard }),
    },
  });
  panel = await mount(panelModule, { host });
  await panel.select({ label: "Orca project" }, "p-site");
  await panel.press({ role: "button", text: "Change" });
  assert.ok(panel.find({ label: "Slicemap project" }));
  focusKnown = false;
  await panel.post("slicemap.changed", {});
  await panel.emit("workspace.changed", { context: { branch: "main", displayName: "sports-club", terminals: [] } });
  assert.equal(panel.valueOf({ label: "Orca project" }), "p-site", "the hand-picked project holds");
  assert.ok(panel.find({ label: "Slicemap project" }), "Change stays open");
  assert.equal(panel.find({ text: "CLUB-5  Class list with attendance" }), null);
});

test("variant A: one map offers no Map choice; two maps do, and the pick is kept in the link and reloads the board", async () => {
  let mapPicked: unknown = null;
  let shown: "single" | "main" | "coach" = "single";
  let answer: (() => void) | undefined;
  const host = mockHost({
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({ view: linkedProjects }),
      "projects.map": (input) => { mapPicked = input; shown = "coach"; return ok({}); },
      "board.get": () => {
        if (shown === "single") return ok({ board: sportsClubBoard });
        if (shown === "main") return ok({ board: twoMapsBoard });
        return new Promise((resolve) => { answer = () => resolve(ok({ board: coachAppBoard })); });
      },
    },
  });
  panel = await mount(panelModule, { host });
  assert.ok(panel.find({ text: "Project: Personal · Sports Club" }));
  assert.ok(panel.find({ role: "button", text: "Change" }));
  assert.equal(panel.find({ label: "Map" }), null, "one map: nothing to choose");

  shown = "main";
  await panel.press({ label: "Refresh" });
  assert.equal(panel.valueOf({ label: "Map" }), "map-1");
  assert.equal(panel.valueOf({ label: "Release" }), "First launch");

  const picking = panel.select({ label: "Map" }, "map-2");
  await until(() => answer !== undefined);
  assert.deepEqual(mapPicked, { projectId: "p-club", mapId: "map-2" });
  assert.equal(panel.valueOf({ label: "Map" }), "map-2", "the pick shows at once");
  assert.equal(panel.find({ text: "CLUB-5  Class list with attendance" }), null, "the previous map's stories are not shown under the new map");
  assert.equal(panel.find({ label: "Start CLUB-6" }), null, "nor started from");
  answer!();
  await picking;
  assert.equal(panel.valueOf({ label: "Release" }), "Coach beta");
  assert.ok(panel.find({ text: "COACH-1  Coach sees today's groups" }), JSON.stringify(panel.summary()));
  assert.equal(panel.find({ text: "CLUB-5  Class list with attendance" }), null);
  assert.deepEqual(panel.refusals, []);
});


test("deleted chosen map recovers to the remaining map", async () => {
  let picked = false;
  const host = mockHost({ requests: {
    "connection.get": ok({ connection: connected }),
    "projects.get": ok({ view: linkedProjects }),
    "projects.map": () => { picked = true; return ok({}); },
    "board.get": () => ok({ board: picked ? sportsClubBoard : twoMapsBoard }),
  }});
  panel = await mount(panelModule, { host });
  await panel.select({ label: "Map" }, "map-2");
  assert.ok(panel.find({ label: "Release" }));
  assert.ok(panel.find({ label: "Refresh" }));
  assert.ok(panel.find({ text: "CLUB-5  Class list with attendance" }));
});

test("a delayed read from before a map choice cannot clear that choice", async () => {
  let reads = 0;
  let oldAnswer: (() => void) | undefined;
  let saveAnswer: (() => void) | undefined;
  const host = mockHost({ requests: {
    "connection.get": ok({ connection: connected }),
    "projects.get": ok({ view: linkedProjects }),
    "projects.map": () => new Promise(resolve => { saveAnswer = () => resolve(ok({})); }),
    "board.get": () => {
      reads++;
      if (reads === 1) return ok({ board: twoMapsBoard });
      if (reads === 2) return new Promise(resolve => { oldAnswer = () => resolve(ok({ board: sportsClubBoard })); });
      return ok({ board: coachAppBoard });
    },
  }});
  panel = await mount(panelModule, { host });
  const refreshing = panel.press({ label: "Refresh" });
  await until(() => !!oldAnswer);
  const picking = panel.select({ label: "Map" }, "map-2");
  await until(() => !!saveAnswer);
  oldAnswer!();
  const rendering = panel.rerender();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(panel.find({ label: "Map" }));
  assert.equal(panel.find({ label: "Map" })?.props.value, "map-2");
  assert.equal(panel.find({ text: "CLUB-5  Class list with attendance" }), null);
  saveAnswer!();
  await Promise.all([picking, refreshing, rendering]);
  assert.ok(panel.find({ text: "COACH-1  Coach sees today's groups" }));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBoard, chooseMap, createSlicemap, stageGroups } from "../lib/slicemap.ts";
import { worktreeNameFor } from "../lib/naming.ts";
import { storyNumberFromBranch } from "../lib/refs.ts";
import { fileLink, isLocal, orcaProjects } from "../worker/projects.ts";
import { flow, focus, snapshot } from "./fixtures/sports-club.ts";

const ws = { slug: "personal", name: "Personal", multiple: false, projects: [{ slug: "sports-club", name: "Sports Club" }] };

const map = "fcd8dfcf-24fa-49d8-a3ae-b311db0ea56a";
const sportsClub = (release: string | null) =>
  buildBoard({ appUrl: "https://app.slicemap.dev", ws, projectSlug: "sports-club", projectId: "p1", release, snapshot, mapId: map, flow, focus });

test("the board shows the active release by stage, with the next story and its estimate", () => {
  const board = sportsClub(null);
  assert.equal(board.release, "First launch");
  assert.deepEqual(board.releases.map((r) => [r.name, r.active]), [["First launch", true], ["Next up", false], ["__backlog__", false]]);
  assert.deepEqual(board.groups.map((g) => [g.name, g.stories.map((s) => s.number)]), [
    ["Ready to Dev", ["CLUB-6"]],
    ["In Development", ["CLUB-5"]],
    ["Production", ["CLUB-1"]],
  ]);
  assert.equal(board.groups.find((g) => g.name === "Production")?.done, true);
  assert.equal(board.groups[0]!.stories[0]!.estimateMinutes, 30, "the snapshot fills in the estimate by story id");
  assert.equal(board.groups[0]!.stories[0]!.epic, "Get reminders");
  assert.equal(board.next?.story.number, "CLUB-5");
  assert.equal(board.next?.story.estimateMinutes, 45);
  assert.deepEqual([board.next?.criteriaDone, board.next?.criteriaTotal], [2, 3]);
  assert.equal(board.next?.url, `https://app.slicemap.dev/w/personal/p/sports-club/m/${map}?story=c5`);
  assert.equal(board.projectName, "Sports Club");
  assert.deepEqual(board.maps, [{ id: map, title: "Sports Club" }]);
  assert.equal(board.mapId, map);
});

test("another release and the backlog are chosen by name; unknown names fall back to the active one", () => {
  assert.deepEqual(sportsClub("Next up").groups.map((g) => g.stories.map((s) => s.number)).flat(), ["CLUB-7"]);
  assert.deepEqual(sportsClub("__backlog__").groups.map((g) => [g.name, g.stories.map((s) => s.number)]), [["No status", ["CLUB-12"]]]);
  assert.equal(sportsClub("Gone").release, "First launch");
});

// Two maps in one project, as on slicemap-cloud: the snapshot merges them and names no map.
const twoMaps = {
  maps: [{ id: "map-a", title: "Slicemap Cloud" }, { id: "map-b", title: "Acceptance" }],
  releases: [{ name: "Week 48" }, { name: "Week 50" }, { name: "B release" }],
  statuses: [{ name: "Idea", done: false }, { name: "In Development", done: false }, { name: "Production", done: true }],
  epics: [
    { title: "Epic A", stories: [
      { id: "a1", number: "SM-1", title: "On map A", release: "Week 48", status: "In Development", done: false, estimate: { minutes: 60 } },
      { id: "a2", number: "SM-2", title: "Map A backlog", release: null, status: "Idea", done: false, estimate: null },
    ] },
    { title: "Epic B", stories: [
      { id: "b1", number: "SM-3", title: "On map B", release: "B release", status: "Idea", done: false, estimate: null },
      { id: "b2", number: "SM-4", title: "Map B backlog", release: null, status: "Idea", done: false, estimate: null },
    ] },
  ],
};
const flowA = {
  scope: { kind: "map", storyMapId: "map-a", mapTitle: "Slicemap Cloud" },
  activeRelease: { id: "r48", name: "Week 48" },
  focusStory: { id: "a1", number: "SM-1", title: "On map A", releaseId: "r48", stage: "In Development", phase: "inProgress" },
  reconciliation: { scope: "map", stories: [
    { id: "a1", number: "SM-1", title: "On map A", releaseId: "r48", stage: "In Development", phase: "inProgress" },
    { id: "a2", number: "SM-2", title: "Map A backlog", releaseId: null, stage: "Idea", phase: "raw" },
  ] },
};
const flowB = {
  scope: { kind: "map", storyMapId: "map-b", mapTitle: "Acceptance" },
  activeRelease: null,
  focusStory: null,
  reconciliation: { scope: "map", stories: [
    { id: "b1", number: "SM-3", title: "On map B", releaseId: "rb", stage: "Idea", phase: "raw" },
    { id: "b2", number: "SM-4", title: "Map B backlog", releaseId: null, stage: "Idea", phase: "raw" },
  ] },
};
const project = { slug: "personal", name: "Personal", multiple: false, projects: [{ slug: "slicemap-cloud", name: "Slicemap" }] };
const mapBoard = (mapId: string, flowAnswer: Record<string, unknown>, release: string | null = null) =>
  buildBoard({ appUrl: "https://app.slicemap.dev", ws: project, projectSlug: "slicemap-cloud", projectId: "p1", release, snapshot: twoMaps, mapId, flow: flowAnswer, focus: null });

test("with two maps the board holds only the chosen map's stories and releases, never the other map's", () => {
  const a = mapBoard("map-a", flowA);
  assert.deepEqual(a.maps.map((m) => m.title), ["Slicemap Cloud", "Acceptance"]);
  assert.deepEqual(a.releases.map((r) => [r.name, r.active]), [["Week 48", true], ["__backlog__", false]], "an empty release (Week 50) is not visible; map B's release is not offered");
  assert.deepEqual(a.groups.flatMap((g) => g.stories.map((s) => s.number)), ["SM-1"]);
  assert.equal(a.groups[0]!.stories[0]!.estimateMinutes, 60);
  assert.deepEqual(mapBoard("map-a", flowA, "__backlog__").groups.flatMap((g) => g.stories.map((s) => s.number)), ["SM-2"], "map B's backlog stays out");
  assert.equal(a.next?.story.number, "SM-1");
  assert.deepEqual([a.next?.criteriaDone, a.next?.criteriaTotal], [0, 0], "no criteria count without the story's own answer");
  assert.equal(a.next?.url, "https://app.slicemap.dev/w/personal/p/slicemap-cloud/m/map-a?story=a1");

  const b = mapBoard("map-b", flowB);
  assert.deepEqual(b.releases.map((r) => r.name), ["B release", "__backlog__"]);
  assert.equal(b.release, "B release", "no active release: the first one");
  assert.deepEqual(b.groups.flatMap((g) => g.stories.map((s) => s.number)), ["SM-3"]);
  assert.equal(b.next, null);
  assert.deepEqual(mapBoard("map-b", flowB, "Week 48").release, "B release", "map A's release is not a choice on map B");
});

test("the active release of the chosen map shows even while it is still empty", () => {
  const board = mapBoard("map-a", { ...flowA, activeRelease: { id: "r50", name: "Week 50" }, focusStory: null });
  assert.deepEqual(board.releases.map((r) => [r.name, r.active]), [["Week 48", false], ["Week 50", true], ["__backlog__", false]]);
  assert.equal(board.release, "Week 50");
  assert.deepEqual(board.groups, []);
});

test("the default map: the picked one, else .slicemap.json's mapTitle, else the only one, else the first with an active release, else the first", async () => {
  const maps = [{ id: "m1", title: "Main" }, { id: "m2", title: "Second" }, { id: "m3", title: "Second" }];
  const asked: string[] = [];
  const activeOf = (active: string[]) => async (id: string) => { asked.push(id); return active.includes(id); };
  assert.equal(await chooseMap(maps, "m2", "Main", activeOf([])), "m2");
  assert.equal(await chooseMap(maps, "gone", "Main", activeOf([])), "m1", "a picked map that left the project is ignored");
  assert.equal(await chooseMap(maps, null, "Main", activeOf(["m2"])), "m1");
  assert.deepEqual(asked, [], "a decided choice reads no map");
  assert.equal(await chooseMap(maps, null, "Second", activeOf(["m3"])), "m3", "a title two maps share decides nothing");
  assert.equal(await chooseMap(maps, null, null, activeOf(["m2", "m3"])), "m2");
  assert.equal(await chooseMap(maps, null, null, activeOf([])), "m1");
  assert.equal(await chooseMap([{ id: "only", title: "x" }], null, "Other", activeOf([])), "only");
  assert.equal(await chooseMap([], null, null, activeOf([])), null);
});

test("the board reads flow_state for the chosen map with every story on it, and keeps a picked map", async () => {
  const calls: Array<{ tool: string; params: Record<string, unknown> }> = [];
  const answers: Record<string, unknown> = { "map-a": flowA, "map-b": flowB };
  const data = createSlicemap({
    appUrl: () => "https://app.slicemap.dev",
    rpc: async (tool, params = {}) => {
      calls.push({ tool, params });
      if (tool === "slicemap_workspace_overview") return { workspaces: [{ slug: "personal", name: "Personal", projects: [{ slug: "slicemap-cloud", name: "Slicemap" }] }, { slug: "team", name: "Team", projects: [] }] };
      if (tool === "slicemap_board_snapshot") return twoMaps;
      if (tool === "slicemap_flow_state") return answers[params.storyMapId as string];
      if (tool === "slicemap_get_story") return { story: { id: "a1", criteria: [{ id: "x", done: true }, { id: "y", done: false }] } };
      throw new Error(`unexpected ${tool}`);
    },
  });
  const input = { projectId: "p1", workspace: "personal", projectSlug: "slicemap-cloud", release: null };
  const byDefault = await data.board(input);
  assert.equal(byDefault.mapId, "map-a", "the first map with an active release");
  assert.deepEqual([byDefault.next?.criteriaDone, byDefault.next?.criteriaTotal], [1, 2]);
  const flows = calls.filter((c) => c.tool === "slicemap_flow_state");
  assert.deepEqual(flows[0]!.params, { projectSlug: "slicemap-cloud", storyMapId: "map-a", reconciliation: "map", workspace: "personal" });
  assert.equal(calls.some((c) => c.tool === "slicemap_next_story"), false, "next_story ignores the map");

  const picked = await data.board({ ...input, mapId: "map-b" });
  assert.equal(picked.mapId, "map-b");
  assert.deepEqual(picked.groups.flatMap((g) => g.stories.map((s) => s.id)), ["b1"]);
  const titled = await data.board({ ...input, mapTitle: "Acceptance" });
  assert.equal(titled.mapId, "map-b", ".slicemap.json's mapTitle");

  answers["map-a"] = { ...flowA, scope: { kind: "map", storyMapId: "map-b" } };
  await assert.rejects(data.board({ ...input, refresh: true }), { code: "bad_response" }, "an answer for another map is refused");
});
test("stages keep board order and unknown stages go after the known ones", () => {
  const rows = [
    { id: "1", number: "A-1", title: "", status: "Custom", done: false, release: null, epic: null, estimateMinutes: null },
    { id: "2", number: "A-2", title: "", status: "Idea", done: false, release: null, epic: null, estimateMinutes: null },
  ];
  assert.deepEqual(stageGroups(rows, [{ name: "Idea", done: false }]).map((g) => g.name), ["Idea", "Custom"]);
});

test("worktree names keep the story number as its own branch segment", () => {
  assert.equal(worktreeNameFor("CLUB-5", "Class list with attendance"), "club-5-class-list-with-attendance");
  assert.equal(worktreeNameFor("SM-98", "Fix: time zone in exports!"), "sm-98-fix-time-zone-in-exports");
  assert.equal(worktreeNameFor("SM-99", "Исправить часовой пояс"), "sm-99");
  assert.equal(worktreeNameFor("CLUB-6", "Reminder the day before class and a very long tail of words"), "club-6-reminder-the-day-before-class");
  for (const [number, title] of [["CLUB-5", "Class list"], ["SM-99", "Исправить"], ["SM-7", "7 days"]] as const) {
    const name = worktreeNameFor(number, title);
    assert.equal(storyNumberFromBranch(name), number, name);
    assert.equal(storyNumberFromBranch(`dima/${name}`), number, "an Orca branch prefix keeps the number");
  }
});

test("only local Git projects that Orca shows are listed; WSL and SSH paths are not read", () => {
  const rows = orcaProjects({ projects: [
    { id: "a", name: "app", kind: "git", hostId: "local", path: "/Users/me/app" },
    { id: "b", name: "notes", kind: "folder", hostId: "local", path: "/Users/me/notes" },
    { id: "c", name: "hidden", kind: "git", hostId: "local", path: "/x", hidden: true },
    { id: "d", name: "remote", kind: "git", hostId: "ssh:box", path: "/srv/app" },
  ] });
  assert.deepEqual(rows.map((r) => [r.id, r.local]), [["a", true], ["d", false]]);
  assert.equal(isLocal("local", "\\\\wsl.localhost\\Ubuntu\\home\\me"), false);
});

test(".slicemap.json links a project, and its problems are explained", async () => {
  const project = { id: "a", name: "app", hostId: "local", path: "/repo", local: true };
  const read = (content: string | null) => async () => { if (content === null) throw new Error("ENOENT"); return content; };
  assert.deepEqual(await fileLink(project, "https://app.slicemap.dev", read(null)), { slug: null, problem: null });
  assert.equal((await fileLink(project, "https://app.slicemap.dev", read('{"projectSlug":"sports-club"}'))).slug, "sports-club");
  assert.equal((await fileLink(project, "https://app.slicemap.dev", read('{"projectSlug":"sports-club","url":"https://app.slicemap.dev/"}'))).slug, "sports-club");
  assert.equal((await fileLink(project, "https://app.slicemap.dev", read('{"projectSlug":"slicemap-cloud","mapTitle":"Slicemap Cloud"}'))).mapTitle, "Slicemap Cloud");
  assert.equal("mapTitle" in (await fileLink(project, "https://app.slicemap.dev", read('{"projectSlug":"x","mapTitle":"  "}'))), false, "an empty mapTitle names no map");
  const other = await fileLink(project, "https://app.slicemap.dev", read('{"projectSlug":"x","url":"https://other.host"}'));
  assert.equal(other.problem?.code, "file_other_server");
  assert.equal(other.problem?.url, "https://other.host");
  assert.equal((await fileLink(project, "https://app.slicemap.dev", read("{"))).problem?.code, "file_invalid");
  assert.equal((await fileLink(project, "https://app.slicemap.dev", read("{}"))).problem?.code, "file_invalid");
  assert.deepEqual(await fileLink({ ...project, local: false }, "https://app.slicemap.dev", read('{"projectSlug":"x"}')), { slug: null, problem: null });
});

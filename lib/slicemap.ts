// Slicemap data for the panel, independent of the host. Adapted from bb-plugin-slicemap v0.3.3
// (commit 8c14000) server.ts: the workspace list, the board of a release and story rows, with
// the bb SDK calls taken out; in Orca the board shows one map of the project, picked or chosen
// by default (chooseMap). Talks to Slicemap only through `rpc` (the agent door).

import { parseWorkspaceOverview, SlicemapError } from "./oauth.ts";
import { storyUrl } from "./refs.ts";
import { BACKLOG, type BoardView, type StageGroup, type StoryRow } from "../src/protocol.ts";

type Json = Record<string, unknown>;

export function asRecord(value: unknown): Json | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null;
}
function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}
function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function cache<T>(ttlMs: number, now: () => number = Date.now) {
  const entries = new Map<string, { at: number; value: Promise<T> }>();
  return {
    get(key: string, load: () => Promise<T>): Promise<T> {
      const hit = entries.get(key);
      if (hit && now() - hit.at < ttlMs) return hit.value;
      const value = load();
      entries.set(key, { at: now(), value });
      // A failed load is not kept: the next call tries again.
      value.catch(() => {
        if (entries.get(key)?.value === value) entries.delete(key);
      });
      return value;
    },
    drop(key?: string) {
      if (key === undefined) entries.clear();
      else entries.delete(key);
    },
  };
}

/** One Slicemap workspace opened by the browser grant. */
export interface Workspace {
  slug: string;
  name: string;
  multiple: boolean;
  projects: Array<{ slug: string; name: string }>;
}

export function storyRow(value: unknown, epicTitle: string | null = null): StoryRow | null {
  const record = asRecord(value);
  const id = str(record?.id);
  const number = str(record?.number);
  if (record === null || id === null || number === null) return null;
  const estimate = record.estimate;
  return {
    id,
    number,
    title: str(record.title) ?? "",
    status: typeof record.status === "string" ? record.status : str(asRecord(record.status)?.name),
    done: record.done === true,
    release: str(record.release),
    epic: epicTitle ?? str(asRecord(record.epic)?.title),
    estimateMinutes: typeof estimate === "number" ? estimate : num(asRecord(estimate)?.minutes),
  };
}

/** Stories of the chosen release grouped by stage in board order, "No status" last. */
export function stageGroups(
  stories: StoryRow[],
  statuses: Array<{ name: string; done: boolean }>,
): StageGroup[] {
  const order = statuses.map((s) => s.name);
  for (const story of stories) if (story.status && !order.includes(story.status)) order.push(story.status);
  const done = new Map(statuses.map((s) => [s.name, s.done]));
  const groups: StageGroup[] = order
    .map((name) => ({ name, done: done.get(name) === true, stories: stories.filter((s) => s.status === name) }))
    .filter((group) => group.stories.length > 0);
  const none = stories.filter((s) => s.status === null);
  if (none.length > 0) groups.push({ name: "No status", done: false, stories: none });
  return groups;
}

export type MapRef = { id: string; title: string };

/** The project's maps from the board snapshot, in its order. */
export function mapsOf(snapshot: Json): MapRef[] {
  return list(snapshot.maps).flatMap((m) => {
    const record = asRecord(m);
    const id = str(record?.id);
    return id ? [{ id, title: str(record?.title) ?? "" }] : [];
  });
}

/**
 * The map the board shows: the one picked for this project, else the map `.slicemap.json`
 * names (exactly one with that title), else the only map, else the first map with an active
 * release, else the first map. `activeOf` reads a map's active release only when it decides.
 */
export async function chooseMap(
  maps: MapRef[],
  picked: string | null,
  fileTitle: string | null,
  activeOf: (mapId: string) => Promise<boolean>,
): Promise<string | null> {
  if (maps.length === 0) return null;
  if (picked && maps.some((m) => m.id === picked)) return picked;
  const titled = fileTitle ? maps.filter((m) => m.title === fileTitle) : [];
  if (titled.length === 1) return titled[0]!.id;
  if (maps.length === 1) return maps[0]!.id;
  for (const map of maps) if (await activeOf(map.id)) return map.id;
  return maps[0]!.id;
}

/**
 * Builds the board of one map. The board snapshot merges every map of the project (its epics
 * and releases name no map) and next_story always serves the first map with an active release,
 * so the stories, their stages and the next story come from slicemap_flow_state for the chosen
 * map (reconciliation "map": every story on it). The snapshot only fills in what the flow does
 * not carry, by story id: the estimate, the epic and the release's name. A release of the chosen
 * map shows up once a story of that map is in it, or when it is the active one; with one map
 * every release of the snapshot is that map's.
 */
export function buildBoard(input: {
  appUrl: string;
  ws: Workspace;
  projectSlug: string;
  projectId: string;
  release: string | null;
  snapshot: Json;
  mapId: string | null;
  /** slicemap_flow_state for mapId with reconciliation "map"; null when the project has no map. */
  flow: Json | null;
  /** slicemap_get_story's story for the flow's focus story: its criteria and estimate. */
  focus: Json | null;
}): BoardView {
  const { appUrl, ws, projectSlug, snapshot, flow, mapId } = input;
  const maps = mapsOf(snapshot);
  const rows = new Map<string, StoryRow>();
  for (const epic of list(snapshot.epics)) {
    const epicRecord = asRecord(epic);
    const epicTitle = str(epicRecord?.title);
    for (const s of list(epicRecord?.stories)) {
      const row = storyRow(s, epicTitle);
      if (row) rows.set(row.id, row);
    }
  }
  const active = asRecord(flow?.activeRelease);
  const activeId = str(active?.id);
  const activeRelease = activeId ? str(active?.name) : null;
  const flowStories = list(asRecord(flow?.reconciliation)?.stories).map(asRecord).filter((s): s is Json => s !== null);
  // The flow names releases by id; the snapshot row of the same story has the release's name.
  const releaseName = new Map<string, string>();
  if (activeId && activeRelease) releaseName.set(activeId, activeRelease);
  for (const story of flowStories) {
    const id = str(story.releaseId);
    const name = id ? rows.get(str(story.id) ?? "")?.release : null;
    if (id && name && !releaseName.has(id)) releaseName.set(id, name);
  }
  const snapshotReleases = list(snapshot.releases).flatMap((r) => {
    const name = str(asRecord(r)?.name);
    return name ? [name] : [];
  });
  const ofThisMap = new Set(releaseName.values());
  const releaseNames = [...new Set(maps.length > 1
    ? [...snapshotReleases.filter((name) => ofThisMap.has(name)), ...ofThisMap]
    : [...snapshotReleases, ...ofThisMap])];
  const chosen =
    input.release && (input.release === BACKLOG || releaseNames.includes(input.release))
      ? input.release
      : (activeRelease ?? releaseNames[0] ?? BACKLOG);
  const stories: StoryRow[] = [];
  for (const story of flowStories) {
    const id = str(story.id);
    const number = str(story.number);
    if (!id || !number) continue;
    const releaseId = str(story.releaseId);
    const release = releaseId ? (releaseName.get(releaseId) ?? null) : null;
    if (releaseId && !release) continue; // a release the snapshot did not know yet: shown after Refresh
    const known = rows.get(id);
    const row: StoryRow = {
      id,
      number,
      title: str(story.title) ?? known?.title ?? "",
      status: str(story.stage),
      done: story.phase === "done",
      release,
      epic: known?.epic ?? null,
      estimateMinutes: known?.estimateMinutes ?? null,
    };
    if (chosen === BACKLOG ? releaseId === null : release === chosen) stories.push(row);
  }
  const statuses = list(snapshot.statuses).flatMap((s) => {
    const record = asRecord(s);
    const name = str(record?.name);
    return name ? [{ name, done: record?.done === true }] : [];
  });
  const focusFlow = asRecord(flow?.focusStory);
  const focusId = str(focusFlow?.id);
  const focusNumber = str(focusFlow?.number);
  const focusRecord = input.focus && str(input.focus.id) === focusId ? input.focus : null;
  const criteria = list(focusRecord?.criteria).map(asRecord);
  const focusReleaseId = str(focusFlow?.releaseId);
  const nextRow: StoryRow | null = focusId && focusNumber
    ? {
        id: focusId,
        number: focusNumber,
        title: str(focusFlow?.title) ?? "",
        status: str(focusFlow?.stage),
        done: focusFlow?.phase === "done",
        release: focusReleaseId ? (releaseName.get(focusReleaseId) ?? null) : null,
        epic: rows.get(focusId)?.epic ?? null,
        estimateMinutes: rows.get(focusId)?.estimateMinutes ?? (focusRecord ? storyRow(focusRecord)?.estimateMinutes ?? null : null),
      }
    : null;
  const project = ws.projects.find((p) => p.slug === projectSlug);
  const projectUrl = `${appUrl}/w/${encodeURIComponent(ws.slug)}/p/${encodeURIComponent(projectSlug)}`;
  return {
    projectId: input.projectId,
    workspace: ws.slug,
    workspaceName: ws.name,
    projectSlug,
    projectName: project?.name ?? projectSlug,
    projectUrl,
    maps,
    mapId,
    releases: [...releaseNames.map((name) => ({ name, active: name === activeRelease })), { name: BACKLOG, active: false }],
    release: chosen,
    groups: stageGroups(stories, statuses),
    next: nextRow
      ? {
          story: nextRow,
          criteriaDone: criteria.filter((c) => c?.done === true).length,
          criteriaTotal: criteria.length,
          url: mapId ? storyUrl({ appUrl, workspaceSlug: ws.slug, projectSlug, storyMapId: mapId, storyId: nextRow.id }) : projectUrl,
        }
      : null,
  };
}

export function createSlicemap(options: {
  rpc: (tool: string, params?: Json) => Promise<unknown>;
  appUrl: () => string;
}) {
  const workspacesCache = cache<Workspace[]>(5 * 60_000);
  const boardCache = cache<Json>(60_000);
  const flowCache = cache<Json>(60_000);
  const focusCache = cache<Json>(60_000);

  function call(ws: Workspace, tool: string, params: Json = {}) {
    return options.rpc(tool, ws.multiple ? { ...params, workspace: ws.slug } : params);
  }

  function workspaces(): Promise<Workspace[]> {
    return workspacesCache.get("all", async () => {
      const { workspaces: found, multiple } = parseWorkspaceOverview(await options.rpc("slicemap_workspace_overview"));
      return found.map((ws) => ({ ...ws, multiple }));
    });
  }

  async function workspaceBySlug(slug: string): Promise<Workspace> {
    const ws = (await workspaces()).find((w) => w.slug === slug);
    if (!ws) throw new SlicemapError("workspace_unavailable", `Workspace ${slug} is not available. Use Change workspaces.`);
    return ws;
  }

  /** A saved workspace never falls back to another one; an ambiguous slug needs a choice. */
  async function workspaceForProject(projectSlug: string, preferred?: string | null): Promise<Workspace | null> {
    const holding = (await workspaces()).filter((w) => w.projects.some((p) => p.slug === projectSlug));
    if (preferred) return holding.find((w) => w.slug === preferred) ?? null;
    return holding.length === 1 ? holding[0]! : null;
  }

  /** slicemap_flow_state for one map with every story on it; the answer must be that map's. */
  function flowOf(ws: Workspace, projectSlug: string, mapId: string): Promise<Json> {
    return flowCache.get(`${ws.slug}:${projectSlug}:${mapId}`, async () => {
      const flow = asRecord(await call(ws, "slicemap_flow_state", { projectSlug, storyMapId: mapId, reconciliation: "map" })) ?? {};
      if (str(asRecord(flow.scope)?.storyMapId) !== mapId) throw new SlicemapError("bad_response", "Slicemap sent an answer the plugin cannot read.");
      return flow;
    });
  }

  function snapshotOf(ws: Workspace, projectSlug: string): Promise<Json> {
    return boardCache.get(`${ws.slug}:${projectSlug}`, async () => asRecord(await call(ws, "slicemap_board_snapshot", { projectSlug })) ?? {});
  }

  /** The project's maps, for checking a map someone picks. */
  async function maps(workspace: string, projectSlug: string): Promise<MapRef[]> {
    return mapsOf(await snapshotOf(await workspaceBySlug(workspace), projectSlug));
  }

  async function board(input: {
    projectId: string; workspace: string; projectSlug: string; release: string | null; refresh?: boolean;
    /** The map picked for this project, if any. */
    mapId?: string | null;
    /** The map title `.slicemap.json` names, if any. */
    mapTitle?: string | null;
  }): Promise<BoardView> {
    const ws = await workspaceBySlug(input.workspace);
    const key = `${ws.slug}:${input.projectSlug}`;
    if (input.refresh) {
      boardCache.drop(key);
      flowCache.drop();
      focusCache.drop();
    }
    const snapshot = await snapshotOf(ws, input.projectSlug);
    const mapId = await chooseMap(mapsOf(snapshot), input.mapId ?? null, input.mapTitle ?? null,
      async (id) => asRecord((await flowOf(ws, input.projectSlug, id)).activeRelease) !== null);
    const flow = mapId ? await flowOf(ws, input.projectSlug, mapId) : null;
    const focusId = str(asRecord(flow?.focusStory)?.id);
    // The criteria count is a detail: without it the next story still shows.
    const focus = focusId
      ? await focusCache.get(`${ws.slug}:${focusId}`, async () => asRecord(asRecord(await call(ws, "slicemap_get_story", { storyId: focusId }))?.story) ?? {}).catch(() => null)
      : null;
    return buildBoard({ appUrl: options.appUrl(), ws, projectSlug: input.projectSlug, projectId: input.projectId, release: input.release, snapshot, mapId, flow, focus });
  }

  async function story(ws: Workspace, storyId: string): Promise<{ id: string; number: string; title: string }> {
    const record = asRecord(asRecord(await call(ws, "slicemap_get_story", { storyId }))?.story);
    const id = str(record?.id);
    const number = str(record?.number);
    if (!record || !id || !number) throw new SlicemapError("not_found", "That story is no longer on the map. Refresh the board.");
    return { id, number, title: str(record.title) ?? "" };
  }

  return {
    workspaces,
    workspaceBySlug,
    workspaceForProject,
    board,
    maps,
    story,
    dropAll() {
      workspacesCache.drop();
      boardCache.drop();
      flowCache.drop();
      focusCache.drop();
    },
  };
}

export type SlicemapData = ReturnType<typeof createSlicemap>;

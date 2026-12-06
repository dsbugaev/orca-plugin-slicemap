// Orca projects and the Slicemap project each one is linked to: `.slicemap.json` in the
// repository root (what Slicemap's sm-init writes) or a choice made in the panel, kept in the
// plugin's storage, together with the map picked for the link when the project has several. Adapted from bb-plugin-slicemap v0.3.3 (commit 8c14000) server.ts.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { normalizeAppUrl } from "../lib/refs.ts";
import { asRecord, type SlicemapData, type Workspace } from "../lib/slicemap.ts";
import type { ErrorInfo, OrcaProject, ProjectLink } from "../src/protocol.ts";

export type ProjectRow = OrcaProject & { path: string };
export type SavedLink = { workspace: string; slug: string; server: string; workspaceName?: string };
/** A map picked for a project; it holds only while the project keeps the same link. */
export type SavedMap = { workspace: string; slug: string; server: string; mapId: string };

const LINKS_KEY = "projectLinks";
const MAPS_KEY = "projectMaps";
const WSL = /^(\\\\wsl\.localhost\\|\\\\wsl\$\\|\/\/wsl\.localhost\/)/i;

export function isLocal(hostId: string | null, path: string): boolean {
  return (hostId === null || hostId === "local") && !WSL.test(path);
}

/** Git projects Orca shows, in its order; hidden ones are left out. */
export function orcaProjects(answer: { projects: Array<{ id: string; name: string; kind: string; hostId: string | null; path: string; hidden?: boolean }> }): ProjectRow[] {
  return answer.projects
    .filter((p) => p.kind === "git" && p.hidden !== true)
    .map((p) => ({ id: p.id, name: p.name, hostId: p.hostId, path: p.path, local: isLocal(p.hostId, p.path) }));
}

/** What `.slicemap.json` says for this project: a slug (and a map title), a problem, or nothing. */
export async function fileLink(
  project: ProjectRow,
  appUrl: string,
  read: (path: string) => Promise<string> = (path) => readFile(path, "utf8"),
): Promise<{ slug: string | null; problem: ErrorInfo | null; mapTitle?: string }> {
  if (!project.local) return { slug: null, problem: null };
  let content: string;
  try {
    content = await read(join(project.path, ".slicemap.json"));
  } catch {
    return { slug: null, problem: null };
  }
  let parsed: Record<string, unknown> | null;
  try {
    parsed = asRecord(JSON.parse(content));
  } catch {
    return { slug: null, problem: { code: "file_invalid", message: ".slicemap.json is not valid JSON. Choose the project here instead." } };
  }
  const slug = typeof parsed?.projectSlug === "string" && parsed.projectSlug ? parsed.projectSlug : null;
  if (!slug) return { slug: null, problem: { code: "file_invalid", message: ".slicemap.json has no projectSlug. Choose the project here instead." } };
  if (parsed && "url" in parsed) {
    const base = typeof parsed.url === "string" ? normalizeAppUrl(parsed.url) : null;
    if (!base) return { slug: null, problem: { code: "file_invalid", message: ".slicemap.json has an invalid server address. Choose the project here instead." } };
    if (base !== appUrl) {
      return { slug: null, problem: { code: "file_other_server", message: `.slicemap.json points to ${base}. The plugin uses ${appUrl}.`, url: base } };
    }
  }
  const mapTitle = typeof parsed?.mapTitle === "string" && parsed.mapTitle.trim() ? parsed.mapTitle : null;
  return mapTitle ? { slug, problem: null, mapTitle } : { slug, problem: null };
}

export function createProjectLinks(deps: {
  storage: { get(key: string): Promise<unknown>; set(key: string, value: never): Promise<void> };
  appUrl: () => string;
  data: SlicemapData;
  connected: () => boolean;
  readFile?: (path: string) => Promise<string>;
}) {
  async function saved(): Promise<Record<string, SavedLink>> {
    const value = asRecord(await deps.storage.get(LINKS_KEY));
    const result: Record<string, SavedLink> = {};
    for (const [id, raw] of Object.entries(value ?? {})) {
      const link = asRecord(raw);
      if (link && typeof link.workspace === "string" && typeof link.slug === "string" && typeof link.server === "string") {
        result[id] = {
          workspace: link.workspace,
          slug: link.slug,
          server: link.server,
          ...(typeof link.workspaceName === "string" ? { workspaceName: link.workspaceName } : {}),
        };
      }
    }
    return result;
  }

  /** The project's link and, when it opens no board, why: the panel shows that error. */
  async function link(project: ProjectRow): Promise<ProjectLink> {
    const manual = (await saved())[project.id];
    const own = manual && manual.server === deps.appUrl() ? manual : null;
    const file = own ? { slug: null, problem: null } : await fileLink(project, deps.appUrl(), deps.readFile);
    const slug = own?.slug ?? file.slug;
    const base: ProjectLink = {
      projectId: project.id,
      slug,
      workspace: null,
      workspaceName: null,
      projectName: null,
      source: own ? "manual" : file.slug ? "file" : null,
      problem: file.problem,
      ...(!own && file.slug && file.mapTitle ? { mapTitle: file.mapTitle } : {}),
    };
    if (!slug || !deps.connected()) return base;
    let spaces: Workspace[];
    try {
      spaces = await deps.data.workspaces();
    } catch {
      return base; // The board request reports the connection problem itself.
    }
    if (own) {
      // A saved workspace never falls back to another one.
      const ws = spaces.find((w) => w.slug === own.workspace);
      const name = own.workspaceName ?? own.workspace;
      if (!ws) return { ...base, problem: { code: "workspace_unavailable", message: `Workspace "${name}" is no longer available.`, workspace: name } };
      const found = ws.projects.find((p) => p.slug === slug);
      if (!found) return { ...base, problem: { code: "project_not_found", message: `Project "${slug}" is no longer in workspace "${ws.name}". Choose the project again.` } };
      return { ...base, workspace: ws.slug, workspaceName: ws.name, projectName: found.name };
    }
    const holding = spaces.filter((w) => w.projects.some((p) => p.slug === slug));
    if (holding.length > 1) {
      return { ...base, problem: { code: "project_ambiguous", message: `.slicemap.json names "${slug}", which is in more than one of your workspaces. Choose the project here.` } };
    }
    if (holding.length === 0) {
      return { ...base, problem: { code: "project_not_found", message: `.slicemap.json names "${slug}", which is not in the workspaces you connected. Choose the project here or change workspaces.` } };
    }
    const ws = holding[0]!;
    return { ...base, workspace: ws.slug, workspaceName: ws.name, projectName: ws.projects.find((p) => p.slug === slug)?.name ?? slug };
  }

  async function savedMaps(): Promise<Record<string, SavedMap>> {
    const value = asRecord(await deps.storage.get(MAPS_KEY));
    const result: Record<string, SavedMap> = {};
    for (const [id, raw] of Object.entries(value ?? {})) {
      const map = asRecord(raw);
      if (map && typeof map.workspace === "string" && typeof map.slug === "string" && typeof map.server === "string" && typeof map.mapId === "string") {
        result[id] = { workspace: map.workspace, slug: map.slug, server: map.server, mapId: map.mapId };
      }
    }
    return result;
  }

  async function setLink(projectId: string, value: { workspace: string; slug: string; workspaceName?: string } | null): Promise<void> {
    const all = await saved();
    if (value === null) delete all[projectId];
    else all[projectId] = { ...value, server: deps.appUrl() };
    await deps.storage.set(LINKS_KEY, all as never);
    // A new link starts from its default map.
    const maps = await savedMaps();
    if (projectId in maps) {
      delete maps[projectId];
      await deps.storage.set(MAPS_KEY, maps as never);
    }
  }

  /** The map picked for this project, while its link still points at the same project. */
  async function mapChoice(projectId: string, target: { workspace: string; slug: string }): Promise<string | null> {
    const map = (await savedMaps())[projectId];
    return map && map.server === deps.appUrl() && map.workspace === target.workspace && map.slug === target.slug ? map.mapId : null;
  }

  async function setMap(projectId: string, value: { workspace: string; slug: string; mapId: string }): Promise<void> {
    const maps = await savedMaps();
    maps[projectId] = { ...value, server: deps.appUrl() };
    await deps.storage.set(MAPS_KEY, maps as never);
  }

  return { link, setLink, saved, mapChoice, setMap };
}

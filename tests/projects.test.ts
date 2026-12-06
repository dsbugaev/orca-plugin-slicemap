import { test } from "node:test";
import assert from "node:assert/strict";
import { createProjectLinks, type ProjectRow } from "../worker/projects.ts";
import type { SlicemapData, Workspace } from "../lib/slicemap.ts";

const project: ProjectRow = { id: "p1", name: "app", hostId: "local", path: "/repo", local: true };

function links(options: { spaces: Workspace[]; file?: string | null; saved?: Record<string, unknown> }) {
  let stored: unknown = options.saved ?? null;
  return createProjectLinks({
    storage: { get: async () => stored, set: async (_key, value) => { stored = value; } },
    appUrl: () => "https://app.slicemap.dev",
    data: { workspaces: async () => options.spaces } as unknown as SlicemapData,
    connected: () => true,
    readFile: async () => { if (options.file == null) throw new Error("ENOENT"); return options.file; },
  });
}

const ws = (slug: string, name: string, projects: string[]): Workspace =>
  ({ slug, name, multiple: true, projects: projects.map((p) => ({ slug: p, name: p.toUpperCase() })) });

test("a slug from .slicemap.json in two workspaces asks for a choice instead of picking one", async () => {
  const link = await links({ spaces: [ws("a", "A", ["club"]), ws("b", "B", ["club"])], file: '{"projectSlug":"club"}' }).link(project);
  assert.equal(link.workspace, null);
  assert.equal(link.problem?.code, "project_ambiguous");
});

test("a slug from .slicemap.json outside the connected workspaces is explained", async () => {
  const link = await links({ spaces: [ws("a", "A", ["other"])], file: '{"projectSlug":"club"}' }).link(project);
  assert.equal(link.problem?.code, "project_not_found");
  assert.match(link.problem!.message, /not in the workspaces you connected/);
});

test("a saved link keeps its workspace: gone means unavailable, a missing project means choose again", async () => {
  const saved = { p1: { workspace: "b", slug: "club", server: "https://app.slicemap.dev", workspaceName: "Team" } };
  const gone = await links({ spaces: [ws("a", "A", ["club"])], saved }).link(project);
  assert.equal(gone.problem?.code, "workspace_unavailable");
  assert.equal(gone.problem?.workspace, "Team");
  assert.equal(gone.workspace, null, "never falls back to another workspace with the same slug");
  const moved = await links({ spaces: [ws("b", "Team", ["other"])], saved }).link(project);
  assert.equal(moved.problem?.code, "project_not_found");
  const fine = await links({ spaces: [ws("b", "Team", ["club"])], saved }).link(project);
  assert.deepEqual([fine.workspace, fine.workspaceName, fine.projectName, fine.problem], ["b", "Team", "CLUB", null]);
});

test("a link saved for another server is ignored", async () => {
  const saved = { p1: { workspace: "b", slug: "club", server: "https://self-hosted.example" } };
  const link = await links({ spaces: [ws("b", "Team", ["club"])], saved }).link(project);
  assert.deepEqual([link.slug, link.source, link.problem], [null, null, null]);
});

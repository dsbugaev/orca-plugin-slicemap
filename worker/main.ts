// The Slicemap plugin's worker: browser sign-in, the release board and Start.
// It runs in Orca's plugin process (Node). Panels have no network, so every Slicemap call
// goes through here; tokens stay in the plugin's encrypted secrets and never reach a panel.
import type { OrcaWorkerApi } from "orca/worker";
import { createOAuthClient, DEFAULT_APP_URL, serverUrl, SlicemapError } from "../lib/oauth.ts";
import { isUnreadableCredentials, secretStore } from "../lib/private-store.ts";
import { createSlicemap } from "../lib/slicemap.ts";
import { DEFAULT_START_PROMPT, fillPromptTemplate } from "../lib/refs.ts";
import { AGENTS, DEFAULT_AGENT, worktreeNameFor } from "../lib/naming.ts";
import { callbackReceiver } from "./callback-server.ts";
import { createProjectLinks, orcaProjects, type ProjectRow } from "./projects.ts";
import { createFailure } from "./start-errors.ts";
import type { ConnectionView, ErrorInfo, ProjectLink, ProjectsView, Result } from "../src/protocol.ts";

type Auth = Awaited<ReturnType<typeof createOAuthClient>>;
type Prefs = { appUrl: string; appUrlValid: boolean; agent: string; startPrompt: string };

let shutdown: (() => Promise<void>) | null = null;

export class PanelError extends Error {
  readonly info: ErrorInfo;
  constructor(info: ErrorInfo) { super(info.message); this.info = info; }
}

const MESSAGES = {
  unreachable: "Slicemap did not answer. Check the connection.",
  revoked: "Slicemap access was revoked.",
  unsupported: "This server does not support browser sign-in for apps.",
  secrets: "Secrets storage is unavailable on this system, so the plugin cannot keep your sign-in.",
  credentials: "The saved Slicemap sign-in can't be read. Reset it and connect again; earlier access stays in Slicemap under Profile > Connected apps until you remove it there.",
};

/** Maps any failure to a fixed sentence and the action the panel offers. */
export function toError(cause: unknown): ErrorInfo {
  if (cause instanceof PanelError) return cause.info;
  if (cause instanceof SlicemapError) {
    switch (cause.code) {
      case "unreachable": return { code: "unreachable", message: MESSAGES.unreachable };
      case "reconnect_required":
      case "authorization_failed":
      case "connection_changed": return { code: "revoked", message: MESSAGES.revoked };
      case "not_connected": return { code: "not_connected", message: "Connect Slicemap first." };
      case "invalid_metadata": return { code: "unsupported_server", message: MESSAGES.unsupported };
      case "invalid_server": return { code: "invalid_server", message: cause.message };
      case "credential_store_unavailable": return { code: "secrets_unavailable", message: MESSAGES.secrets };
      case "invalid_credentials": return { code: "credentials_invalid", message: MESSAGES.credentials };
      case "disconnect_required": return { code: "disconnect_required", message: cause.message };
      case "revocation_failed": return { code: "disconnect_failed", message: cause.message };
      case "workspace_unavailable":
      case "forbidden":
      case "not_allowed":
      case "http_403": return { code: "workspace_unavailable", message: "A workspace is no longer available." };
      // Every other SlicemapError message is a fixed sentence written in lib/.
      default: return { code: "failed", message: cause.message };
    }
  }
  return { code: "failed", message: "Something went wrong. Try again." };
}

async function wrap<T extends object>(job: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, ...(await job()) };
  } catch (cause) {
    return { ok: false, error: toError(cause) };
  }
}

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

async function readPrefs(orca: OrcaWorkerApi): Promise<Prefs> {
  const all = await orca.settings.get().catch(() => ({} as Record<string, unknown>));
  const rawUrl = typeof all.appUrl === "string" && all.appUrl.trim() ? all.appUrl : DEFAULT_APP_URL;
  let appUrl = rawUrl.trim();
  let appUrlValid = true;
  try { appUrl = serverUrl(rawUrl); } catch { appUrlValid = false; }
  const agent = typeof all.agent === "string" && AGENTS.some((a) => a.id === all.agent) ? all.agent : DEFAULT_AGENT;
  const startPrompt = typeof all.startPrompt === "string" && all.startPrompt.trim() ? all.startPrompt : DEFAULT_START_PROMPT;
  return { appUrl, appUrlValid, agent, startPrompt };
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  let prefs = await readPrefs(orca);
  let lastAuthorizeUrl: string | null = null;
  let authPromise: Promise<Auth> | null = null;

  const changed = () => {
    data.dropAll();
    orca.panels.post("slicemap.changed", {});
  };

  const receiver = callbackReceiver({
    log: (line) => orca.log(line),
    // A storage read is a host call, which Orca counts as activity (review 14).
    keepAwake: () => orca.storage.get("keep-awake"),
    onCallback: async (query) => {
      const client = await auth();
      const result = await client.callback(query);
      if (result.ok) lastAuthorizeUrl = null;
      // A refused consent or a failed exchange ends the attempt, so the port closes too; a wrong
      // state (an old tab) leaves the attempt and the port open for the real answer.
      return { ...result, done: result.ok || !client.status().pending };
    },
  });

  async function secretsAvailable(): Promise<boolean> {
    try {
      const answer = await orca.host.call("secrets.protection", {});
      return answer?.status !== "unavailable";
    } catch {
      return true; // Older hosts and stand-ins: let secrets.set decide.
    }
  }

  function auth(): Promise<Auth> {
    authPromise ??= createOAuthClient({
      store: secretStore(orca.secrets),
      baseUrl: () => prefs.appUrl,
      redirectUri: () => receiver.redirectUri(),
      changed,
      // The outcome of every token refresh; lib/oauth.ts never writes a token, code or state.
      log: (line) => orca.log(line),
    }).catch((cause: unknown) => {
      authPromise = null;
      if (isUnreadableCredentials(cause)) throw new PanelError({ code: "credentials_invalid", message: MESSAGES.credentials });
      throw cause instanceof SlicemapError ? cause : new PanelError({ code: "secrets_unavailable", message: MESSAGES.secrets });
    });
    return authPromise;
  }

  const data = createSlicemap({
    rpc: async (tool, params) => (await auth()).rpc(tool, params),
    appUrl: () => prefs.appUrl,
  });

  async function connected(): Promise<boolean> {
    try { return (await auth()).status().connected; } catch { return false; }
  }
  let connectedNow = false;
  const links = createProjectLinks({
    storage: orca.storage as never,
    appUrl: () => prefs.appUrl,
    data,
    connected: () => connectedNow,
  });

  async function projectRows(): Promise<ProjectRow[]> {
    return orcaProjects(await orca.host.call("project.list", {}));
  }

  async function projectById(projectId: string): Promise<ProjectRow> {
    const project = (await projectRows()).find((p) => p.id === projectId);
    if (!project) throw new PanelError({ code: "failed", message: "That Orca project is not available any more." });
    return project;
  }

  /** The project of the workspace in focus: readContext and workspace.list share one id. */
  async function focusedProjectId(): Promise<string | null> {
    try {
      const context = await orca.host.call("workspace.readContext", {});
      const id = context?.workspaceId;
      if (!id) return null;
      const list = await orca.host.call("workspace.list", {});
      return list.workspaces.find((w) => w.id === id)?.projectId ?? null;
    } catch {
      return null;
    }
  }

  async function linkedTarget(project: ProjectRow): Promise<{ link: ProjectLink; workspace: string; slug: string }> {
    const link = await links.link(project);
    if (link.problem) throw new PanelError(link.problem);
    if (!link.slug) throw new PanelError({ code: "project_not_linked", message: "Choose the Slicemap project for this Orca project." });
    if (!link.workspace) {
      await data.workspaces(); // Reports why the workspaces could not be read.
      throw new PanelError({ code: "failed", message: "The Slicemap project of this Orca project is not available. Refresh and try again." });
    }
    return { link, workspace: link.workspace, slug: link.slug };
  }

  async function connectionView(refresh: boolean): Promise<ConnectionView> {
    const base = {
      appUrl: prefs.appUrl,
      host: hostOf(prefs.appUrl),
      defaultAgent: prefs.agent,
      agents: [...AGENTS],
    };
    const invalid: ErrorInfo | null = prefs.appUrlValid ? null : { code: "invalid_server", message: "The Slicemap server address in Settings is not valid. Use HTTPS, or HTTP on localhost." };
    if (!(await secretsAvailable())) {
      return { ...base, connected: false, pending: false, accountName: null, canDisconnect: false, notice: null, workspaces: [], problem: { code: "secrets_unavailable", message: MESSAGES.secrets }, signInUrl: null };
    }
    let client: Auth;
    try {
      client = await auth();
    } catch (cause) {
      return { ...base, connected: false, pending: false, accountName: null, canDisconnect: false, notice: null, workspaces: [], problem: toError(cause), signInUrl: null };
    }
    let workspaces: Array<{ slug: string; name: string }> = [];
    let problem: ErrorInfo | null = invalid;
    if (client.status().connected) {
      if (refresh) data.dropAll();
      try {
        workspaces = (await data.workspaces()).map(({ slug, name }) => ({ slug, name }));
      } catch (cause) {
        problem = toError(cause);
      }
    }
    const status = client.status();
    connectedNow = status.connected;
    // Never stop the receiver here: oauth.ts notifies `changed` before a new attempt exists, and
    // a status check answering that notice once closed the port the browser was sent to.
    return {
      ...base,
      connected: status.connected,
      pending: status.pending,
      accountName: status.accountName,
      canDisconnect: status.canDisconnect,
      notice: status.error,
      workspaces,
      problem: status.connected || problem?.code !== "revoked" ? problem : null,
      signInUrl: status.pending ? lastAuthorizeUrl : null,
    };
  }

  orca.panels.handle("connection.get", async (input) =>
    wrap(async () => ({ connection: await connectionView(input?.refresh === true) })));

  orca.panels.handle("connection.begin", async () =>
    wrap(async () => {
      if (!prefs.appUrlValid) throw new SlicemapError("invalid_server", "The Slicemap server address in Settings is not valid. Use HTTPS, or HTTP on localhost.");
      if (!(await secretsAvailable())) throw new PanelError({ code: "secrets_unavailable", message: MESSAGES.secrets });
      const client = await auth();
      await receiver.start();
      try {
        const { authorizeUrl } = await client.begin();
        lastAuthorizeUrl = authorizeUrl;
        return { authorizeUrl };
      } catch (cause) {
        receiver.stop("sign-in did not start");
        throw cause;
      }
    }));

  orca.panels.handle("connection.cancel", async () =>
    wrap(async () => {
      await (await auth()).cancel();
      receiver.stop("cancelled");
      lastAuthorizeUrl = null;
      return {};
    }));

  orca.panels.handle("connection.disconnect", async () =>
    wrap(async () => {
      await (await auth()).disconnect();
      receiver.stop("disconnected");
      lastAuthorizeUrl = null;
      connectedNow = false;
      return {};
    }));

  orca.panels.handle("connection.reset", async () =>
    wrap(async () => {
      receiver.stop("sign-in reset");
      const old = authPromise;
      authPromise = null;
      await (await old?.catch(() => null))?.dispose();
      await orca.secrets.delete("oauth");
      lastAuthorizeUrl = null;
      connectedNow = false;
      orca.log("saved sign-in reset");
      changed();
      return {};
    }));

  orca.panels.handle("projects.focused", async () =>
    wrap(async () => ({ projectId: await focusedProjectId() })));

  orca.panels.handle("projects.get", async () =>
    wrap(async () => {
      connectedNow = await connected();
      const projects = await projectRows();
      let slicemapProjects: ProjectsView["slicemapProjects"] = [];
      if (connectedNow) {
        const spaces = await data.workspaces().catch(() => []);
        slicemapProjects = spaces.flatMap((ws) => ws.projects.map((p) => ({ workspace: ws.slug, workspaceName: ws.name, slug: p.slug, name: p.name })));
      }
      const entries = await Promise.all(projects.map(async (p) => [p.id, await links.link(p)] as const));
      const view: ProjectsView = {
        projects: projects.map(({ id, name, hostId, local }) => ({ id, name, hostId, local })),
        focusedProjectId: await focusedProjectId(),
        slicemapProjects,
        links: Object.fromEntries(entries),
      };
      return { view };
    }));

  orca.panels.handle("projects.link", async ({ projectId, link }) =>
    wrap(async () => {
      connectedNow = await connected();
      const project = await projectById(projectId);
      if (link !== null) {
        const ws = await data.workspaceBySlug(link.workspace).catch(() => {
          throw new PanelError({ code: "workspace_unavailable", message: `Workspace "${link.workspace}" is no longer available.`, workspace: link.workspace });
        });
        if (!ws.projects.some((p) => p.slug === link.slug)) {
          throw new PanelError({ code: "failed", message: "That project is not in the selected workspace." });
        }
      }
      const name = link ? (await data.workspaces()).find((w) => w.slug === link.workspace)?.name : undefined;
      await links.setLink(projectId, link && { ...link, ...(name ? { workspaceName: name } : {}) });
      orca.panels.post("slicemap.changed", {});
      return { link: await links.link(project) };
    }));

  orca.panels.handle("board.get", async ({ projectId, release, refresh }) =>
    wrap(async () => {
      connectedNow = await connected();
      if (!connectedNow) throw new SlicemapError("not_connected", "Connect Slicemap first.");
      const project = await projectById(projectId);
      const target = await linkedTarget(project);
      const mapId = await links.mapChoice(projectId, target);
      const board = await data.board({ projectId, workspace: target.workspace, projectSlug: target.slug, release, refresh, mapId, mapTitle: target.link.mapTitle ?? null });
      return { board };
    }));

  orca.panels.handle("projects.map", async ({ projectId, mapId }) =>
    wrap(async () => {
      connectedNow = await connected();
      if (!connectedNow) throw new SlicemapError("not_connected", "Connect Slicemap first.");
      const project = await projectById(projectId);
      const target = await linkedTarget(project);
      if (!(await data.maps(target.workspace, target.slug)).some((m) => m.id === mapId)) {
        throw new PanelError({ code: "failed", message: "That map is no longer in this project. Refresh and try again." });
      }
      await links.setMap(projectId, { workspace: target.workspace, slug: target.slug, mapId });
      return {};
    }));

  orca.panels.handle("story.start", async ({ projectId, storyId, agent, skipSetup }) =>
    wrap(async () => {
      connectedNow = await connected();
      if (!connectedNow) throw new SlicemapError("not_connected", "Connect Slicemap first.");
      const project = await projectById(projectId);
      const target = await linkedTarget(project);
      const ws = await data.workspaceBySlug(target.workspace);
      const story = await data.story(ws, storyId);
      const name = worktreeNameFor(story.number, story.title);
      const prompt = fillPromptTemplate(prefs.startPrompt, { number: story.number, title: story.title, workspace: ws.slug });
      const chosen = AGENTS.some((a) => a.id === agent) ? agent : prefs.agent;
      const created = await orca.host.call("workspace.create", {
        projectId: project.id,
        ...(project.hostId ? { hostId: project.hostId } : {}),
        name,
        agent: chosen,
        prompt,
        open: true,
        ...(skipSetup ? { setup: "skip" as const } : {}),
      }).catch((cause: unknown) => {
        throw new PanelError(createFailure(cause instanceof Error ? cause.message : String(cause)));
      });
      return { workspaceId: created.workspaceId, name, branch: await branchOf(created.workspaceId) };
    }));

  /** The branch Orca gave a new worktree: its branch prefix setting is applied only at creation,
   *  so the plugin can show it after Start, not before. Null when the list can't be read. */
  async function branchOf(workspaceId: string): Promise<string | null> {
    try {
      const list = await orca.host.call("workspace.list", {});
      return list.workspaces.find((w) => w.id === workspaceId)?.branch ?? null;
    } catch {
      return null;
    }
  }

  orca.settings.onDidChange(() => {
    void readPrefs(orca).then((next) => {
      prefs = next;
      changed();
    });
  });

  shutdown = async () => {
    receiver.stop("worker stopped");
    if (authPromise) await (await authPromise.catch(() => null))?.dispose();
  };
}

export async function deactivate(): Promise<void> {
  await shutdown?.();
  shutdown = null;
}

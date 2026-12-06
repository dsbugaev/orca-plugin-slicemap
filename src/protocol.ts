// The panel <-> worker contract, declared once: src/panel.tsx and worker/main.ts both read it.
// Every request answers a Result: handlers never throw their own codes, because Orca turns an
// unknown thrown code into `action_failed` and the panel needs to know which action to offer.

export type ErrorCode =
  | "unreachable" // Slicemap did not answer: Retry
  | "revoked" // the grant is gone: Connect again
  | "not_connected"
  | "workspace_unavailable" // a saved workspace left the grant: Change workspaces
  | "file_other_server" // .slicemap.json names another server: Choose project
  | "file_invalid"
  | "unsupported_server" // no browser sign-in for apps on this server
  | "invalid_server" // the server address in Settings is not valid
  | "secrets_unavailable" // no OS key store for the plugin's secrets
  | "credentials_invalid" // the saved sign-in cannot be read: Reset sign-in
  | "disconnect_required" // earlier grants must be revoked first: Disconnect
  | "earlier_access" // not connected, but earlier grants remain: Disconnect
  | "project_not_linked"
  | "project_ambiguous" // the slug is in more than one workspace: Choose project
  | "project_not_found" // the slug is in none of the granted workspaces
  | "setup_decision" // the project's setup script needs a decision
  | "create_failed" // Orca refused to create the worktree
  | "agent_failed" // the worktree exists, the agent did not start
  | "start_timeout" // the panel stopped waiting; the worktree may exist
  | "disconnect_failed"
  | "failed";

export type ErrorInfo = {
  code: ErrorCode;
  /** A fixed, safe sentence; never text from the Slicemap server. */
  message: string;
  workspace?: string;
  url?: string;
  reason?: string;
};

export type Fail = { ok: false; error: ErrorInfo };
export type Result<T> = ({ ok: true } & T) | Fail;

export type AgentOption = { id: string; label: string };

export type ConnectionView = {
  connected: boolean;
  /** A browser sign-in is waiting for its callback. */
  pending: boolean;
  accountName: string | null;
  canDisconnect: boolean;
  /** The last sign-in outcome as fixed text, such as a cancelled consent. */
  notice: string | null;
  appUrl: string;
  host: string;
  workspaces: Array<{ slug: string; name: string }>;
  problem: ErrorInfo | null;
  signInUrl: string | null;
  defaultAgent: string;
  agents: AgentOption[];
};

export type OrcaProject = { id: string; name: string; hostId: string | null; local: boolean };

export type SlicemapProject = { workspace: string; workspaceName: string; slug: string; name: string };

export type ProjectLink = {
  projectId: string;
  slug: string | null;
  workspace: string | null;
  workspaceName: string | null;
  projectName: string | null;
  source: "file" | "manual" | null;
  /** Why the link does not open a board: a file problem, a lost workspace, an ambiguous slug. */
  problem: ErrorInfo | null;
  /** The map title `.slicemap.json` names: the default map for a file link. */
  mapTitle?: string;
};

export type ProjectsView = {
  projects: OrcaProject[];
  focusedProjectId: string | null;
  slicemapProjects: SlicemapProject[];
  links: Record<string, ProjectLink>;
};

export type StoryRow = {
  id: string;
  number: string;
  title: string;
  status: string | null;
  done: boolean;
  release: string | null;
  epic: string | null;
  estimateMinutes: number | null;
};

export type StageGroup = { name: string; done: boolean; stories: StoryRow[] };

export type BoardView = {
  projectId: string;
  workspace: string;
  workspaceName: string;
  projectSlug: string;
  projectName: string;
  projectUrl: string;
  /** The project's maps; the panel offers a choice only when there is more than one. */
  maps: Array<{ id: string; title: string }>;
  /** The map this board shows; null when the project has no map. */
  mapId: string | null;
  releases: Array<{ name: string; active: boolean }>;
  release: string;
  groups: StageGroup[];
  next: { story: StoryRow; criteriaDone: number; criteriaTotal: number; url: string | null } | null;
};

export const BACKLOG = "__backlog__";

declare module "orca" {
  interface PluginRequests {
    "connection.get": { input: { refresh?: boolean }; output: Result<{ connection: ConnectionView }> };
    "connection.begin": { output: Result<{ authorizeUrl: string }> };
    "connection.cancel": { output: Result<{}> };
    "connection.disconnect": { output: Result<{}> };
    /** Forgets an unreadable saved sign-in (credentials_invalid). */
    "connection.reset": { output: Result<{}> };
    /** The Orca project of the workspace in focus. */
    "projects.focused": { output: Result<{ projectId: string | null }> };
    "projects.get": { output: Result<{ view: ProjectsView }> };
    "projects.link": {
      input: { projectId: string; link: { workspace: string; slug: string } | null };
      output: Result<{ link: ProjectLink }>;
    };
    /** Keeps the map picked for this project's link; a new link starts from the default map. */
    "projects.map": {
      input: { projectId: string; mapId: string };
      output: Result<{}>;
    };
    "board.get": {
      input: { projectId: string; release: string | null; refresh?: boolean };
      output: Result<{ board: BoardView }>;
    };
    "story.start": {
      input: { projectId: string; storyId: string; agent: string; skipSetup?: boolean };
      // branch: what Orca named it, its branch prefix setting included; null when it can't be read.
      output: Result<{ workspaceId: string; name: string; branch: string | null }>;
    };
  }
  interface PluginPanelEvents {
    /** The connection, a link or the board changed; panels reload what they show. */
    "slicemap.changed": {};
  }
}

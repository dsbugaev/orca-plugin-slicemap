// The Slicemap panel in Orca's right sidebar, built from Orca's own components.
// States follow the approved mockup: 6.1 not connected, 6.2 signing in, 6.3 choose a project,
// 6.4 the release (with the Project line and, for a project with several maps, the Map choice
// of variant A, 06.12.2026), 6.5 Start with a confirmation row, 6.6 errors. Settings (6.7) are Orca's.
import {
  atom,
  Box,
  Button,
  Callout,
  Card,
  Collapsible,
  Heading,
  IconButton,
  Link,
  on,
  plugin,
  read,
  Row,
  Select,
  Separator,
  set,
  shell,
  Spinner,
  Stack,
  Text,
  update,
  type PanelContext,
} from "orca";
import { agentLabel, worktreeNameFor } from "../lib/naming.ts";
import type { BoardView, ConnectionView, ErrorInfo, ProjectLink, ProjectsView, StoryRow } from "./protocol.ts";
import { errorView, nextMeta, noticeText, openGroups, releaseLabel, storyLine, workspacesLine } from "./view.ts";

const POLL_MS = 3000;

const connection = atom<ConnectionView | null>(null);
const connectionProblem = atom<ErrorInfo | null>(null);
const actionProblem = atom<ErrorInfo | null>(null);
const busy = atom<"connect" | "cancel" | "disconnect" | "link" | "map" | null>(null);
const signInUrl = atom<string | null>(null);
const moreOpen = atom(false);

const projects = atom<ProjectsView | null>(null);
// A project picked by hand holds until the workspace in focus moves to another project (6.3).
const selectedProject = atom<string | null>(null);
const focusedProject = atom<string | null>(null);
const choosing = atom(false);
const linkChoice = atom<string>("");

const board = atom<BoardView | null>(null);
const boardProblem = atom<ErrorInfo | null>(null);
const boardLoading = atom(false);
const release = atom<string | null>(null);
// A map picked in the Map select: until the board of that map arrives, the old map's stories
// are not shown or started from.
const mapPick = atom<string | null>(null);

const starting = atom<StoryRow | null>(null);
const startAgent = atom<string>("");
const pendingStart = atom<number | null>(null);
const startProblem = atom<ErrorInfo | null>(null);
const started = atom<{ number: string; name: string; branch: string | null } | null>(null);

let boardSequence = 0;
let startSequence = 0;

function currentProjectId(): string | null {
  const view = read(projects);
  if (!view || view.projects.length === 0) return null;
  const ids = view.projects.map((p) => p.id);
  const chosen = read(selectedProject);
  if (chosen && ids.includes(chosen)) return chosen;
  const focused = read(focusedProject) ?? view.focusedProjectId;
  if (focused && ids.includes(focused)) return focused;
  return ids[0]!;
}

/** The loaded board, only while it belongs to this project and its link: a board that is still
 *  on screen from another project, or from before Change, is never shown or started from. */
function boardFor(projectId: string, link: ProjectLink | undefined): BoardView | null {
  const shown = read(board);
  if (!shown || !link?.slug || !link.workspace) return null;
  return shown.projectId === projectId && shown.workspace === link.workspace && shown.projectSlug === link.slug ? shown : null;
}

/** The board whose stories are shown: also of the map picked last, once that map has loaded. */
function storiesFor(projectId: string, link: ProjectLink | undefined): BoardView | null {
  const loaded = boardFor(projectId, link);
  const pick = read(mapPick);
  return loaded && (pick === null || loaded.mapId === pick) ? loaded : null;
}

function closeStart(): void {
  set(pendingStart, null);
  set(startProblem, null);
  set(starting, null);
}

/** Forgets what belonged to the previous project, link or map. */
function resetBoardChoices(): void {
  set(release, null);
  set(mapPick, null);
  closeStart();
  set(started, null);
}

async function refreshConnection(refresh = false): Promise<ConnectionView | null> {
  const answer = await plugin.request("connection.get", { refresh }).catch(() => null);
  if (!answer) {
    set(connectionProblem, { code: "failed", message: "The Slicemap plugin did not answer. Try again." });
    return null;
  }
  if (!answer.ok) {
    set(connectionProblem, answer.error);
    return null;
  }
  set(connectionProblem, null);
  set(connection, answer.connection);
  if (!read(startAgent)) set(startAgent, answer.connection.defaultAgent);
  return answer.connection;
}

async function loadProjects(): Promise<void> {
  const answer = await plugin.request("projects.get").catch(() => null);
  if (answer?.ok) {
    const displayed = currentProjectId();
    set(projects, answer.view);
    // Only followFocus decides that the focus moved away from a hand-picked project, and a focus
    // Orca cannot read for a moment (null) is not a move.
    const focus = answer.view.focusedProjectId;
    if (focus && !read(selectedProject)) set(focusedProject, focus);
    if (currentProjectId() !== displayed) resetBoardChoices();
  } else if (answer) set(actionProblem, answer.error);
}

/** Follows the workspace in focus: a move to another project replaces the hand-picked one. */
async function followFocus(): Promise<void> {
  if (!read(connection)?.connected || !read(projects)) return;
  const answer = await plugin.request("projects.focused").catch(() => null);
  const focus = answer?.ok ? answer.projectId : null;
  const before = read(focusedProject);
  if (!focus || focus === before) return;
  const displayed = currentProjectId();
  set(focusedProject, focus);
  // The first focus the panel learns of is where it stands, not a move away from a hand-picked project.
  if (before === null && read(selectedProject)) return;
  set(selectedProject, null);
  // Start activates the hand-picked project too. That confirms its focus; it does
  // not replace the board or invalidate the result already shown for that project.
  if (currentProjectId() === displayed) return;
  set(choosing, false);
  set(linkChoice, "");
  resetBoardChoices();
  await loadBoard();
}

async function loadBoard(refresh = false): Promise<void> {
  const view = read(projects);
  const projectId = currentProjectId();
  const link = projectId && view ? view.links[projectId] : null;
  const mine = ++boardSequence;
  if (!projectId || !link?.slug || !link.workspace || read(choosing)) {
    set(board, null);
    set(boardProblem, null);
    set(boardLoading, false);
    return;
  }
  set(boardLoading, true);
  set(boardProblem, null);
  const answer = await plugin.request("board.get", { projectId, release: read(release), refresh }, { timeoutMs: 60_000 }).catch(() => null);
  if (mine !== boardSequence) return;
  set(boardLoading, false);
  if (!answer) {
    set(boardProblem, { code: "failed", message: "The Slicemap plugin did not answer. Try again." });
    return;
  }
  if (!answer.ok) {
    set(board, null);
    set(boardProblem, answer.error);
    return;
  }
  set(boardProblem, null);
  set(board, answer.board);
  set(release, answer.board.release);
  const pick = read(mapPick);
  if (pick === answer.board.mapId || (pick && !answer.board.maps.some((map) => map.id === pick))) set(mapPick, null);
}

async function refreshAll(refresh = false): Promise<void> {
  const current = await refreshConnection(refresh);
  if (current?.connected) {
    await loadProjects();
    await loadBoard(refresh);
  } else {
    resetBoardChoices();
    set(projects, null);
    set(board, null);
  }
}

async function connect(): Promise<void> {
  set(actionProblem, null);
  set(busy, "connect");
  const answer = await plugin.request("connection.begin", undefined, { timeoutMs: 60_000 }).catch(() => null);
  set(busy, null);
  if (!answer || !answer.ok) {
    set(actionProblem, answer ? answer.error : { code: "failed", message: "The Slicemap plugin did not answer. Try again." });
    return;
  }
  set(signInUrl, answer.authorizeUrl);
  // Waiting starts now, not after the browser opens: the poll below keeps the worker (and its
  // loopback receiver) running while Orca asks to open the page and while the person signs in.
  update(connection, (current) => (current ? { ...current, pending: true, signInUrl: answer.authorizeUrl } : current));
  // Open while the press still counts; the link in the waiting state is the fallback.
  await shell.openExternal(answer.authorizeUrl).catch(() => undefined);
  await refreshConnection();
}

async function cancelSignIn(): Promise<void> {
  set(busy, "cancel");
  await plugin.request("connection.cancel").catch(() => null);
  set(busy, null);
  set(signInUrl, null);
  await refreshAll();
}

async function disconnect(): Promise<void> {
  set(actionProblem, null);
  set(busy, "disconnect");
  const answer = await plugin.request("connection.disconnect").catch(() => null);
  set(busy, null);
  set(moreOpen, false);
  if (answer && !answer.ok) set(actionProblem, answer.error);
  await refreshAll();
}

async function resetSignIn(): Promise<void> {
  set(actionProblem, null);
  set(busy, "disconnect");
  const answer = await plugin.request("connection.reset").catch(() => null);
  set(busy, null);
  if (answer && !answer.ok) set(actionProblem, answer.error);
  await refreshAll();
}

async function chooseProject(projectId: string): Promise<void> {
  const displayed = currentProjectId();
  set(selectedProject, projectId);
  set(choosing, false);
  set(linkChoice, "");
  if (projectId !== displayed) resetBoardChoices();
  await loadBoard();
}

async function linkProject(): Promise<void> {
  const projectId = currentProjectId();
  const [workspace, slug] = read(linkChoice).split("|");
  if (!projectId || !workspace || !slug) return;
  set(actionProblem, null);
  set(busy, "link");
  const answer = await plugin.request("projects.link", { projectId, link: { workspace, slug } }).catch(() => null);
  set(busy, null);
  if (!answer || !answer.ok) {
    set(actionProblem, answer ? answer.error : { code: "failed", message: "The Slicemap plugin did not answer. Try again." });
    return;
  }
  set(choosing, false);
  set(linkChoice, "");
  resetBoardChoices();
  await loadProjects();
  await loadBoard();
}

/** Variant A: the map is kept in the project's link; the board then reloads for it. */
async function chooseMapFor(projectId: string, mapId: string): Promise<void> {
  set(actionProblem, null);
  ++boardSequence; // Invalidate reads started before this choice, including during its save.
  resetBoardChoices();
  set(mapPick, mapId);
  set(busy, "map");
  const answer = await plugin.request("projects.map", { projectId, mapId }).catch(() => null);
  set(busy, null);
  if (!answer || !answer.ok) {
    set(mapPick, null);
    set(actionProblem, answer ? answer.error : { code: "failed", message: "The Slicemap plugin did not answer. Try again." });
    return;
  }
  await loadBoard();
}

async function chooseRelease(value: string): Promise<void> {
  set(release, value);
  closeStart();
  await loadBoard();
}

function openStart(story: StoryRow): void {
  if (read(starting)?.id !== story.id) set(pendingStart, null);
  set(starting, story);
  set(startProblem, null);
  set(started, null);
  const current = read(connection);
  if (current && !read(startAgent)) set(startAgent, current.defaultAgent);
}

async function start(skipSetup = false): Promise<void> {
  if (read(pendingStart) !== null) return;
  const story = read(starting);
  const projectId = currentProjectId();
  if (!story || !projectId || !storiesFor(projectId, read(projects)?.links[projectId])) return;
  const mine = ++startSequence;
  set(pendingStart, mine);
  set(startProblem, null);
  const answer = await plugin
    .request("story.start", { projectId, storyId: story.id, agent: read(startAgent), skipSetup }, { timeoutMs: 120_000 })
    .catch((cause: { code?: string }) => ({
      ok: false as const,
      // The worktree may already exist: never suggest starting again.
      error: cause?.code === "timeout"
        ? { code: "start_timeout" as const, message: "Orca is still creating the worktree. Check the sidebar before you start again." }
        : { code: "start_timeout" as const, message: "The Slicemap plugin did not answer. Check the sidebar for a new worktree before you start again." },
    }));
  if (read(pendingStart) !== mine) return;
  set(pendingStart, null);
  if (!answer.ok) {
    set(startProblem, answer.error);
    return;
  }
  set(starting, null);
  set(started, { number: story.number, name: answer.name, branch: answer.branch ?? null });
}

function runAction(action: ReturnType<typeof errorView>["action"]): void {
  if (action === "retry") void refreshAll(true);
  else if (action === "connect" || action === "change_workspaces") void connect();
  else if (action === "choose_project") set(choosing, true);
  else if (action === "start_without_setup") void start(true);
  else if (action === "disconnect") void disconnect();
  else if (action === "reset") void resetSignIn();
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on("slicemap.changed", () => void refreshAll()));
  // While a browser sign-in waits, ask now and then: it notices the callback and keeps the
  // worker (and its loopback receiver) running; Orca may stop an idle worker.
  const timer = setInterval(() => {
    if (read(connection)?.pending) void refreshAll();
  }, POLL_MS);
  ctx.subscriptions.push({ dispose: () => clearInterval(timer) });
  ctx.subscriptions.push(on("workspace.changed", () => void followFocus()));
  void refreshAll();
}

function errorCallout(problem: ErrorInfo, key: string, tone: "danger" | "warning" = "danger") {
  const view = errorView(problem);
  return (
    <Callout key={key} tone={tone} icon="warning">
      <Stack gap="xs">
        <Text size="sm">{view.message}</Text>
        {view.action ? (
          <Row>
            <Button size="sm" variant="outline" onPress={() => runAction(view.action)}>
              {view.actionLabel ?? ""}
            </Button>
          </Row>
        ) : null}
      </Stack>
    </Callout>
  );
}

function notConnected(current: ConnectionView) {
  const notice = noticeText(current.notice);
  const revoked: ErrorInfo | null = notice === "Slicemap access was revoked." ? { code: "revoked", message: notice } : null;
  const problem = read(actionProblem) ?? current.problem ?? revoked;
  const earlier: ErrorInfo | null = !problem && current.canDisconnect
    ? { code: "earlier_access", message: "Access from an earlier sign-in is still active in Slicemap." }
    : null;
  return (
    <Stack gap="md">
      {problem ? errorCallout(problem, "problem") : null}
      {earlier ? errorCallout(earlier, "earlier-access", "warning") : null}
      {notice && !problem ? (
        <Callout tone="warning" icon="info">
          <Text size="sm">{notice}</Text>
        </Callout>
      ) : null}
      <Heading level={2}>Slicemap</Heading>
      <Text>Your release next to the worktrees where agents work.</Text>
      <Row>
        <Button variant="solid" tone="accent" onPress={connect} disabled={read(busy) !== null || current.problem?.code === "secrets_unavailable" || current.problem?.code === "credentials_invalid"}>
          Connect Slicemap
        </Button>
      </Row>
      <Stack gap="xs">
        <Text muted size="sm">Sign in in the browser and choose workspaces. No keys to paste.</Text>
        <Text muted size="sm">{`Server: ${current.host}`}</Text>
        <Text muted size="xs">(change it in Settings &gt; Slicemap)</Text>
      </Stack>
    </Stack>
  );
}

function signingIn(current: ConnectionView) {
  const url = read(signInUrl) ?? current.signInUrl;
  return (
    <Stack gap="md">
      <Spinner label="Waiting for the browser..." />
      <Text>{`Finish signing in at ${current.host} and allow access.`}</Text>
      <Text muted size="sm">Keep this tab open until you finish in the browser.</Text>
      <Stack gap="xs">
        <Text muted size="sm">Browser did not open?</Text>
        {url ? <Link href={url}>Open the sign-in page</Link> : null}
      </Stack>
      <Row>
        <Button variant="outline" onPress={cancelSignIn} disabled={read(busy) === "cancel"}>
          Cancel
        </Button>
      </Row>
    </Stack>
  );
}

function accountRow(current: ConnectionView) {
  return (
    <Stack gap="xs">
      <Row justify="between" align="center">
        <Text size="sm" weight="medium" truncate>
          {workspacesLine(current.accountName, current.workspaces.length)}
        </Text>
        <IconButton icon="more" label="Account" size="sm" variant="ghost" onPress={() => set(moreOpen, !read(moreOpen))} />
      </Row>
      {read(moreOpen) ? (
        <Row gap="xs" wrap>
          <Button size="sm" variant="ghost" onPress={connect} disabled={read(busy) !== null}>
            Change workspaces
          </Button>
          <Button size="sm" variant="ghost" tone="danger" onPress={disconnect} disabled={read(busy) !== null}>
            Disconnect
          </Button>
        </Row>
      ) : null}
    </Stack>
  );
}

function chooser(view: ProjectsView, projectId: string) {
  const link = view.links[projectId];
  const options = view.slicemapProjects.map((p) => ({ value: `${p.workspace}|${p.slug}`, label: `${p.workspaceName} · ${p.name}` }));
  return (
    <Stack gap="sm">
      {!link?.slug ? (
        <Callout tone="neutral" icon="info">
          <Text size="sm">This project is not linked to a Slicemap map yet.</Text>
        </Callout>
      ) : null}
      {options.length > 0 ? (
        <Select
          label="Slicemap project"
          placeholder="Choose..."
          options={options}
          value={read(linkChoice)}
          onChange={(value) => set(linkChoice, value)}
        />
      ) : (
        <Text muted size="sm">Your workspaces have no projects yet. Create one in Slicemap first.</Text>
      )}
      <Row gap="xs">
        <Button onPress={linkProject} disabled={!read(linkChoice) || read(busy) === "link"}>
          Link
        </Button>
        {read(choosing) && link?.slug ? (
          <Button variant="ghost" onPress={() => { set(choosing, false); void loadBoard(); }}>
            Cancel
          </Button>
        ) : null}
      </Row>
      <Text muted size="sm">Or ask your agent to add .slicemap.json with sm-init.</Text>
    </Stack>
  );
}

function startRow(story: StoryRow, current: ConnectionView) {
  const problem = read(startProblem);
  return (
    <Box key={`start-${story.id}`} border radius="md" padding="sm">
      <Stack gap="sm">
        <Text size="sm" weight="semibold">{`Start ${story.number}`}</Text>
        <Row gap="sm" align="center">
          <Box shrink={false}>
            <Text muted size="sm">Branch</Text>
          </Box>
          <Text size="sm" truncate>{worktreeNameFor(story.number, story.title)}</Text>
        </Row>
        <Select
          label="Agent"
          options={current.agents.map((a) => ({ value: a.id, label: a.label }))}
          value={read(startAgent) || current.defaultAgent}
          onChange={(value) => set(startAgent, value)}
        />
        {problem ? errorCallout(problem, "start-problem") : null}
        {read(pendingStart) !== null ? (
          <Spinner label="Creating worktree..." />
        ) : (
          <Row gap="xs">
            {problem?.code === "agent_failed" || problem?.code === "start_timeout" ? null : (
              <Button key={`confirm-${story.id}`} variant="solid" tone="accent" onPress={() => start(false)}>Start</Button>
            )}
            <Button key={`cancel-${story.id}`} variant="ghost" onPress={closeStart}>Cancel</Button>
          </Row>
        )}
      </Stack>
    </Box>
  );
}

function storyRowView(story: StoryRow, current: ConnectionView) {
  const active = read(starting)?.id === story.id;
  return (
    <Stack key={story.id} gap="xs">
      <Row justify="between" align="center" gap="sm">
        <Text size="sm" truncate>{storyLine(story)}</Text>
        {active ? null : <IconButton icon="play" label={`Start ${story.number}`} size="xs" variant="ghost" onPress={() => openStart(story)} />}
      </Row>
      {active ? startRow(story, current) : null}
    </Stack>
  );
}

function boardView(view: ProjectsView, projectId: string, current: ConnectionView) {
  const link = view.links[projectId]!;
  const loaded = boardFor(projectId, link);
  const shown = storiesFor(projectId, link);
  const problem = read(boardProblem);
  const done = read(started);
  const open = shown ? openGroups(shown) : new Set<string>();
  const activeRelease = shown?.releases.find((r) => r.active)?.name ?? null;
  const inActive = !!shown && (activeRelease === null || shown.release === activeRelease);
  const next = inActive ? (shown?.next ?? null) : null;
  const nextActive = next && read(starting)?.id === next.story.id;
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Text size="sm">
          {`Project: ${loaded?.workspaceName ?? link.workspaceName ?? ""} · ${loaded?.projectName ?? link.projectName ?? link.slug ?? ""}`}
        </Text>
        <Row justify="end">
          <Button size="sm" variant="ghost" onPress={() => set(choosing, true)}>Change</Button>
        </Row>
      </Stack>
      {loaded && loaded.maps.length > 1 ? (
        <Select
          label="Map"
          options={loaded.maps.map((m) => ({ value: m.id, label: m.title }))}
          value={read(mapPick) ?? loaded.mapId ?? ""}
          disabled={read(busy) === "map"}
          onChange={(value) => void chooseMapFor(projectId, value)}
        />
      ) : null}
      {shown ? (
        <Row align="end" gap="xs">
          <Box grow>
            <Select
              label="Release"
              options={shown.releases.map((r) => ({ value: r.name, label: releaseLabel(r) }))}
              value={shown.release}
              onChange={(value) => void chooseRelease(value)}
            />
          </Box>
          <IconButton icon="refresh" label="Refresh" variant="ghost" onPress={() => void loadBoard(true)} disabled={read(boardLoading)} />
        </Row>
      ) : null}
      {problem ? errorCallout(problem, "board-problem") : null}
      {done ? (
        <Callout tone="success" icon="check">
          <Text size="sm">{`Started ${done.number} in ${done.name}${done.branch && done.branch !== done.name ? `, branch ${done.branch}` : ""}.`}</Text>
        </Callout>
      ) : null}
      {!shown && read(boardLoading) ? <Spinner label="Loading the release..." /> : null}
      {shown ? (
        <Stack gap="md">
          {next ? (
            <Card title="Next story">
              <Stack gap="xs">
                <Text weight="medium">{storyLine(next.story)}</Text>
                <Text muted size="sm">{nextMeta(next)}</Text>
                {nextActive ? (
                  startRow(next.story, current)
                ) : (
                  <Row justify="between" align="center" gap="sm">
                    <Button size="sm" icon="play" onPress={() => openStart(next.story)}>Start</Button>
                    {next.url ? <Link href={next.url}>Open in Slicemap</Link> : null}
                  </Row>
                )}
              </Stack>
            </Card>
          ) : inActive ? (
            <Text muted size="sm">No open story in the active release.</Text>
          ) : null}
          {shown.groups.length === 0 ? <Text muted size="sm">No stories in this release.</Text> : null}
          {shown.groups.map((group) => (
            <Collapsible key={`${shown.release}:${group.name}`} title={`${group.name} (${group.stories.length})`} defaultOpen={open.has(group.name)}>
              <Stack gap="xs">{group.stories.map((story) => storyRowView(story, current))}</Stack>
            </Collapsible>
          ))}
          <Text muted size="xs">
            {`Start opens a new worktree with ${agentLabel(current.defaultAgent)} on the sm-walk skill.`}
          </Text>
        </Stack>
      ) : null}
    </Stack>
  );
}

function connected(current: ConnectionView) {
  const view = read(projects);
  const projectId = currentProjectId();
  const problem = read(actionProblem) ?? current.problem;
  const notice = noticeText(current.notice);
  const link = view && projectId ? view.links[projectId] : null;
  const needsChooser = !link?.slug || !link.workspace || read(choosing);
  return (
    <Stack gap="md">
      {accountRow(current)}
      <Separator />
      {problem ? errorCallout(problem, "action-problem") : null}
      {notice && !problem ? (
        <Callout tone="warning" icon="info">
          <Text size="sm">{notice}</Text>
        </Callout>
      ) : null}
      {!view ? <Spinner label="Loading projects..." /> : null}
      {view && view.projects.length === 0 ? (
        <Text muted size="sm">Add a Git repository to Orca to link it to a Slicemap map.</Text>
      ) : null}
      {view && projectId ? (
        <Select
          label="Orca project"
          options={view.projects.map((p) => ({ value: p.id, label: p.name }))}
          value={projectId}
          onChange={(value) => void chooseProject(value)}
        />
      ) : null}
      {view && projectId && link?.problem ? errorCallout(link.problem, "link-problem") : null}
      {view && projectId ? (needsChooser ? chooser(view, projectId) : boardView(view, projectId, current)) : null}
    </Stack>
  );
}

export default function Panel() {
  const current = read(connection);
  const problem = read(connectionProblem);
  if (!current) {
    return problem ? (
      <Stack gap="md">{errorCallout({ ...problem, code: problem.code === "failed" ? "unreachable" : problem.code }, "connection-problem")}</Stack>
    ) : (
      <Spinner label="Loading Slicemap..." />
    );
  }
  if (current.pending) return signingIn(current);
  if (!current.connected) return notConnected(current);
  return connected(current);
}

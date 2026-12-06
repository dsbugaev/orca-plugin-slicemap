// Pure helpers for the panel: what to show for a board, a story and an error.
import { BACKLOG, type BoardView, type ErrorInfo, type StageGroup, type StoryRow } from "./protocol.ts";

export type ErrorAction = "retry" | "connect" | "change_workspaces" | "choose_project" | "start_without_setup" | "disconnect" | "reset";

/** The approved texts of mockup 6.6 and the one action each error offers. */
export function errorView(problem: ErrorInfo): { message: string; action: ErrorAction | null; actionLabel: string | null } {
  switch (problem.code) {
    case "unreachable":
      return { message: "Slicemap did not answer. Check the connection.", action: "retry", actionLabel: "Retry" };
    case "revoked":
      return { message: "Slicemap access was revoked.", action: "connect", actionLabel: "Connect again" };
    case "not_connected":
      return { message: problem.message, action: "connect", actionLabel: "Connect Slicemap" };
    case "workspace_unavailable":
      return {
        message: problem.workspace ? `Workspace "${problem.workspace}" is no longer available.` : problem.message,
        action: "change_workspaces",
        actionLabel: "Change workspaces",
      };
    case "file_other_server":
    case "project_ambiguous":
    case "project_not_found":
      return { message: problem.message, action: "choose_project", actionLabel: "Choose project" };
    case "earlier_access":
    case "disconnect_required":
      return { message: problem.message, action: "disconnect", actionLabel: "Disconnect" };
    case "credentials_invalid":
      return { message: problem.message, action: "reset", actionLabel: "Reset sign-in" };
    case "setup_decision":
      return { message: problem.message, action: "start_without_setup", actionLabel: "Start without setup script" };
    default:
      return { message: problem.message, action: null, actionLabel: null };
  }
}

/** oauth.ts keeps the last sign-in outcome as a sentence; the panel shows the approved wording. */
export function noticeText(notice: string | null): string | null {
  if (!notice) return null;
  if (/cancelled or refused/i.test(notice)) return "Sign-in was cancelled. Your previous connection was kept.";
  if (/revoked/i.test(notice)) return "Slicemap access was revoked.";
  return notice;
}

/** Stages up to the next story's stage start open; later and done stages start closed. */
export function openGroups(board: BoardView): Set<string> {
  const nextStatus = board.next?.story.status ?? null;
  const index = nextStatus ? board.groups.findIndex((g) => g.name === nextStatus) : -1;
  const open = new Set<string>();
  board.groups.forEach((group: StageGroup, i) => {
    if (group.done) return;
    if (index < 0 || i <= index || group.name === "No status") open.add(group.name);
  });
  return open;
}

export function releaseLabel(release: { name: string; active: boolean }): string {
  if (release.name === BACKLOG) return "Backlog";
  return release.active ? `${release.name} (active)` : release.name;
}

/** "In Development · AC 2/3 · ~45 min" */
export function nextMeta(next: NonNullable<BoardView["next"]>): string {
  const parts = [next.story.status ?? "No status"];
  if (next.criteriaTotal > 0) parts.push(`AC ${next.criteriaDone}/${next.criteriaTotal}`);
  if (next.story.estimateMinutes !== null) parts.push(`~${next.story.estimateMinutes} min`);
  return parts.join(" · ");
}

export function storyLine(story: Pick<StoryRow, "number" | "title">): string {
  return `${story.number}  ${story.title}`;
}

export function workspacesLine(accountName: string | null, count: number): string {
  return `${accountName ?? "Slicemap"} · ${count} ${count === 1 ? "workspace" : "workspaces"}`;
}

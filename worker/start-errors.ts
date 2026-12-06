// What a refused workspace.create means for the person. Orca tells cases apart only by text,
// so the exact strings of Orca 1.4.273 (src/main/plugins/workers/host-api/
// plugin-host-workspace-create-bindings.ts) are pinned in tests/start-errors.test.ts.
import type { ErrorInfo } from "../src/protocol.ts";

const SETUP_DECISION = /setup script needs a decision/i;
const CREATED = /;\s*the workspace was created:.*$/i;

function clean(text: string): string {
  return text.trim().replace(/\.$/, "").slice(0, 300);
}

export function createFailure(reason: string): ErrorInfo {
  if (SETUP_DECISION.test(reason)) {
    return { code: "setup_decision", message: "This project's setup script needs a decision before Orca can create the worktree.", reason };
  }
  if (CREATED.test(reason)) {
    // The worktree exists; starting again would create a second one.
    return { code: "agent_failed", message: `Orca created the worktree, but the agent did not start: ${clean(reason.replace(CREATED, ""))}.`, reason };
  }
  return { code: "create_failed", message: `Orca could not create the worktree: ${clean(reason)}.`, reason };
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { createFailure } from "../worker/start-errors.ts";

// Exact texts of Orca 1.4.273, plugin-host-workspace-create-bindings.ts. If Orca rewords them,
// this test fails instead of the panel silently losing "Start without setup script".
const ORCA_SETUP_DECISION = "this project's setup script needs a decision; pass setup: 'skip' or create it in Orca";
const ORCA_CREATED_SUFFIX = "; the workspace was created: identity:wt2:local:0f1e";

test("Orca's setup-decision refusal offers a start without the setup script", () => {
  assert.equal(createFailure(ORCA_SETUP_DECISION).code, "setup_decision");
});

test("an agent that fails after the worktree exists is not reported as a failed create", () => {
  const failure = createFailure(`agent launch failed: claude is not installed${ORCA_CREATED_SUFFIX}`);
  assert.equal(failure.code, "agent_failed");
  assert.equal(failure.message, "Orca created the worktree, but the agent did not start: agent launch failed: claude is not installed.");
  assert.doesNotMatch(failure.message, /identity:/);
});

test("any other refusal names Orca's reason", () => {
  const failure = createFailure("disk full.");
  assert.equal(failure.code, "create_failed");
  assert.equal(failure.message, "Orca could not create the worktree: disk full.");
});

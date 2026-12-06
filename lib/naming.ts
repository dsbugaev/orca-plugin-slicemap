// Worktree names for stories. Shared by the panel (to show the branch before Start) and the
// worker (to create it). Orca turns the name into the branch as is, adding a prefix only when
// its settings set one, so the story number stays its own segment: `club-5-class-list`.

const MAX_SLUG = 32;

/** "CLUB-5", "Class list with attendance" -> "club-5-class-list-with-attendance". */
export function worktreeNameFor(number: string, title: string): string {
  const head = number.trim().toLowerCase();
  const words = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  let slug = "";
  for (const word of words) {
    const next = slug ? `${slug}-${word}` : word;
    if (next.length > MAX_SLUG) break;
    slug = next;
  }
  if (!slug && words[0]) slug = words[0].slice(0, MAX_SLUG);
  if (!slug) return head;
  // "sm-7-7-days" would read as story 7-7; "_" ends the number for storyNumberFromBranch.
  return /^[0-9]/.test(slug) ? `${head}_${slug}` : `${head}-${slug}`;
}

/** Agents the Start row offers; ids are the ones Orca's workspace.create accepts. */
export const AGENTS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "gemini", label: "Gemini CLI" },
  { id: "opencode", label: "OpenCode" },
  { id: "cursor", label: "Cursor" },
  { id: "copilot", label: "GitHub Copilot" },
  { id: "kimi", label: "Kimi" },
  { id: "grok", label: "Grok" },
  { id: "qwen-code", label: "Qwen Code" },
  { id: "droid", label: "Droid" },
];

export const DEFAULT_AGENT = "claude";

export function agentLabel(id: string): string {
  return AGENTS.find((agent) => agent.id === id)?.label ?? id;
}

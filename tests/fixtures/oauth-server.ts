// From dsbugaev/bb-plugin-slicemap v0.3.3 (commit 8c14000), tests/fixtures/oauth-server.ts.
// Orca changes: a metadataDelay control, to hold a sign-in mid-way in tests, and RFC 9207
// controls: declareIss announces the `iss` parameter, issParameter sets it ("issuer" = this server);
// the board form of slicemap_flow_state (one map, all its stories) and a secondMap control: a
// second map in the project, with or without an active release in the first one.

import { createServer } from "node:http";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";

// Test-only issuer. Nothing in these fixtures reads bb or user credentials.
export async function oauthFixture() {
  let base = "";
  let sequence = 0;
  const clients = new Map<string, string[]>();
  const accountNameClients = new Set<string>();
  const registrations: Array<Record<string, unknown>> = [];
  const codes = new Map<string, { clientId: string; redirect: string; challenge: string; workspaces: string[]; used: boolean }>();
  const grants = new Map<number, { revoked: boolean; workspaces: string[] }>();
  const access = new Map<string, number>();
  const expiredAccess = new Set<string>();
  const refresh = new Map<string, { grant: number; used: boolean }>();
  const calls: Array<{ tool: string; params: Record<string, unknown> }> = [];
  const controls = {
    failRegistration: false, badMetadata: false, badTokens: false, rejectCode: false,
    rejectRefresh: false, loseRefreshResponse: false, expireAccess: false, forbid: false,
    failRevoke: false, revokeAll: false, tokenDelay: 0, metadataDelay: 0, sameProjectSlug: false,
    declareIss: false, issParameter: null as null | string | string[],
    accountName: undefined as unknown, refreshAccountName: undefined as unknown,
    availableWorkspaces: ["alpha", "beta"],
    navigator: "ready" as "ready" | "unsupported" | "wrong-focus" | "read-only",
    beforeFlow: null as (() => Promise<void>) | null,
    secondMap: null as null | { firstActive: boolean },
  };
  const counts = { registrations: 0, exchanges: 0, refreshes: 0, revocations: 0 };
  const allWorkspaces = () => [
    { slug: "alpha", name: "My workspace", role: "owner", projects: [{ slug: "project-a", name: "Project A" }] },
    { slug: "beta", name: "Юайти", role: "member", projects: [{ slug: controls.sameProjectSlug ? "project-a" : "project-b", name: "Project B" }] },
  ];
  function pair(grant: number) {
    const n = ++sequence;
    const a = `sm_oat_fixture_${n}`;
    const r = `sm_ort_fixture_${n}`;
    access.set(a, grant);
    refresh.set(r, { grant, used: false });
    return { access_token: a, refresh_token: r, expires_in: 3600, token_type: "Bearer", scope: "mcp" };
  }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, base);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const text = Buffer.concat(chunks).toString();
    const send = (status: number, value: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    const error = (code: string, status = 400) => send(status, { error: code });
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      if (controls.metadataDelay) await new Promise((resolve) => setTimeout(resolve, controls.metadataDelay));
      return send(200, { issuer: base, authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: controls.badMetadata ? "https://untrusted.invalid/token" : `${base}/api/oauth/token`, registration_endpoint: `${base}/api/oauth/register`, revocation_endpoint: `${base}/api/oauth/revoke`, code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], ...(controls.declareIss ? { authorization_response_iss_parameter_supported: true } : {}) });
    }
    if (url.pathname === "/api/oauth/register") {
      counts.registrations++;
      if (controls.failRegistration) return error("invalid_redirect_uri");
      const body = JSON.parse(text);
      registrations.push(body);
      if (body.token_endpoint_auth_method !== "none" || !body.redirect_uris.every((s: string) => ["127.0.0.1", "localhost"].includes(new URL(s).hostname))) return error("invalid_redirect_uri");
      const id = `fixture_client_${clients.size + 1}`;
      clients.set(id, body.redirect_uris);
      if (body.slicemap_account_name === true) accountNameClients.add(id);
      return send(201, { client_id: id });
    }
    if (url.pathname === "/oauth/authorize") {
      const q = url.searchParams;
      if (!clients.get(q.get("client_id")!)?.includes(q.get("redirect_uri")!) || q.get("code_challenge_method") !== "S256" || q.get("resource") !== `${base}/api/mcp`) return error("invalid_request");
      const back = new URL(q.get("redirect_uri")!);
      back.searchParams.set("state", q.get("state")!);
      for (const value of ([] as string[]).concat(controls.issParameter ?? [])) back.searchParams.append("iss", value === "issuer" ? base : value);
      if (q.get("decision") === "deny") back.searchParams.set("error", "access_denied");
      else {
        const code = `fixture_code_${++sequence}`;
        codes.set(code, { clientId: q.get("client_id")!, redirect: q.get("redirect_uri")!, challenge: q.get("code_challenge")!, workspaces: q.getAll("workspace").length ? q.getAll("workspace") : ["alpha", "beta"], used: false });
        back.searchParams.set("code", code);
      }
      res.writeHead(302, { location: back.href });
      res.end();
      return;
    }
    if (url.pathname === "/api/oauth/token") {
      const body = new URLSearchParams(text);
      if (controls.tokenDelay) await new Promise((resolve) => setTimeout(resolve, controls.tokenDelay));
      if (body.get("grant_type") === "authorization_code") {
        counts.exchanges++;
        const code = codes.get(body.get("code")!);
        const verifier = body.get("code_verifier") ?? "";
        if (controls.rejectCode || !code || code.used || code.clientId !== body.get("client_id") || code.redirect !== body.get("redirect_uri") || createHash("sha256").update(verifier).digest("base64url") !== code.challenge) return error("invalid_grant");
        code.used = true;
        const grant = ++sequence;
        grants.set(grant, { revoked: false, workspaces: code.workspaces });
        const result: Record<string, unknown> = pair(grant);
        if (accountNameClients.has(code.clientId) && controls.accountName !== undefined) result.slicemap_account_name = controls.accountName;
        // These are deliberate distractions: the client must not infer the
        // display name from an email or from the available workspaces.
        result.email = "fixture-account@example.test";
        return send(200, controls.badTokens ? { access_token: "bad" } : result);
      }
      if (body.get("grant_type") === "refresh_token") {
        counts.refreshes++;
        const token = refresh.get(body.get("refresh_token")!);
        if (!token || token.used || controls.rejectRefresh || grants.get(token.grant)?.revoked) {
          if (token) grants.get(token.grant)!.revoked = true;
          return error("invalid_grant");
        }
        token.used = true;
        const result: Record<string, unknown> = pair(token.grant);
        if (controls.refreshAccountName !== undefined) result.slicemap_account_name = controls.refreshAccountName;
        if (controls.loseRefreshResponse) { req.socket.destroy(); return; }
        return send(200, result);
      }
      return error("unsupported_grant_type");
    }
    if (url.pathname === "/api/oauth/revoke") {
      counts.revocations++;
      if (controls.failRevoke) return error("server_error", 503);
      const body = new URLSearchParams(text);
      const token = refresh.get(body.get("token")!);
      if (token) grants.get(token.grant)!.revoked = true;
      return send(200, {});
    }
    if (url.pathname === "/api/agent/rpc") {
      const presented = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
      const id = access.get(presented);
      const grant = id === undefined ? null : grants.get(id);
      if (!grant || grant.revoked || controls.revokeAll || controls.expireAccess || expiredAccess.has(presented)) return send(401, { error: { code: "unauthorized" } });
      if (controls.forbid) return send(403, { error: { code: "forbidden" } });
      const { tool, params } = JSON.parse(text);
      calls.push({ tool, params });
      const available = allWorkspaces().filter((w) => grant.workspaces.includes(w.slug) && controls.availableWorkspaces.includes(w.slug));
      const multiple = grant.workspaces.length > 1;
      const ws = params.workspace ? available.find((w) => w.slug === params.workspace) : !multiple ? available[0] : null;
      const answer = (value: unknown) => send(200, { result: { content: [{ type: "text", text: JSON.stringify(value) }] } });
      if (tool === "slicemap_workspace_overview" || tool === "slicemap_list_projects") {
        // Mirror the real single-workspace handler, including its extra fields.
        const overview = (space: typeof available[number]) => ({
          workspace: { id: `workspace-${space.slug}`, name: space.name, slug: space.slug, description: null, created_at: "2026-01-01T00:00:00Z" },
          membersCount: 1,
          projects: space.projects.map((project) => ({ ...project, description: null, icon: null, updatedAt: "2026-01-01T00:00:00Z" })),
          stats: { projectsTotal: space.projects.length, storiesTotal: 1, lastActivityAt: "2026-01-01T00:00:00Z" },
        });
        // Aggregation follows the original grant, even if membership is lost
        // and only one of its workspaces remains available.
        if (!params.workspace && multiple) return answer({ workspaces: available.map((space) => ({ ...overview(space), slug: space.slug, name: space.name, role: space.role })) });
        if (!ws) return send(403, { error: { code: "not_allowed" } });
        return answer(overview(ws));
      }
      if (!ws) return send(400, { error: { code: "workspace_required" } });
      const story = { id: `story-${ws.slug}`, number: ws.slug === "alpha" ? "AA-1" : "BB-1", title: `Story ${ws.name}`, status: "Ready", done: false, storyMapId: `map-${ws.slug}`, release: "Now", criteria: [{ id: "00000000-0000-4000-8000-000000000001", text: "It works", done: false }], notes: [{ id: "note-1", title: "Note" }] };
      // The second map, when controls.secondMap asks for one: its own story, release and stage.
      const other = { id: `story2-${ws.slug}`, number: ws.slug === "alpha" ? "AA-2" : "BB-2", title: `Second map story ${ws.name}`, status: "In Development", done: false, storyMapId: `map2-${ws.slug}`, release: "Later", criteria: [{ id: "00000000-0000-4000-8000-000000000002", text: "It also works", done: true }, { id: "00000000-0000-4000-8000-000000000003", text: "And more", done: false }], notes: [] };
      const maps = [
        { id: story.storyMapId, title: "Main map", releaseId: `release-${ws.slug}-now`, story, active: controls.secondMap?.firstActive ?? true, stage: "Ready", phase: "ready" },
        ...(controls.secondMap ? [{ id: other.storyMapId, title: "Second map", releaseId: `release-${ws.slug}-later`, story: other, active: true, stage: "In Development", phase: "inProgress" }] : []),
      ];
      if (tool === "slicemap_flow_state") {
        await controls.beforeFlow?.();
        if (controls.navigator === "unsupported") return send(400, { error: { code: "unknown_tool" } });
        if (params.storyId === undefined) {
          // The plugin's board: one map of the project and, with reconciliation "map", every story on it.
          if (params.projectSlug !== ws.projects[0]!.slug) return send(404, { error: { code: "not_found" } });
          const map = params.storyMapId ? maps.find((m) => m.id === params.storyMapId) : maps.length === 1 ? maps[0] : undefined;
          const scope = { workspace: ws.slug, projectSlug: params.projectSlug, canWrite: true };
          if (params.storyMapId && !map) return send(404, { error: { code: "not_found" } });
          if (!map) return answer({ scope: { ...scope, kind: "project", storyMapId: null }, activeRelease: null, focusStory: null, next: { action: "choose_map" }, choices: maps.map((m) => ({ id: m.id, label: m.title })) });
          const row = { id: map.story.id, number: map.story.number, title: map.story.title, releaseId: map.releaseId, stage: map.stage, phase: map.phase };
          return answer({
            scope: { ...scope, kind: "map", storyMapId: map.id, mapTitle: map.title },
            activeRelease: map.active ? { id: map.releaseId, name: map.story.release } : null,
            focusStory: map.active ? { ...row, hasCriteria: true } : null,
            reconciliation: { scope: params.reconciliation === "map" ? "map" : "release", stories: [row] },
            next: { action: "walk_story" },
          });
        }
        const target = { workspace: ws.slug, projectSlug: ws.projects[0]!.slug, storyMapId: story.storyMapId, storyId: story.id };
        if (Object.entries(target).some(([key, value]) => params[key] !== value)) return send(404, { error: { code: "not_found" } });
        return answer({
          scope: { kind: "story", workspace: target.workspace, projectSlug: target.projectSlug, storyMapId: target.storyMapId, canWrite: controls.navigator !== "read-only" },
          focusStory: { id: controls.navigator === "wrong-focus" ? "another-story" : story.id },
          next: { action: "refine_story", skill: "sm-grill", target, requiresOwnerChoice: false },
        });
      }
      if (tool === "slicemap_search_stories") return answer({ stories: [story] });
      if (tool === "slicemap_get_story") {
        const found = maps.find((m) => m.story.id === params.storyId || m.story.number === params.storyId)?.story;
        return found ? answer({ story: found }) : send(404, { error: { code: "not_found" } });
      }
      if (tool === "slicemap_next_story") return answer({ story, activeRelease: "Now" });
      // Like the real door: the next story carries no estimate, the board snapshot does.
      // Like the real door it merges the project's maps: epics and releases name no map.
      if (tool === "slicemap_board_snapshot") return answer({
        maps: maps.map((m) => ({ id: m.id, title: m.title })),
        releases: maps.map((m, position) => ({ name: m.story.release, position })),
        statuses: [{ name: "Ready" }, { name: "In Development" }],
        epics: maps.map((m) => ({ title: `Epic of ${m.title}`, stories: [{ ...m.story, estimate: { minutes: m.story === story ? 45 : 90, min: 30, max: 70 } }] })),
      });
      if (tool === "slicemap_toggle_ac_done") return answer({ ok: true });
      return send(400, { error: { code: "unknown_tool" } });
    }
    error("not_found", 404);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base, counts, controls, calls, server, registrations,
    expireAllAccess() { for (const token of access.keys()) expiredAccess.add(token); },
    async authorize(authorizeUrl: string, options: { deny?: boolean; workspaces?: string[] } = {}) {
      const url = new URL(authorizeUrl);
      if (options.deny) url.searchParams.set("decision", "deny");
      for (const workspace of options.workspaces ?? []) url.searchParams.append("workspace", workspace);
      const response = await fetch(url, { redirect: "manual" });
      if (response.status !== 302) throw new Error("Fixture authorization failed");
      return new URL(response.headers.get("location")!);
    },
    async close() { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); },
  };
}

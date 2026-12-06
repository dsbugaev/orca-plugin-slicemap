// `orca plugin check` renders the panel once per scenario; `orca plugin shot . --scenario <name>`
// draws one. Each scenario answers the panel's requests with sample data, so no network or
// sign-in is needed. Names follow the approved mockup sections. setup_decision sits behind a
// press in the Start row, so src/panel.test.tsx covers it instead.
import { defineCheck } from "orca/testing";
import { ambiguousProjects, coachAppBoard, connected, disconnected, linkedProjects, lostWorkspaceProjects, signingIn, sportsClubBoard, twoMapsBoard, unlinkedProjects } from "./fixtures.ts";

const ok = <T extends object>(value: T) => ({ ok: true as const, ...value });

export default defineCheck({
  "not-connected": {
    requests: { "connection.get": ok({ connection: disconnected }) },
  },
  "signing-in": {
    requests: { "connection.get": ok({ connection: signingIn }) },
  },
  "choose-project": {
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({ view: unlinkedProjects }),
    },
  },
  release: {
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({ view: linkedProjects }),
      "board.get": ok({ board: sportsClubBoard }),
    },
  },
  "release-two-maps": {
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({ view: linkedProjects }),
      "board.get": ok({ board: twoMapsBoard }),
    },
  },
  "release-second-map": {
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({ view: linkedProjects }),
      "board.get": ok({ board: coachAppBoard }),
    },
  },
  "error-unreachable": {
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({ view: linkedProjects }),
      "board.get": { ok: false, error: { code: "unreachable", message: "Slicemap did not answer. Check the connection." } },
    },
  },
  "error-revoked": {
    requests: {
      "connection.get": ok({ connection: { ...disconnected, notice: "Slicemap access was revoked. Connect again." } }),
    },
  },
  "error-other-server": {
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({
        view: {
          ...unlinkedProjects,
          links: {
            ...unlinkedProjects.links,
            "p-site": {
              ...unlinkedProjects.links["p-site"]!,
              problem: { code: "file_other_server" as const, message: ".slicemap.json points to https://other.host. The plugin uses https://app.slicemap.dev.", url: "https://other.host" },
            },
          },
        },
      }),
    },
  },
  "error-workspace-unavailable": {
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({ view: lostWorkspaceProjects }),
    },
  },
  "error-project-ambiguous": {
    requests: {
      "connection.get": ok({ connection: connected }),
      "projects.get": ok({ view: ambiguousProjects }),
    },
  },
  "error-unsupported-server": {
    requests: {
      "connection.get": ok({ connection: { ...disconnected, problem: { code: "unsupported_server" as const, message: "This server does not support browser sign-in for apps." } } }),
    },
  },
  "error-secrets-unavailable": {
    requests: {
      "connection.get": ok({ connection: { ...disconnected, problem: { code: "secrets_unavailable" as const, message: "Secrets storage is unavailable on this system, so the plugin cannot keep your sign-in." } } }),
    },
  },
  "error-credentials-invalid": {
    requests: {
      "connection.get": ok({ connection: { ...disconnected, problem: { code: "credentials_invalid" as const, message: "The saved Slicemap sign-in can't be read. Reset it and connect again; earlier access stays in Slicemap under Profile > Connected apps until you remove it there." } } }),
    },
  },
  "earlier-access": {
    requests: { "connection.get": ok({ connection: { ...disconnected, canDisconnect: true } }) },
  },
  "connected-notice": {
    requests: {
      "connection.get": ok({ connection: { ...connected, notice: "Sign-in was cancelled or refused. Your previous connection was kept." } }),
      "projects.get": ok({ view: linkedProjects }),
      "board.get": ok({ board: sportsClubBoard }),
    },
  },
});

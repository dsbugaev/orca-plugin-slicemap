# Slicemap for Orca

An [Orca](https://orca.dev) plugin for [Slicemap](https://slicemap.dev): your release in Orca's sidebar, and a Start button that opens a fresh worktree with your coding agent on a story.

[Slicemap](https://slicemap.dev) is a product map for building with a coding agent. The agent plans stories with acceptance criteria, takes the next one and closes it once every criterion is checked. This plugin puts that map next to the worktrees where your agents work.

## What you get

- **The release in the sidebar.** Stories of the active release grouped by stage, the next story with its acceptance criteria and estimate (work already in progress comes first, then the next open story; stories awaiting acceptance last), and other releases with stories and the backlog one pick away.
- **One map at a time.** When a Slicemap project has several maps, a **Map** choice appears under the project. It starts on the map `.slicemap.json` names in `mapTitle`, otherwise on the map with an active release, otherwise on the first one; the plugin remembers what you pick for that Orca project. The board, the next story and Open in Slicemap all follow the chosen map.
- **Start.** Next to each story. A short row shows the branch it will create and lets you pick the agent; Start creates a worktree whose branch names the story (`club-5-class-list-with-attendance`, after your branch prefix if you set one in Orca; the message after Start includes the actual branch when Orca can read it) and starts the agent there with a prompt that loads Slicemap's `sm-walk` workflow for that story.
- **Browser sign-in.** Connect Slicemap opens the sign-in page in your browser; you choose the workspaces the plugin may see. No keys to copy or paste. Disconnect revokes the access in Slicemap.
- **Your repository, linked once.** The plugin reads `.slicemap.json` (what Slicemap's `sm-init` workflow writes in the repository root) or remembers the Slicemap project you pick for an Orca project.

## Get started

1. Create an account at [app.slicemap.dev](https://app.slicemap.dev). The beta is free.
2. Install the plugin (below) and open the **Slicemap** tab in Orca's right sidebar.
3. Press **Connect Slicemap**, sign in in the browser and allow access to your workspaces.
4. Choose the Orca project and the Slicemap project it belongs to, or let your agent add `.slicemap.json` with `sm-init`.
5. Connect the agents you start from Orca (Claude Code, Codex and others) to Slicemap, so they can read and update stories: [Connect your agent](https://slicemap.dev/docs/connect/). The plugin's own sign-in is not shared with agents.

## Install

From Orca's community catalog: open [the plugin page](https://orca.dev/plugins/dsbugaev.slicemap?catalog=community), or run

```sh
orca plugin install dsbugaev.slicemap --catalog community
```

A specific release from GitHub:

```sh
orca plugin install dsbugaev/orca-plugin-slicemap@v0.1.0
```

Orca asks you to approve the access listed below before the plugin runs.

## Access it asks for, and why

| Access | Why |
| --- | --- |
| Run its own code in a separate Node.js process, with your user account's access to this machine (not a sandbox) | Sign-in, calls to Slicemap and the local sign-in callback run in the plugin's worker; panels in Orca have no network. Like any program you run, the worker could read your files and use the network. This one reads only `.slicemap.json` in your local repositories and connects only to your Slicemap server. Orca labels such plugins Full access. |
| Store and read secrets in its own encrypted file | Keeps the Slicemap access and refresh tokens. Orca encrypts them with your system's key store (Keychain on macOS). |
| Store data in its own storage folder | Remembers which Slicemap project you linked to an Orca project. |
| Read and change its own settings | The server address, the default agent and the Start prompt. |
| Read your projects and workspaces | Lists your Git projects, finds the one in focus and reads `.slicemap.json` in local repositories. |
| Create workspaces | Start creates the worktree for a story. A project's setup script runs as its Orca settings say. |
| Start agents in your workspaces | Start launches the agent you picked in the new worktree. |

## Privacy and security

- The worker runs with your user account's access, like any program you start. It connects only to the Slicemap server in its settings (`https://app.slicemap.dev` by default), reads only `.slicemap.json` in local Orca projects and sends no analytics.
- Tokens never leave the plugin's worker: they are not in settings, storage or the panel. Refresh tokens rotate and a lost rotation is never replayed.
- When a token refresh surely never reached Slicemap (no network or DNS yet, say right after the Mac wakes up, a refused connection, a connect timeout, or a TLS failure before the request), you stay connected: the plugin tries again after 2 and 5 seconds, and then on the next action. When the request may have reached the server (a timeout after sending, a dropped connection, any answer from the server), you are asked to connect again, because that refresh token may already be spent.
- Sign-in uses OAuth 2.1 with dynamic client registration and PKCE S256. While a sign-in waits, the worker listens on `http://127.0.0.1:47613/slicemap/callback` (another free port if that one is busy) and stops listening once the sign-in ends (signed in, refused, cancelled or failed) or after 10 minutes. The browser's answer must carry the server's `iss` (RFC 9207) when the server announces it.
- Error messages are fixed sentences; text from the server is never shown.
- The plugin log (`orca plugin logs`) records when the sign-in listener starts and stops and the outcome of each token refresh: ok, or what failed (not sent, a timeout, a lost connection, or the server's HTTP status with a standard OAuth error name) and whether the session was kept or closed. It never holds a token, an authorization code or a sign-in state.

## Settings

Orca's **Settings → Plugins → Slicemap**:

- **Slicemap server**: change only for a self-hosted Slicemap; disconnect first. HTTPS, or HTTP on localhost. The server must support browser sign-in for apps (OAuth 2.1 with dynamic client registration and PKCE S256).
- **Agent for new worktrees**: the agent Start offers first.
- **Start prompt**: sent to the agent in the new worktree; `{number}`, `{title}` and `{workspace}` are filled in.

## Known limits

- With several maps in a project, a release of the chosen map shows up in the **Release** list once a story of that map is in it, or when it is the map's active release. An empty release that is not active stays out of the list until it gets a story. (Slicemap's board snapshot merges the maps of a project, so the plugin learns a map's releases from its stories.)
- Start opens the story with the `sm-walk` workflow whatever its stage; change the Start prompt in Settings if you want another one.

## Requirements

- The Orca desktop app, 1.4.273 or newer. Sign-in opens your browser, so it needs the desktop app rather than a browser client.
- A Slicemap account.
- An OS key store for Orca's plugin secrets (on Linux, a Secret Service such as GNOME Keyring).

## Develop

```sh
npm ci
orca plugin types .             # writes .orca/types, which tsconfig.json extends
npx tsc -p .                    # types (no output files)
orca plugin test . --json       # tests (node:test with Orca's test kit)
orca plugin check . --json      # renders every panel scenario in src/panel.check.ts
orca plugin validate . --json   # the manifest as Orca loads it
orca plugin dev load .          # load into Orca; asks you to approve its access
```

`orca plugin inspect` refuses the symlinks in `node_modules/.bin`; inspect a clean copy of the commit instead: `git archive HEAD | tar -x -C /tmp/slicemap-head && orca plugin inspect /tmp/slicemap-head --json`.

There is no build step: Orca loads `worker/main.ts` and `src/panel.tsx` as written. zod is vendored into `lib/vendor/zod.mjs` because plugins load without a bundler; `npm run vendor:zod` rebuilds it. `sh scripts/render-cover.sh` renders `assets/cover.png` and `sh scripts/render-screenshots.sh <dir>` renders `assets/screenshots/` from panel shots of the check scenarios (`orca plugin shot . --scenario release --theme light --width 340`, taken while Orca's window is hidden).

`lib/oauth.ts`, `lib/refs.ts` and their tests come from [bb-plugin-slicemap](https://github.com/dsbugaev/bb-plugin-slicemap) v0.3.3; each file notes what changed.

## License

MIT. zod is MIT-licensed; see `lib/vendor/zod.LICENSE`.

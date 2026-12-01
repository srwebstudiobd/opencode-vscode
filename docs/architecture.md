# Architecture

How the pieces in this repository fit together. For setup, checks and release steps see
[DEVELOPMENT.md](DEVELOPMENT.md) and [PUBLISHING.md](PUBLISHING.md); for the workspace layout see
[monorepo.md](monorepo.md).

The project ships the VS Code extension and the OpenCode Voice companion for an [OpenCode](https://opencode.ai) V2 server.

The OpenCode server owns sessions, models, providers, MCP servers, skills, agents, permissions and all
configuration. The extension is a view onto that state and a way to send it commands.

## Principles

1. **OpenCode owns its configuration.** The extension never writes it. The commands that touch OpenCode
   config open the file in an editor for the user to edit; they never save changes themselves.
2. **The extension never stops or restarts the OpenCode service.** Closing VS Code or a terminal window
   must not affect a running session. If no service is running, the extension may ask OpenCode to start
   its own detached shared service; it never starts a child process tied to the client.
3. **No session is deleted without an explicit, confirmed user action.** Events, timers, cleanup and
   startup never delete, archive or rename anything. Delete exists in the UI behind a modal confirmation,
   and it deletes on the server for every client, including the session's workers.
4. **Reconnect means re-reading state.** Nothing that the server already holds is cached across a
   reconnect. The event stream carries deltas; the client resynchronises when the stream reopens.

## Packages and boundaries

| Package | Contents | May import |
| --- | --- | --- |
| `packages/core` (`@occ/core`) | API/state layer on `@opencode/client`, transcript reducer, forms, notifications, session/model/command logic, `Controller` | `@opencode/client` root entry only. No `vscode`, no `node:*`. |
| `packages/ui` (`@occ/ui`) | Svelte 5 components and the `HostBridge` interface | `@occ/core`. No `vscode`, no `node:*`. |
| `apps/vscode` | Extension host, webview entry and the VS Code bridge, OpenCode Voice companion | everything, including `@opencode/client/service` |

The UI talks to its platform only through `HostBridge`: opening files and diffs, showing a terminal,
opening external links, notifications, storage and host requests. `apps/vscode/src/webview/` implements
it for VS Code. `test/unit/boundaries.test.ts` enforces the import rules on every test run: `core` and
`ui` may not import `vscode` or Node built-ins, `core` may not import another workspace package, and `ui`
may import only `@occ/core` from the workspace.

`packages/core` contains the `Controller` embedded in the extension host. It holds connection state, the
session list, the transcript, pending permissions and forms, workers, commands and MCP state.

## Connecting and authenticating

- **Local server.** `Service.discover()` finds the registered shared service. If there is none, the
  extension checks that the `opencode` binary exists and lets `Service.ensure()` start
  `opencode serve --service`. The service is detached and shared with every other client, so it keeps
  running when the extension closes.
- **Remote server.** `opencode.serverUrl` is used as-is. The password is stored in VS Code's
  `SecretStorage` and sent as HTTP Basic auth with the user name `opencode`.

## The event stream

The server exposes `GET /api/event` as a server-sent event stream. It is **live-only**: there is no
replay, so a client that was disconnected does not receive what it missed. The extension therefore:

1. opens the stream,
2. reads the current state over HTTP (session list, messages, pending requests, shells),
3. applies the deltas that arrive from then on,
4. resynchronises from step 2 whenever the stream reopens.

The stream sends a keepalive about every 15 seconds. The extension treats 45 seconds of silence as a
stale connection and reconnects with exponential backoff.

## Feature → API map

| Feature | API |
| --- | --- |
| Connect / start a local service | `Service.discover()`, `Service.ensure()`, `server.info()` |
| Project = workspace folder | location `{ directory }` on session and message calls; `location.get` resolves the server's spelling |
| Session list, switch, new, rename | `session.list`, `session.create`, `session.get`, `session.update`, `session.message.list` |
| Transcript streaming | `event.subscribe` → `session.text.delta`, `session.reasoning.delta`, `session.tool.*`, `session.step.*`, `session.execution.*`, `session.compaction.*` |
| Prompt, agent, model, variant | `session.prompt`, `session.switchAgent`, `session.switchModel`, `agent.list`, `model.list` |
| Commands, skills, MCP | `command.list`, `session.command`, `skill.list`, `mcp.list`, `experimental.mcp.connect` / `disconnect`, `integration.*` and `credential.remove` for OAuth |
| Permissions and questions | `permission.asked` → `session.permission.reply`; `form.created` → `session.form.reply` |
| Diffs and revert | `session.diff`, `session.revert.stage` / `clear` / `commit` (servers 2.2 and newer) |
| Shell commands | `shell.created` / `shell.exited`, `GET /api/shell/{id}/output` cursor paging, `DELETE /api/shell/{id}`, `session.background` |
| Workers (subagents) | child sessions (`parentID`), their events and `session.get` |
| Attachments | `files[]` on `session.prompt` (`file://` or inline `data:` URIs) |
| Delete a session | `session.remove` (also removes child sessions), `session.deleted` |

Interactive input is not part of this map; see [Known limitations](#known-limitations).

## Notifications

### Rules

| Kind | Trigger | Extension default |
| --- | --- | --- |
| Needs attention: permission | `permission.asked` | on |
| Needs attention: question | `form.created` | on |
| Turn finished | `session.execution.succeeded` on a root session | on |
| Turn failed | `session.execution.failed` on a root session | on |
| Worker turn ended | `session.execution.*` on a child session | off |
| Background shell ended | `shell.exited` linked through the shell's session | off |

Shared rules:

- At most one notice per session per 5-second window. A later attention notice replaces a turn-end
  notice; a turn-end notice does not replace an attention notice.
- The same permission or question request is announced once, even if it is seen again after a reconnect.
- Answering a permission or form elsewhere (`permission.replied`, `form.replied`, `form.cancelled`)
  clears its notification.
- Wording is short and contains no tool input, file contents or secrets: a status mark and the session
  title, one line of detail, and the project folder name (not the path). Question and error text is
  clipped and passes a redaction step for tokens, `password=` pairs and long random strings.

### In the extension

`NotificationEngine` in `packages/core` is pure: it receives events and calls a `Notifier`. The VS Code
implementation shows `showWarningMessage` for attention and `showInformationMessage` for turn ends, with
`Open` and, for permissions, `Allow` / `Deny`. Notices are limited to the window's project and are
suppressed while the window is focused and that session is on screen (`opencode.notifications.whenFocused`).
VS Code cannot close a toast from code, so a dismissed notice is marked stale and its buttons become
harmless.

When the window is not focused, the extension asks the OpenCode Voice companion (which runs on the
user's computer even in a Remote SSH window) to draw attention: a taskbar flash on Windows, an urgent
window mark on Linux X11, or a system notification on macOS. The companion never moves focus. If it is
missing or older, the VS Code toast is still shown.

## Voice

VS Code webviews have no microphone access, so recording lives in a second extension, **OpenCode Voice**
(`apps/vscode/companion/`). It is installed on the user's own computer, also when VS Code runs over
Remote SSH, because it declares `extensionKind: ["ui"]`. The main extension installs and upgrades the
companion from the bundled vsix.

The main extension decides what to record and keeps the credentials; the companion records and returns
text. The recorder runs in its own process (`ELECTRON_RUN_AS_NODE=1`), so a native crash cannot take
down the extension host. Text is only inserted into the prompt box, never sent automatically.

- **Local engine (default).** A free, offline sherpa-onnx model runs in the companion: one multilingual
  model for English and about 28 other languages, plus an optional Bangla pack. Models are downloaded
  once, checksum-verified, and stay on the user's computer. Details, measurements and limits are in
  [local-voice.md](local-voice.md).
- **Soniox (optional).** The user supplies their own Soniox key. It is stored in `SecretStorage`; the
  extension host mints a short-lived key for each recording, so the long-lived key never reaches the
  webview. Nothing is billed through this project.

## Known limitations

- **No interactive stdin.** Agent shell commands run through a non-interactive API that captures output
  to a file. The terminal mirror can show live output and stop the command after a confirmation, but
  closing the terminal never stops it. It cannot send keystrokes
  such as `y` / `n`. Persistent PTY routes exist but the agent's use of them is not documented.
- **The event stream does not replay.** A client that was offline misses events and re-reads state when
  it reconnects.
- **Server feature detection.** Revert needs a server with snapshots (2.2 or newer). On older servers
  the action is hidden rather than failing.
- **On-device voice inside VS Code's Electron** has been verified on Linux; loading the native addon on
  Windows and macOS inside VS Code was not verified when this was written. See
  [local-voice.md](local-voice.md#diagnostics).

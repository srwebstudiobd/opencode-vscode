# Changelog

## 0.3.28 (preview)

- **Sessions stay visible after Git project changes.** Running `git init`, adding or changing `origin`, or rewriting the root commit while VS Code is open no longer hides a folder's sessions or pins the project name to the old project id. Refreshing the sessions pane re-fetches sessions by both project id and folder path and syncs updated project names without disrupting other running folders.

## 0.3.27 (preview)

- **Retired the unofficial Android app, mobile pairing and `opencode-push` plugin.** Removed the unofficial Android app, the `OpenCode: Pair Mobile Device…` command and the `opencode-push` server plugin in favour of OpenCode's official mobile app (<https://opencode.ai/mobile>). Active development continues on the VS Code extension and OpenCode Voice companion.

## 0.3.26 (preview)

- **MCP tool permission prompts work.** A prompt such as "Allow opencode to use search_threads?" (a form OpenCode asks for a whole folder, not one session) now shows in the folder's chat and Submit answers it, instead of failing with "Form not found". Its notification opens the folder's chat rather than an empty chat of its own. A question the server no longer has leaves the screen, and Submit can be clicked again after a failed reply. This applies to the VS Code extension and the Android app.
- **Stop a running command from the chat.** A shell command the agent is running has a Stop button: on its row, and in the terminal block's bar when the row is open. Only that command stops; the agent's turn goes on, sees the command as stopped and can try something else. Commands of the open session's subagents can be stopped too. This applies to the VS Code extension and the Android app.

## 0.3.25 (preview)

- **Copy a message.** A copy button sits on every prompt bubble (on hover) and after every answer, next to its time. An answer is copied as Markdown, without the tool steps. This applies to the VS Code extension and the Android app.
- **Your own Polish and Rewrite instructions.** The Settings page has an **Enhance prompt** section with both instructions in editable boxes. An edit applies to the next enhancement; clearing a box or Reset brings back the built-in text.
- **Terminal settings apply at once.** Setting Terminal reveal to `off` closes the mirrored terminals (the commands keep running on the server), turning it back on shows the commands still running, and a lower Max open closes the extra idle terminals straight away.
- **The Settings page changes the value that is in effect.** A setting this workspace already overrides is changed in the workspace, instead of in User settings where the change had no effect.

## 0.3.24 (preview)

- **Remove on a queued message checks with the server.** After you click Remove, the row goes away once the server confirms the message was cancelled, becomes a normal message if it was already sent, and shows a message when the server cannot say or still holds it. A double click sends one request. This applies to the VS Code extension and the Android app.
- **Android app: fewer notifications you did not ask for.** A session that no one has opened (for example one a script or another agent started) no longer announces "finished" or "failed"; its permission requests and questions still do. Sessions started from the VS Code extension or the app are always announced. A finished or failed notice disappears from the phone once you open that session in another client. Sessions started in the OpenCode TUI or web, or with `opencode run`, are announced only after you have opened them once.
- **The VS Code chat counts as read only while its window has focus.** A turn that ends while VS Code is in the background stays "New reply" until you come back, so it is not marked as seen elsewhere either.

## 0.3.23 (preview)

- **Session tabs all have the same width, and the ones that do not fit go behind the arrow.** The tabs no longer squeeze to a few letters at different widths: every tab, the current one included, is as wide as the others and keeps a readable title. This applies to the VS Code extension and the Android app.
- **The tabs and the header span the full width.** In a wide view (the OpenCode view in an editor tab) the tab strip and the session title are aligned to the left edge, while the conversation and the prompt box keep their centred column. This applies to the VS Code extension and the Android app.
- **Context usage in the header.** The right end of the header line shows how much of the model's context the conversation uses (`12k · 6%`, with the exact numbers on hover). It is left out until the first answer, and the percentage when the model's window is not known.
- **Subagents are a small chip above the prompt box.** "3 subagents · 1 running" (and shells) replaces the wide panel under the header; it floats above the prompt box without moving the conversation and opens its list upward. In the Android app the chip sits at the right edge, and Back closes the open list.

## 0.3.22 (preview)

- **Android app: Back closes the open tabs list** and returns focus to its button, before it closes the drawer, Settings or the screen.
- **Changes to agents and OpenCode settings show up without reloading the window.** Saving an agent file or an `opencode.json`, or switching an account, refreshes the agents, models and defaults a moment later. What you picked for the next message stays while it still exists. This applies to the VS Code extension and the Android app.
- **An agent's own model is used.** An agent whose file sets `model: provider/model#high` shows that model and variant when you pick it and switches an open session to it. A new session now records the agent and model it was started with, like the OpenCode web app. The model picker has a **Default** choice for running a model without a variant. This applies to the VS Code extension and the Android app.
- **Android app: a more compact prompt box, and the keyboard closes after you send.** The send, stop, attach and enhance buttons are now 34 dp circles with a touch area of about 40 × 48 dp, the empty box is one line tall, the agent and model row under it is slimmer, and the box has tighter padding and line spacing, so more of the conversation stays on screen when you hold the phone low. Tapping send hides the keyboard. The VS Code extension looks and behaves exactly as before.
- **File links in answers open the file.** A path or link the agent writes (absolute, `~/…`, relative to the session's folder or the project, with `:12`, `:12:3` or `#L10`, in backticks or as a markdown link, `file://` too) is looked up in the session's folder, the workspace folders and the folders above the session's, and opens even when it lies outside the project. When nothing matches, the message lists every place that was tried, with a Copy paths action. This applies to the VS Code extension and the Android app.
- **Session tabs at the top of the chat, like OpenCode Desktop.** Every session you open gets a tab with its project's letter, its title and the sessions list's status icon (running, needs you, failed, new reply), the most recently active first and the current one highlighted; tabs keep their places while the pointer is on the strip. Tabs that do not fit go behind an arrow whose list also offers every session with a filter, and the search button opens it with the filter ready. Closing a tab (its ×, middle-click or Delete) only takes it off the strip and never deletes or archives the session. The strip's first button toggles the sessions list and its `+` starts a new session, so the header below it keeps just the project and title. The tabs are remembered per window and drop sessions that were deleted on the server. The Android app has the same strip under the app bar, with finger-sized tabs, the drawer behind the first button and the tabs remembered per server.

## 0.3.21 (preview)

- **The Active section can be made taller.** Dragging the bar above it upwards did nothing while its rows already fitted, because the section only ever shrank to its content. It now keeps the height you drag it to, and the empty room stays below the rows. Folding the section away still leaves only its header. This applies to the VS Code sessions pane and the Android drawer.
- **The agent list no longer spreads across the window when an agent has a long description.** The popover stays inside the prompt box column instead of growing past it and adding a horizontal scrollbar, each agent shows its name with the description on a muted second line clamped to two lines (the full text is in the row's tooltip), and the model list shortens a long name with an ellipsis rather than overflowing. This applies to the VS Code extension and the Android app.
- **Much less traffic between VS Code and the chat while a session streams.** An answer used to send its whole growing text to the chat on every update (about 9 kB, twenty times a second); now only the new words travel, and the sessions list sends only the folders whose list changed. In a measured eight-folder window a ten-second stream went from 2.2 MB (215 kB/s) to 88 kB (8.6 kB/s). This matters most when VS Code runs on a remote machine and the chat is on your own computer over a slow connection.

## 0.3.20 (preview)

- **An Active section at the bottom of the sessions list.** In a window with two or more folders, the sessions list ends with an **Active (N)** section that collects, across every project, the sessions waiting for you, the ones still running, the ones that failed or finished while you were away, and the most recently active ones: five rows in all, and never fewer than the ones that need you. Each row names its project, opens its session in the folder that owns it, and keeps the rename and delete actions of a normal row. Drag the bar above it to resize it, double-click to go back to the default, or focus it and use Up/Down; the height is remembered, the section shrinks to its content, and a search hides it. The Android drawer has the same section with a finger-sized handle, remembered per server for the collapsed state.

## 0.3.19 (preview)

- **The sessions list beside the chat can be resized.** Drag the handle on its right edge, double-click it to go back to the default width, or focus it and use Left/Right (Shift for larger steps). It never gets narrower than a project header needs to show its folder, status, badge and name, and never wider than 60% of the view or the point where the chat would drop below its own usable width. The width is remembered per window, and a narrower window clamps it without losing the choice; on a narrow view the list still overlays the chat, with no handle.
- Android app: starting a new session from a project's `+` in the drawer, from the chat's own `+` or with `/fork` no longer leaves the chat on "Loading…": the chat follows the session it moved to, and a session that never opens ends the wait after 8 seconds instead of waiting forever.
- **`/export` saves the current session as Markdown or JSON.** Type `/export` in the prompt box, choose a format, and the file is saved where you want it: VS Code asks where to save it in the session's folder and offers to open it, and the Android app opens the share sheet (or saves to Documents when no share target is available). The Markdown follows OpenCode's own transcript layout — title, session id and times, `## User` and `## Assistant (agent · model · duration)` turns, reasoning as `_Thinking:_`, and tool calls with their input, output or error. The JSON is the same `{ info, messages }` shape as `opencode export`. A running session exports what has been written so far, and the notice says so.
- **Android app: larger text and finger-sized controls.** The answer text is 16 px by default and follows the **Transcript text size** setting, which now actually applies (it previously had no effect), and code is 14 px and still scrolls sideways instead of wrapping. Every button, row and popup is at least a 44 dp target, and send, stop, attach and the other primary actions are 48 dp. The permission and question prompts answer with full pill buttons, the model picker puts its variants on a second line instead of squeezing them, and the option numbers and keyboard hints that mean nothing on a phone are gone. The VS Code extension looks exactly as before.

## 0.3.18 (preview)

- **A window with many folders is much lighter while a session streams.** The chat sends only the part of the state that changed instead of the whole state on every update, the sessions list keeps its rows when only the transcript moved, a long answer is re-rendered at most four times a second instead of on every delta, and clicking a session in another folder loads its transcript once. A reconnect now spreads the folders' startup requests instead of sending them all together, and a running command's mirror asks the server for its state less often. The Android app shares the lighter state handling.
- **The sessions list shows projects as folders, with their sessions under them.** In a window with several folders, each project header now carries a folder icon (open while its group is open) and its session count, and the sessions are indented under it. A project's aggregated status stays at the end of its header, so a collapsed project still shows that it needs you, is running or failed. The Android drawer uses the same folder icon and shows each project's status at the end of its header too.
- **A session whose workers are still running says so.** When a session's own turn has finished but a worker it started is still working, the row shows a worker icon and "Worker running" (or "N workers running") instead of looking finished; its project header shows the same icon. The row keeps its place in the list, because the session itself is idle. This works in the VS Code sessions pane and in the Android drawer.
- **Start a new session in any project from the list.** Each project header has its own `+` (VS Code sessions pane and Android drawer), which opens a new draft in that folder. In VS Code a single-folder window gets a **New session** row at the top of the list, and the pane header's own `+` is gone.
- **Android app: a notification opens its session straight away.** Opening the app from a notification goes straight to the session without showing the server list first, and the chat carries that session's name from its first frame with a short "Loading…" until its messages arrive, so no empty "New session" screen appears on the way.

## 0.3.17 (preview)

- **Wide tables scroll inside their own box.** A table wider than the chat no longer cuts off its last columns or makes the whole conversation scroll sideways (VS Code and the Android app).

## 0.3.16 (preview)

- **Closing VS Code or a command terminal no longer asks to stop a running command.** The command keeps running on the server; Ctrl+C in the terminal still stops it after asking.

## 0.3.15 (preview)

- **A window with several folders opens its chat without a transcript error.** At startup only the folder on screen loads its transcript; the other folders load theirs when you switch to them. A request the server closed without an answer is retried after a short pause (twice, with a longer pause before the last try).
- **Android app: the drawer is the only project and session list.** The Projects and Sessions screens are gone: from the drawer you rename a project or a session, start a session in a project, show archived sessions, refresh the list and delete a stopped session after a confirmation, and projects with no sessions wait behind a **Show empty projects** toggle. The app opens the chat you last used on that server, or the drawer when there is none.

## 0.3.14 (preview)

- **A session no longer shows "No messages yet." when its transcript failed to load.** The transcript is fetched once more, a failed reload keeps what is on screen, the reason stays visible, and opening the session again retries.
- **Sessions inside the chat, and nowhere else.** The folder and session dropdowns at the top of the chat are gone; the sessions list beside it (the title-bar toggle, **OpenCode: Toggle Sessions**) now does everything they did. It opens by itself in a wide view and stays as you left it. It lists the open folder's sessions; with several folders open it shows one collapsible group per project, the active one expanded, named as OpenCode names it, with a pencil to rename the project. Every row and project header says what it needs with an icon and its words: a bell for a question or permission, a spinner while it runs, a red mark for a failed turn, a dot and a count for replies you have not read, a check when it is read. Opening a session marks its last finished turn as read on the server, so the dot clears everywhere; a turn from more than a day ago never counts as new. The current session is highlighted, and the archive button shows or hides archived sessions. Click a row to open it in the folder that owns it, its pencil (or F2) renames the session, its trash deletes it after the usual confirmation, and the search filters. Rows keep their place while the pane is open; the next open sorts again.
- **Android app: one drawer for every project and session, with the same status icons.** The menu button (top left) opens a list of all projects and their sessions, the ones that need you or are running first, then the newest. Each row and project header shows whether it needs your answer, is running, failed, has a reply you have not read, or is read, and a project header counts its unread sessions. Opening a session marks its last finished turn as read on the server, so the dot clears in the drawer and in OpenCode's own UI. A project's session screen can now show archived sessions and delete a stopped one (after a confirmation). While the drawer is open, rows stay in place so a tap never lands on the wrong one; the next open sorts again.
- **An attached picture is a card with its name.** A picture in the prompt box now shows its preview above and its file name under it, so two screenshots that look alike can be told apart. The remove button stays finger-sized on the phone.
- **An unsent prompt survives the view closing.** The text, pictures and skills in the prompt box are saved as you type and come back after VS Code destroys a hidden view, after a reload, and after the phone app returns from the background. Every folder and every session keeps its own draft; if the attached pictures are too large for the saved copy (over 2 MB in all), they are left out and a notice says so. Starting a new session starts with an empty box.
- **ArrowUp brings back earlier prompts.** With an empty prompt box, Up walks back through the prompts sent in this session and Down walks forward again; typing or attaching anything ends the walk. In a multi-line draft, Up only walks once the caret is on the first line and Down once it is on the last, so moving through the text is never interrupted.
- **The Enhance prompt menu reads better.** Polish and Rewrite each say what they do on one line, and Rewrite now turns a message into a clear, detailed prompt for the agent, or a sharper question when that is what was asked, instead of padding it into a task.

## 0.3.13 (preview)

- **Project names from OpenCode.** The folder dropdown shows the name a project has in OpenCode, and **OpenCode: Rename Project…** (also in the dropdown and on the Settings page) renames it; a rename in the browser UI or on the phone shows up live. Only the display name on the server changes, never the folder or the OpenCode config.
- **Android app: project names, and renaming from the phone.** The Projects screen shows the name OpenCode has for each folder's own project (not an older record's name), and a pencil on a project row or in the session list header renames it. A rename in the browser UI or in VS Code updates the phone live while a project is open; the Projects list reloads when you come back to it.
- **Android app: a worker's question can be answered from its notification.** The worker screen now shows the worker's own pending question and permission, so tapping a worker's question notice leads to a screen where you can answer it; the notice names the parent session. The VS Code worker tab stays transcript-only.
- **Android app: worker sessions are read-only everywhere.** A notification tap, a deep link or any other route to a child session now opens the read-only worker screen (with the parent's chat under it), never a writable chat; the prompt box can no longer send to a worker.
- **Android app: worker notifications are off by default.** A worker finishing or failing no longer notifies unless **Workers** is switched on in Settings (existing installs are migrated once). A worker's permission request or question is still announced, because it blocks the parent turn; tapping it opens the worker screen.

## 0.3.12 (preview)

- **Polish also fixes sentence structure.** Enhance prompt → Polish now splits run-on sentences, reorders clumsy phrasing and joins fragments, besides grammar, spelling and dictation errors, while keeping the order of your ideas.
- **Pictures the agent reads.** A `read` of an image shows a thumbnail in the tool's details (a large picture shows an **Open picture** link instead). On the phone, tapping it opens the picture, also when it is outside the project, for example a screenshot in `/tmp`.
- **Android app: long lines wrap.** The file viewer and diffs no longer scroll sideways; long lines and URLs wrap at the screen width and the line numbers stay in place.
- **Multi-root workspaces.** With two or more folders open, a dropdown at the top of the chat switches between them; each folder has its own sessions and keeps its own unsent prompt and attachments. Sessions, notifications, terminals and workers keep running in every folder, and the dropdown marks a folder that is busy or needs you.
- **Minimum width for the chat view.** When the view opens narrower than `opencode.view.minWidth` (default 380 px, `0` turns it off), it tries to widen itself once per window. VS Code has no API for the side bar width, so this is best effort; if it stays narrow, bind a key to `workbench.action.increaseViewSize` with `"when": "auxiliaryBarFocus"`.
- **OpenCode Settings page.** The gear in the chat's title bar (or **OpenCode: Open Settings**) opens one page for every `opencode.*` setting, with search, a reset per setting and live updates. It also shows whether the server password and the voice key are set (never their values), the Enhance prompt model with a reset to the server default, buttons that open the global or the project OpenCode config, quick actions (pair a phone, reconnect, voice language) and About. It is the only gear in the title bar; **OpenCode: Open Global Config** and the new **OpenCode: Open Project Config** stay in the Command Palette.
- **A smaller Enhance prompt menu.** The menu above the prompt box (Polish, Rewrite, model) uses the compact row height of the other pickers and never grows wider than the prompt box; rows stay finger-sized on the phone.
- **Android app: a full Settings screen.** Transcript text size, how steps, reasoning and the todo list show, the Enhance prompt model per server (with a reset to the server default), notifications and battery, server and pairing shortcuts, and About. "Reset app settings" never deletes servers, sessions or passwords.

## 0.3.11 (preview)

- **Enhance prompt.** The sparkle button in the prompt box turns a rough or dictated message into a clear prompt: **Polish** fixes grammar, spelling, punctuation and speech-to-text slips while keeping every technical detail, and **Rewrite** turns it into a detailed, well-structured prompt for the agent. The result replaces the text in the box, with **Undo** until you edit or send, and a notice instead of an overwrite if you changed the prompt while it ran. It is one stateless model call (OpenCode 2.2 or newer): only the prompt text is sent, never files, images or session history, and it never changes the session's agent or model. Pick the model for it in the button's menu; by default the server's default model is used.
- **Pair Mobile Device is clearer.** The address picker now says these are the OpenCode server's addresses, never the phone's; it labels Wi-Fi/LAN, Tailscale, public and container addresses and puts the one this window uses first. The QR panel shows the address, the three steps and a "Phone can't connect?" hint. A new guide, [Connect the Android app](https://github.com/sr-web-studio/opencode-vscode/blob/main/docs/mobile-setup.md), covers the server setup end to end (listen on `0.0.0.0`, port, password, firewall, Tailscale).
- **A worker keeps streaming after it moves to its own folder.** A worker that moves its session into a worktree (or any other folder) went on working, but its tab, its row in the conversation and its notifications stopped updating until the tab was reopened. Live events now follow the session, not the folder it runs in.
- **The transcript no longer gives two turns the same list key.** After a compaction dropped earlier turns from the view, a new turn could reuse the key of the one still shown, which froze the conversation until it was reopened.

## 0.3.10 (preview)

- **Pair Mobile Device:** **OpenCode: Pair Mobile Device…** shows a QR code (LAN or Tailscale address, one-time code valid for 5 minutes) that the Android app scans to connect. It never exposes the server to the internet.
- **Android app (beta), a separate download.** The phone app is not part of this extension; its APK is published as a beta pre-release on [GitHub Releases](https://github.com/sr-web-studio/opencode-vscode/releases). See the README.
- **A stopped command reads calmly.** Stopping a running shell command from its terminal made the tool row show the raw `Shell.NotFoundError`; it now says "The command was stopped."
- **The terminal badge stays correct.** When a turn of the open session ends, the list of running commands is refreshed from the server, so a stopped command no longer keeps counting.

## 0.3.9 (preview)

- **Compaction shows while it runs.** `/compact` (and an automatic compaction when the context is full) now shows a "Compacting conversation…" line with a spinner and the time so far; the summary being written can be opened. When it is done the line becomes the usual "Context compacted" line. A failed compaction shows its error, and a stopped one shows "Compaction cancelled".
- **Turn-finished notifications are more reliable.** A finished or failed turn of a session listed in this window now always counts as this project's, even when the server spells the folder differently, so its notification and taskbar flash are no longer dropped. Every notification decision (shown, dropped and why, attention requested or skipped) is logged at debug level in the OpenCode output channel.

## 0.3.8 (preview)

- **Open Global Config:** a gear in the OpenCode view's title bar, **Edit config** at the bottom of the MCP servers panel, or **OpenCode: Open Global Config** opens your global OpenCode config (`~/.config/opencode/opencode.json` or `.jsonc`) in the editor. The extension only opens it; if there is none yet it asks before creating one with just the schema line. When the server runs on another computer, it tells you the config is there instead of opening a file on this one.
- **Delete a session:** a trash icon on each row of the session list (or the Delete key on the highlighted row), or **OpenCode: Delete Session…**. It always asks first, and deletes the session and its workers on the server for every client. Running sessions, sessions with a running worker and sessions waiting for your answer cannot be deleted. The extension never deletes anything on its own.
- **A failed turn shows its error once.** When a step and the turn failed with the same message (for example a provider refusing a model), the message appeared twice; now only the turn's error line shows it.

## 0.3.7 (preview)

### Voice input
- **Free on-device voice input is now the default engine** (`opencode.voice.engine`: `local`). No key and no account; after a one-time download it works offline on your own computer.
- **One multilingual model** (NVIDIA Nemotron 3.5 streaming, about 690 MB once, checksum-verified) speaks **English by default and 27 more languages** (Spanish, French, German, Italian, Portuguese, Dutch, Turkish, Russian, Ukrainian, Arabic, Hindi, Japanese, Korean, Vietnamese, Polish, Swedish, Czech, …), with casing and punctuation, live while you speak. It needs about 1 GB of memory while recording.
- **Bangla** is an optional extra pack (about 170 MB), downloaded only if you choose it.
- **Up to two active languages** by default (`opencode.voice.maxLanguages`, up to 5). Pick them with **OpenCode: Choose Voice Language**; switch with the `EN`/`BN` label next to the mic (it never takes focus from the prompt) or **OpenCode: Switch Voice Language**. Only one model runs at a time, so more languages cost disk space, not memory.
- **OpenCode Voice: Remove Downloaded Languages** frees the space of languages you no longer use. Models of the earlier test versions are cleaned up automatically.
- Soniox with your own key stays available as the `soniox` engine, for mixed-language speech.
- A built-in laptop microphone array can be too faint for the on-device engine; a headset works.
- The companion **OpenCode Voice** is only ever upgraded, never downgraded, so two installed copies of the extension no longer keep reinstalling each other's companion and asking for a reload.

### Workers (subagents)
- **Each worker shows its model**, e.g. `Developer · Sonnet 5.5 High`, in the worker panel, the worker tab header and the worker's row in the conversation.
- **Stop a worker:** a stop button on each running worker in the worker panel, on its row in the conversation, and in the worker tab header. Only that worker stops; the lead gets a "cancelled" result and keeps going.
- **Spot a stuck worker:** a running worker that has been quiet for over a minute shows `· quiet 5m`.
- **Remove finished workers from the panel:** an `x` on each done, failed or stopped worker, and **Clear done** for all of them at once. This only hides them in the panel (remembered per session); nothing is deleted on the OpenCode server, and a worker that runs again shows up again.
- Worker tabs share one editor group instead of opening a new split each time.

### Conversation
- **Tool rows: the whole row is the action.** File rows open the file (a Read at the line it read from, an Edit or Patch at the first changed line), link rows open in the browser, other rows show their details. The chevron at the end, or Alt-click, shows details.
- **Code rows** (OpenCode's Code Mode, `execute`) show which MCP tools the script calls, e.g. `exa.web_search_exa, chrome.new_page`, with the script and its output in the details.
- **Code blocks** wrap long lines instead of scrolling sideways, and have a **Copy** button (on hover or focus, always on touch screens) plus the language label.
- **Readable width:** in a wide editor tab the conversation stays at a comfortable reading width (860 px, centred).

### Prompt box and MCP
- **Slash commands:** type `/` for a popup of OpenCode commands and skills. Built in: `/mcps`, `/compact`, `/undo`, `/redo`, `/fork`, `/skills`. The popup never takes focus.
- **MCP servers panel** (`/mcps`, **OpenCode: MCP Servers**, or the chip in the footer): status of each server, turn it on or off for the running server, and sign in or out of OAuth servers.

### Notifications
- **The window asks for attention** when OpenCode finishes or needs you and the window is not focused: the taskbar button flashes on Windows, the window is marked urgent on Linux X11, and macOS shows a notification. Done by the OpenCode Voice companion on your computer; it never steals focus. Turn it off with `opencode.notifications.os: off`, try it with **OpenCode Voice: Test Window Attention**.

## 0.3.6 (preview)

- **OpenCode: Set Server Password** (was "Set Remote Server Password"). It names the server it is for, and explains that OpenCode on this computer needs no password.
- `opencode.serverUrl` shows examples (LAN, Tailscale, HTTPS domain). `http://` is added when left out, and a malformed address gets a clear message.

## 0.3.5 (preview): first public release

The first release on the VS Code Marketplace and Open VSX.

- Chat with OpenCode V2 sessions of the open workspace folder. Sessions live on the OpenCode server and keep running when VS Code is closed.
- Compact tool lines, folded finished steps, collapsible reasoning, a distinct user bubble, a sticky prompt and a floating task list.
- Messages sent while the agent works steer the running turn. Prompts queued by other clients show **Send now** / **Remove**.
- File paths open in the editor (images too). Edits open as native VS Code diffs, with a **Changes (N files)** link per turn.
- Agent shell commands are mirrored into read-only terminals that never steal focus. Ctrl+C stops the running command.
- Inline permissions and question forms; agent and model picker; session switcher with pins; background workers as a header chip, each opening read-only.
- Notifications when OpenCode needs you or finishes work.
- Voice input with your own Soniox key (Bangla, English and more), recorded by the companion **OpenCode Voice (unofficial)**, which installs itself. Microphone permission check, **Choose Microphone**, and a clear message when the microphone sends only silence.
- Sessions are listed by OpenCode project, so subfolders and differently spelled Windows paths are found.

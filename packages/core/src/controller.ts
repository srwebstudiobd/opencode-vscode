import { CLIENT_METADATA } from "./client-marker"
import type { EventEnvelope, FormInfo, OpenCodeClient, PermissionRequest, SessionInfo, SessionMessageInfo, SlimModel } from "./api"
import { initialTarget, planNewSession, type ViewTarget } from "./draft"
import { SessionFeed } from "./feed"
import { detectFeatures, isUnsupported } from "./features"
import { agentModel, configuredModel, inheritedVariant, normalizeModelSelection, primaryAgents, resolveModel, sameModel, usableModel, withoutDefaultVariant, type ModelSelection } from "./models"
import { ALL_PARTS, CatalogReload, catalogParts, type CatalogPart } from "./catalog-reload"
import { sameValue } from "./state-post"
import { normalizePins, togglePin } from "./pins"
import { defaultViewSettings, type Action, type AgentSummary, type AppState, type ConnectionState, type EnhanceState, type FolderSession, type PromptRestore, type ViewSettings } from "./protocol"
import { isRoot, upsertSession } from "./sessions"
import { isWindowsPath, sameDirectory, withinDirectory } from "./paths"
import { isRunning } from "./transcript/reducer"
import { applyRevertEvent, revertFromServer, revertedPrompt } from "./transcript/revert"
import { toPromptFiles, type PromptFile } from "./attachments"
import { errorMessage as message, isGone, isMessageGone } from "./errors"
import { buildEnhancePrompt, cleanEnhanced, enhanceError, ENHANCE_UNSUPPORTED, type EnhanceMode, type EnhanceRules } from "./enhance"
import { NOT_DELETABLE, STOP_FIRST, WAITING_FOR_USER, WORKER_RUNNING } from "./delete-session"
import { NOT_ARCHIVABLE } from "./archive-session"
import { CommandCatalog } from "./commands"
import { McpManager, type McpHost } from "./mcp"
import { commandBlock, isClientCommand, isEmptySession, parseSlash } from "./slash"
import { exportFileName, exportJson, exportMarkdown, type ExportFormat } from "./session-export"
import { deriveWorkers, type ChildSession, type Worker } from "./workers"
import { addHidden, clearable, forgetSession, normalizeHidden, pruneHidden, removeHidden, type HiddenWorkers } from "./worker-hidden"
import { runningWorkers } from "./worker-activity"

export type ControllerOptions = {
  directory: string
  folderName: string
  displayPath: string
  /** Persist small values (last open session). Optional. */
  storage?: { get(key: string): unknown; set(key: string, value: unknown): void }
  /** Called with every event after state has been updated (host feeds the notification engine). */
  onEvent?: (ev: EventEnvelope) => void
  /** Pinned models. The host keeps them in `globalState`; they are never written to OpenCode config. */
  pins?: { get(): string[]; set(pins: string[]): void }
  /**
   * The model "Enhance prompt" uses. Independent of the session's model, kept by the host like the pins and never
   * written to OpenCode config. `undefined` means the server's default model.
   */
  enhanceModel?: { get(): ModelSelection | undefined; set(model: ModelSelection | undefined): void }
  /** The user's own enhancement instructions, read on every request so an edit applies at once. */
  enhanceRules?: () => EnhanceRules
  /**
   * Wait this long after `server.connected` before `sync()`, while this folder is not the one on screen. A multi-root
   * window otherwise sends every folder's session list, catalog and shell list in one burst on every reconnect.
   */
  syncStaggerMs?: number
  /** Diagnostics for the output channel. Never given secrets or message text. */
  log?: (line: string) => void
  /** Called whenever this folder's resolved OpenCode `projectID` changes (location sync, session list, or `session.moved`). */
  onProjectID?: (projectID: string) => void
  /** The pause before a transcript load is retried. Tests replace it, so a retry does not cost a real second. */
  sleep?: (ms: number) => Promise<void>
  /** What `/mcps` needs from the machine we run on: open a browser, forward a port, ask for a code, confirm. */
  mcp?: McpHost
}

/** Something that follows the event stream: worker tabs, the terminal mirror. */
export type Observer = {
  event?(ev: EventEnvelope): void
  /** The stream (re)connected and state was refetched: anything that mirrors server state should refetch too. */
  resync?(): void
}

const EMIT_MS = 30
/** Coalesce bursts of `session.moved` events (e.g. git init / remote change migrating sessions) into one list reload. */
export const SESSION_MOVED_MS = 100
/** Shown when the server still holds a queued prompt after a cancel. */
export const QUEUED_NOT_REMOVED = "Could not remove this message; it may already be on its way to the agent."
/** Shown when the check after a cancel failed, so nobody knows what became of the prompt. */
export const QUEUED_UNKNOWN = "Could not check whether this message was removed. Try again."
const LAST_SESSION_KEY = "lastSession"
/** The `sessionID` of a form that belongs to a folder rather than a session (an MCP tool's permission prompt). */
export const GLOBAL_FORM = "global"
/** How long a deliberate (quiet) reconnect may keep the last connection state on screen. */
export const RESUME_QUIET_MS = 5000
const HIDDEN_WORKERS_KEY = "hiddenWorkers"
const CHILD_PAGE = 200
/** `/export` reads the whole history in pages; 200 is the same size the transcript uses for a chunk. */
const EXPORT_PAGE = 200

/**
 * State for one project. It talks to the server only through the root `@opencode/client` API and keeps no
 * reference to VS Code, Node or the DOM, so the same class can run in the extension host today and in a
 * browser (mobile) later. Every call is scoped to `{ directory }`.
 */
export class Controller {
  private client?: OpenCodeClient
  private listeners = new Set<(s: AppState) => void>()
  private timer?: ReturnType<typeof setTimeout>

  private connection: ConnectionState = { status: "connecting" }
  private settings: ViewSettings = defaultViewSettings
  private voice: AppState["voice"] = { engine: "local", ready: true, capture: false, recording: "off", languages: ["en"] }
  private target: ViewTarget = { kind: "draft" }
  private sessions: SessionInfo[] = []
  private archived: SessionInfo[] = []
  private showArchived = false
  private sessionsLoaded = false
  private running = new Set<string>()
  /** The chat view is on screen. The host sets it (`setVisible`); until then a turn end is not treated as seen. */
  private visible = false
  /**
   * The chat view shows this folder: the folder registry sets it, and a host with one controller (the phone) leaves it
   * true. A multi-root window attaches every folder's controller at once; only the one on screen loads its transcript
   * then, the others when they come on screen.
   */
  private active = true
  /** A session the host is opening right now, so `setActive`'s own load does not race it with the remembered one. */
  private opening?: string
  private permissions = new Map<string, PermissionRequest[]>()
  private forms = new Map<string, FormInfo[]>()
  /**
   * Forms not tied to a session (`sessionID: "global"`), such as an MCP tool's permission prompt. They belong to a
   * folder, not a chat: every session of the folder shows them, and the reply names the folder in a header.
   */
  private globalForms: FormInfo[] = []
  private readonly feed = new SessionFeed(
    (immediate) => (immediate ? this.emitNow() : this.emit()),
    (m) => {
      this.setTranscriptError(m)
    },
    // A failed transcript load must leave a line in the host's log: the view only says "could not load".
    (line) => this.opts.log?.(line),
    (ms) => (this.opts.sleep ? this.opts.sleep(ms) : new Promise((resolve) => setTimeout(resolve, ms))),
  )
  private observers = new Set<Observer>()
  private shells = new Map<string, { sessionID?: string; running: boolean }>()
  private broken: { revert?: boolean; rename?: boolean } = {}
  private sentTick = 0
  private restoreTick = 0
  private restore?: PromptRestore
  private agents: AgentSummary[] = []
  /** Every agent's own model (subagents and hidden ones too): a session can run with any of them. */
  private agentModels = new Map<string, ModelSelection>()
  private models: SlimModel[] = []
  private providers: { id: string; name: string }[] = []
  private defaultAgent?: string
  /** The server's default model (`model.default`). It never carries a variant. */
  private defaultModel?: ModelSelection
  /** The `model` the location's config sets, with its variant (`provider/model#variant`). */
  private configModel?: ModelSelection
  private draftAgent?: string
  /**
   * The draft's model picks, per agent. Switching the agent shows that agent's own model; switching back finds the
   * pick made for it again, like OpenCode's web app.
   */
  private draftModels = new Map<string, ModelSelection>()
  /** The `default_agent` the location's config sets. */
  private configAgent?: string
  private readonly reloads = new CatalogReload((parts, epoch) => this.reloadCatalog(parts, epoch))
  private error?: string
  /** The error the transcript load left on screen, so the next successful load can take it away again. */
  private transcriptError?: string
  private sending = false
  /** Queued prompts whose cancel request is out. */
  private cancelling = new Set<string>()
  private focusTick = 0
  private draftEpoch = 0
  private abort?: AbortController
  private enhance?: EnhanceState
  private enhanceTick = 0
  private enhanceAbort?: AbortController
  private synced = false
  private readonly catalog = new CommandCatalog()
  private readonly mcp = new McpManager({
    client: () => this.client,
    directory: () => this.dir,
    host: () => this.opts.mcp ?? {},
    changed: () => this.emitNow(),
    fail: (m) => {
      this.error = m
      this.emitNow()
    },
    log: (line) => this.opts.log?.(line),
  })

  /** The server's spelling of the project folder (`location.get`), which can differ from VS Code's (e.g. `d:` vs `D:`). */
  private serverDirectory?: string
  /** The server's project of this folder. Session lists use it: it matches every spelling of the folder. */
  private projectID?: string
  /** The last `project.id` returned by `location.get`, so stale `location.get` responses cannot revert an adopted `projectID`. */
  private lastLocationProjectID?: string
  private loadSessionsSeq = 0
  private movedTimer?: ReturnType<typeof setTimeout>
  private movedPending = false
  private movedRunning = false
  private movedEpoch = 0

  /** Workers the user removed from the panel, per parent session. Only this list changes; server sessions are untouched. */
  private hidden: HiddenWorkers

  constructor(private readonly opts: ControllerOptions) {
    this.hidden = normalizeHidden(opts.storage?.get(HIDDEN_WORKERS_KEY))
  }

  private setHidden(next: HiddenWorkers): void {
    if (next === this.hidden) return
    this.hidden = next
    this.opts.storage?.set(HIDDEN_WORKERS_KEY, next)
  }

  /** The project folder as the server spells it, once known; the workspace folder until then. */
  private get dir(): string {
    return this.serverDirectory ?? this.opts.directory
  }

  /* ------------------------------------------------------------ observation */

  subscribe(listener: (s: AppState) => void): () => void {
    this.listeners.add(listener)
    listener(this.snapshot())
    return () => this.listeners.delete(listener)
  }

  snapshot(): AppState {
    const id = this.target.kind === "session" ? this.target.id : undefined
    const current = id ? (this.sessions.find((s) => s.id === id) ?? this.archived.find((s) => s.id === id)) : undefined
    return {
      connection: this.shownConnection(),
      settings: this.settings,
      directory: this.dir,
      folderName: this.opts.folderName,
      displayPath: this.opts.displayPath,
      target: this.target,
      sessions: this.sessions,
      archived: this.archived,
      showArchived: this.showArchived,
      sessionsLoaded: this.sessionsLoaded,
      running: [...this.running],
      waiting: this.waitingIds(),
      workerRunning: this.workerRunning(),
      view: this.feed.view,
      loadingView: this.feed.loading,
      permissions: id ? (this.permissions.get(id) ?? []) : [],
      form: this.currentForm(),
      agents: this.agents,
      models: this.models,
      providers: this.providers,
      agent: this.shownAgent(current),
      model: this.shownModel(current),
      error: this.error,
      sending: this.sending,
      focusTick: this.focusTick,
      draftEpoch: this.draftEpoch,
      readOnly: false,
      workers: this.workers(),
      hiddenWorkers: id ? (this.hidden[id] ?? []) : [],
      runningShells: this.runningShells(),
      pins: this.pins(),
      features: detectFeatures(this.client, this.connection.version, this.broken),
      hasEarlier: this.feed.hasEarlier,
      loadingEarlier: this.feed.loadingEarlier,
      earlierTick: this.feed.earlierTick,
      trimPending: this.feed.trimPending,
      sentTick: this.sentTick,
      restore: this.restore,
      enhance: this.enhance,
      enhanceModel: this.validEnhanceModel(),
      enhanceDefault: this.defaultModel,
      enhanceModelStale: this.enhanceModelStale(),
      voice: this.voice,
      commands: this.catalog.commands,
      skills: this.catalog.skills,
      mcp: this.mcp.state,
    }
  }

  private pins(): string[] {
    return normalizePins(this.opts.pins?.get())
  }

  /** The draft's agent while this location still offers it; otherwise the default agent. */
  private draftAgentNow(): string | undefined {
    const picked = this.draftAgent
    if (picked && (this.agents.length === 0 || this.agents.some((a) => a.id === picked))) return picked
    return this.defaultAgent
  }

  private shownAgent(session: SessionInfo | undefined): string | undefined {
    return this.currentSessionID ? (session?.agent ?? this.defaultAgent) : this.draftAgentNow()
  }

  /**
   * The model the footer shows and a new session is created with. A session runs with its recorded model, or with its
   * agent's model when it has none (the server does the same). A draft shows the pick made for its agent, else that
   * agent's model, else the configured default.
   */
  private shownModel(session: SessionInfo | undefined): ModelSelection | undefined {
    const agent = this.shownAgent(session)
    const base = { agent: agent ? this.agentModels.get(agent) : undefined, configured: this.configModel, fallback: this.defaultModel, models: this.models }
    if (this.currentSessionID) return resolveModel({ ...base, explicit: normalizeModelSelection(session?.model) })
    const pick = this.draftModels.get(agent ?? "")
    return resolveModel({ ...base, explicit: usableModel(this.models, pick) ? pick : undefined, explicitInherits: true })
  }

  /** Sessions of this folder with a permission or a form waiting for the user. */
  private waitingIds(): string[] {
    const waiting = new Set([...this.permissions.entries(), ...this.forms.entries()].filter(([, v]) => v.length > 0).map(([k]) => k))
    return [...waiting]
  }

  /**
   * The light part of the state the sessions pane shows for this folder: its root sessions and what each one is doing.
   * The pane needs this for every folder, so it must not build the whole snapshot (workers, features, the transcript)
   * for a list of rows that reads only these fields.
   */
  folderSessions(): Pick<AppState, "running" | "waiting" | "workerRunning"> & { sessions: FolderSession[]; loaded: boolean } {
    return { sessions: this.folderRows(), running: [...this.running], waiting: this.waitingIds(), workerRunning: this.workerRunning(), loaded: this.sessionsLoaded }
  }

  private folderRowsCache?: { sessions: SessionInfo[]; rows: FolderSession[] }

  /** The pane's rows, rebuilt only when the session list really changed (the lists are replaced, never mutated). */
  private folderRows(): FolderSession[] {
    const cache = this.folderRowsCache
    if (cache && cache.sessions === this.sessions) return cache.rows
    const rows: FolderSession[] = []
    for (const s of this.sessions) if (!s.parentID && s.time.archived === undefined) rows.push({ id: s.id, title: s.title, time: s.time, outcome: s.outcome })
    this.folderRowsCache = { sessions: this.sessions, rows }
    return rows
  }

  private childList(): ChildSession[] {
    const id = this.currentSessionID
    return id ? [...this.children.values()].filter((c) => c.parentID === id) : []
  }

  /** Bumped whenever a session starts or stops executing, so cached snapshots know the running set changed. */
  private runningTick = 0

  private setRunning(id: string, on: boolean): void {
    if (on === this.running.has(id)) return
    if (on) this.running.add(id)
    else this.running.delete(id)
    this.runningTick++
  }

  private workersCache?: { view: object; children: string; runningTick: number; list: Worker[] }

  /**
   * Workers of the session on screen. Walking the whole transcript per snapshot is what made a streaming session
   * expensive, so the result is kept until the transcript, a child or the running set changes.
   */
  private workers(): Worker[] {
    const children = this.childList()
    const signature = children.map((c) => `${c.id}:${c.outcome ?? ""}:${c.time.updated}:${c.model?.id ?? ""}`).join("|")
    const cache = this.workersCache
    if (cache && cache.view === this.feed.view && cache.children === signature && cache.runningTick === this.runningTick) return cache.list
    const list = deriveWorkers({ view: this.feed.view, children, running: this.running })
    this.workersCache = { view: this.feed.view, children: signature, runningTick: this.runningTick, list }
    return list
  }

  /** Bumped when the map of workers of sessions that are not open changes (a `session.created` or a list reload). */
  private workerChildrenTick = 0

  private workerRunningCache?: { sessions: SessionInfo[]; tick: number; runningTick: number; value: Record<string, number> }

  /** Root session id → how many of its workers run now. The row stays where it is: its own turn is idle. */
  private workerRunning(): Record<string, number> {
    const cache = this.workerRunningCache
    if (cache && cache.sessions === this.sessions && cache.tick === this.workerChildrenTick && cache.runningTick === this.runningTick) return cache.value
    const children = [...this.workerChildren].map(([id, parentID]) => ({ id, parentID }))
    const value = Object.fromEntries(
      runningWorkers(
        this.sessions.map((s) => s.id),
        children,
        this.running,
      ),
    )
    this.workerRunningCache = { sessions: this.sessions, tick: this.workerChildrenTick, runningTick: this.runningTick, value }
    return value
  }

  /** "x" and "Clear done": hide finished workers of the current session. Running ones are skipped. */
  private hideWorkers(keys: readonly string[]): void {
    const id = this.currentSessionID
    if (!id) return
    const allowed = new Set(clearable(this.workers()).map((w) => w.key))
    const picked = keys.filter((k) => allowed.has(k))
    if (picked.length === 0) return
    this.setHidden(addHidden(this.hidden, id, picked))
    this.emitNow()
  }

  /** A worker that runs again shows again, and stays visible once it finishes. */
  private unhideRunning(): void {
    const id = this.currentSessionID
    const stored = id ? this.hidden[id] : undefined
    if (!id || !stored) return
    const running = this.workers()
      .filter((w) => w.status === "running" && stored.includes(w.key))
      .map((w) => w.key)
    if (running.length) this.setHidden(removeHidden(this.hidden, id, running))
  }

  private runningShells(): number {
    const id = this.currentSessionID
    if (!id) return 0
    let n = 0
    for (const sh of this.shells.values()) if (sh.running && sh.sessionID === id) n++
    return n
  }

  /** Follow the event stream and resyncs (worker tabs, the terminal mirror). */
  observe(o: Observer): () => void {
    this.observers.add(o)
    return () => this.observers.delete(o)
  }

  /** The ready client, or undefined while disconnected. For host features that talk to the server themselves. */
  get api(): OpenCodeClient | undefined {
    return this.client
  }

  /** Directory a session lives in. Shell calls use the session's own location. */
  locationOf(sessionID: string): { directory: string } {
    return { directory: this.sessionMeta(sessionID)?.directory ?? this.dir }
  }

  /** Pending permission requests of any session (worker tabs answer their own). */
  permissionsOf(sessionID: string): PermissionRequest[] {
    return this.permissions.get(sessionID) ?? []
  }

  get directory(): string {
    return this.dir
  }

  /** The workspace path this controller was created for: stable, unlike `directory` after a server sync. */
  get folderPath(): string {
    return this.opts.directory
  }

  /** The currently resolved OpenCode `projectID` for this folder, if known. */
  getProjectID(): string | undefined {
    return this.projectID
  }

  /** A session this folder lists is executing. Cheap enough for the folder dropdown. */
  isBusy(): boolean {
    for (const id of this.running) if (this.listsSession(id)) return true
    return false
  }

  /** A session this folder lists waits for the user (a permission or a question). Cheap: no snapshot. */
  isWaiting(): boolean {
    for (const [id, requests] of this.permissions) if (requests.length > 0 && this.listsSession(id)) return true
    for (const [id, forms] of this.forms) if (forms.length > 0 && this.listsSession(id)) return true
    return false
  }

  /** The workspace folder was renamed in place (same path): update the labels the view shows. */
  setFolderInfo(folderName: string, displayPath: string): void {
    if (this.opts.folderName === folderName && this.opts.displayPath === displayPath) return
    this.opts.folderName = folderName
    this.opts.displayPath = displayPath
    this.emitNow()
  }

  /** The agent of a worker (child) session, for terminal names. Undefined for the session on screen and other roots. */
  agentOf(sessionID: string): string | undefined {
    const child = this.children.get(sessionID)
    return child ? (child.agent ?? "worker") : undefined
  }

  private emit() {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      const s = this.snapshot()
      for (const l of this.listeners) l(s)
    }, EMIT_MS)
  }

  /** Emit right away (user-visible transitions where a 30 ms delay would feel laggy). */
  private emitNow() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    const s = this.snapshot()
    for (const l of this.listeners) l(s)
  }

  /* -------------------------------------------------------------- host input */

  setConnection(c: ConnectionState) {
    this.connection = c
    if (c.status !== "disconnected") this.clearQuiet()
    this.emitNow()
  }

  /** The host tells which voice engine is chosen, whether the mic can start, and whether the companion records. */
  setVoice(v: AppState["voice"]) {
    this.voice = v
    this.emitNow()
  }

  setSettings(s: ViewSettings) {
    this.settings = s
    this.emitNow()
  }

  /** The id of the session on screen, if any. */
  get currentSessionID(): string | undefined {
    return this.target.kind === "session" ? this.target.id : undefined
  }

  /** Known facts about a session (for notifications). */
  sessionMeta(id: string): { title?: string; parentID?: string; directory?: string } | undefined {
    const s = this.listedIndex().byID.get(id) ?? this.children.get(id)
    return s ? { title: s.title, parentID: s.parentID, directory: s.location?.directory } : undefined
  }

  private children = new Map<string, SessionInfo>()

  /**
   * Children (workers) of the root sessions this window lists: child id → parent id. Kept apart from `children`, which
   * is the open session's worker list and is cleared whenever the view changes. A project row still has to say that a
   * worker of a session that is not open runs.
   */
  private workerChildren = new Map<string, string>()

  /**
   * This window lists the session: a root in the project's session list, or a worker of one. Such a session belongs
   * here even when its recorded folder is spelled differently from the workspace folder.
   *
   * The lists are replaced wholesale on every change, so an index built from their references is rebuilt only when
   * one of them really changed. Every event of the stream asks this question for every folder, so it has to be cheap.
   */
  listsSession(id: string): boolean {
    if (this.listedIndex().ids.has(id)) return true
    if (this.workerChildren.has(id)) return true
    const parent = this.children.get(id)?.parentID
    return !!parent && this.listedIndex().ids.has(parent)
  }

  private listed?: { sessions: SessionInfo[]; archived: SessionInfo[]; ids: Set<string>; byID: Map<string, SessionInfo> }

  private listedIndex(): { ids: Set<string>; byID: Map<string, SessionInfo> } {
    const cache = this.listed
    if (cache && cache.sessions === this.sessions && cache.archived === this.archived) return cache
    const ids = new Set<string>()
    const byID = new Map<string, SessionInfo>()
    for (const s of this.sessions) {
      ids.add(s.id)
      byID.set(s.id, s)
    }
    for (const s of this.archived) {
      ids.add(s.id)
      if (!byID.has(s.id)) byID.set(s.id, s)
    }
    this.listed = { sessions: this.sessions, archived: this.archived, ids, byID }
    return this.listed
  }

  /** Fetch a session we do not list (child sessions) so notifications know their parent. */
  async lookupSession(id: string): Promise<{ title?: string; parentID?: string; directory?: string } | undefined> {
    const known = this.sessionMeta(id)
    if (known || !this.client) return known
    try {
      const s = await this.client.session.get({ sessionID: id })
      if (s.parentID) this.children.set(s.id, s)
      return { title: s.title, parentID: s.parentID, directory: s.location?.directory }
    } catch {
      return undefined
    }
  }

  /**
   * The session a background shell belongs to, when its `shell.created` event or its `shell.list` row has arrived.
   * Synchronous, so a notification never walks the folders with one `shell.get` each.
   */
  shellSessionOf(shellID: string): string | undefined {
    return this.shells.get(shellID)?.sessionID
  }

  /** The session a background shell belongs to (`metadata.sessionID` on the shell), asking the server. */
  async shellSessionID(shellID: string): Promise<string | undefined> {
    if (!this.client) return undefined
    try {
      const res = await this.client.shell.get({ id: shellID, location: { directory: this.dir } })
      const id = res.data.metadata?.sessionID
      return typeof id === "string" ? id : undefined
    } catch {
      return undefined
    }
  }

  /** Attach a ready client and start following events. Replaces any previous attachment. */
  attach(client: OpenCodeClient) {
    this.detach()
    this.client = client
    this.synced = false
    this.mcp.reset()
    this.abort = new AbortController()
    void this.follow(client, this.abort.signal)
  }

  /**
   * Drop the current event stream so it reconnects now and the state is refetched (`server.connected` → `sync`). A
   * phone suspends sockets while the app is in the background; the stream can look alive but be dead. Keeps the
   * attached client and the open session. Does nothing while detached.
   */
  reconnect(opts: { quiet?: boolean } = {}) {
    if (!this.client) return
    // A deliberate refresh (the app came back to the foreground): the stream is dropped on purpose and is back in a
    // moment, so the drop is not shown for `RESUME_QUIET_MS`. Only when the connection was fine before; a real outage
    // that is still there after the window shows as before.
    if (opts.quiet && this.connection.status === "connected") {
      this.clearQuiet()
      this.quietUntil = Date.now() + RESUME_QUIET_MS
      this.quietTimer = setTimeout(() => {
        this.clearQuiet()
        this.emitNow()
      }, RESUME_QUIET_MS)
    }
    this.restartStream(this.client)
  }

  private quietUntil = 0
  private quietTimer?: ReturnType<typeof setTimeout>

  private clearQuiet() {
    this.quietUntil = 0
    if (this.quietTimer) clearTimeout(this.quietTimer)
    this.quietTimer = undefined
  }

  /** What the UI is told: the last good state while a quiet reconnect is under way, otherwise the real one. */
  private shownConnection(): ConnectionState {
    const c = this.connection
    return c.status === "disconnected" && Date.now() < this.quietUntil ? { ...c, status: "connected", message: undefined } : c
  }

  detach() {
    this.clearQuiet()
    this.abort?.abort()
    this.abort = undefined
    this.enhanceAbort?.abort()
    this.enhanceAbort = undefined
    this.enhance = undefined
    this.reloads.cancel()
    this.cancelMovedRefresh()
    this.loadSessionsSeq++
    this.serverDirectory = undefined
    this.projectID = undefined
    this.lastLocationProjectID = undefined
    this.client = undefined
    this.mcp.reset()
  }

  /* -------------------------------------------------------- event stream */

  private async follow(client: OpenCodeClient, signal: AbortSignal) {
    let delay = 500
    let lastActivity = Date.now()
    // Keepalives arrive about every 15 s. Silence for 45 s means the connection is stale.
    const watchdog = setInterval(() => {
      if (Date.now() - lastActivity > 45_000 && this.abort && !signal.aborted) this.restartStream(client)
    }, 5_000)
    try {
      while (!signal.aborted) {
        const streamAbort = new AbortController()
        this.streamAbort = streamAbort
        const stop = () => streamAbort.abort()
        signal.addEventListener("abort", stop, { once: true })
        try {
          for await (const ev of client.event.subscribe({ signal: streamAbort.signal, onActivity: () => (lastActivity = Date.now()) })) {
            lastActivity = Date.now()
            delay = 500
            await this.onEvent(ev as EventEnvelope)
          }
        } catch (e) {
          if (signal.aborted) return
          this.setConnection({ ...this.connection, status: "disconnected", message: message(e) })
        } finally {
          signal.removeEventListener("abort", stop)
        }
        if (signal.aborted) return
        this.setConnection({ ...this.connection, status: "disconnected", message: this.connection.message ?? "Event stream closed" })
        await new Promise((r) => setTimeout(r, delay))
        delay = Math.min(delay * 2, 15_000)
      }
    } finally {
      clearInterval(watchdog)
    }
  }

  private streamAbort?: AbortController
  private restartStream(client: OpenCodeClient) {
    if (this.client === client) this.streamAbort?.abort()
  }

  async onEvent(ev: EventEnvelope): Promise<void> {
    if (ev.type === "server.connected") {
      this.setConnection({ ...this.connection, status: "connected", message: undefined })
      // The folder on screen loads first; the others wait their turn, so a reconnect does not open a dozen requests
      // per folder at the same instant. The connection shows as connected meanwhile.
      const stagger = this.active ? 0 : (this.opts.syncStaggerMs ?? 0)
      if (stagger > 0) await new Promise((r) => setTimeout(r, stagger))
      await this.sync({ force: true })
      return
    }
    if (ev.type === "location.shutdown") {
      if (ev.location?.directory && !this.isListed(ev.location.directory)) return
      const stagger = this.active ? 0 : (this.opts.syncStaggerMs ?? 0)
      if (stagger > 0) await new Promise((r) => setTimeout(r, stagger))
      await this.sync({ force: true })
      return
    }
    if (!this.belongs(ev)) return
    try {
      // Most frames of a busy stream (deltas of a session another folder shows) change nothing here: a snapshot and a
      // webview post for them is what made a multi-root window expensive.
      const changed = await this.apply(ev)
      if (changed) this.emit()
    } finally {
      // A failure while updating the view must not swallow the notification for this event (a turn end that never
      // reaches the notifier). The error still reaches the stream loop.
      this.opts.onEvent?.(ev)
    }
    for (const o of this.observers) o.event?.(ev)
  }

  /**
   * Whether an event is this window's business. Events of another project are ignored, but a session is ours through
   * its place in the window, not its folder: a worker can move to its own worktree (another folder) and keeps
   * streaming there, and its folder may be spelled differently than the workspace's.
   */
  private belongs(ev: EventEnvelope): boolean {
    const d = ev.data ?? {}
    const id = d.sessionID ?? d.form?.sessionID
    if (ev.type === "session.moved") {
      return (typeof id === "string" && this.listsSession(id)) || this.isListed(d.location?.directory)
    }
    if (id && this.listsSession(id)) return true
    // A worker this window has not listed yet: its `session.created` names the parent it belongs to.
    if ((ev.type === "session.created" || ev.type === "session.forked") && typeof d.parentID === "string" && this.listsSession(d.parentID)) return true
    const dir = ev.location?.directory
    return !dir || this.isListed(dir)
  }

  /** Apply one event. Returns true when something the view shows changed, so an irrelevant frame costs no snapshot. */
  private async apply(ev: EventEnvelope): Promise<boolean> {
    const d = ev.data ?? {}
    const sessionID: string | undefined = d.sessionID ?? d.form?.sessionID
    let changed = sessionID && ev.type.startsWith("session.") ? this.touchChild(sessionID, ev.created) : false
    switch (ev.type) {
      case "session.created":
      case "session.forked": {
        if (!this.client) return changed
        const s = await this.client.session.get({ sessionID: d.sessionID }).catch(() => undefined)
        if (!s) return changed
        if (isRoot(s)) {
          if (this.isListed(s.location?.directory)) {
            this.sessions = this.sort(upsertSession(this.sessions, s))
            changed = true
          }
        } else if (s.parentID && this.listsSession(s.parentID)) {
          // A worker belongs here through its parent, wherever it runs: it can move to its own worktree.
          this.children.set(s.id, s)
          // A project row reads this map, so a worker of a session that is not open still shows as running.
          if (this.sessions.some((root) => root.id === s.parentID)) {
            this.workerChildren.set(s.id, s.parentID)
            this.workerChildrenTick++
          }
          changed = true
        }
        break
      }
      case "session.renamed":
        this.sessions = this.sessions.map((s) => (s.id === d.sessionID ? { ...s, title: d.title } : s))
        if (this.children.has(d.sessionID)) this.children.set(d.sessionID, { ...this.children.get(d.sessionID)!, title: d.title })
        changed = true
        break
      case "mcp.status.changed":
        this.mcp.statusChanged()
        changed = true
        break
      case "command.updated":
        this.catalog.invalidateCommands()
        void this.loadCommands()
        changed = true
        break
      case "skill.updated":
        this.catalog.invalidateSkills()
        changed = true
        break
      case "agent.updated":
      case "config.updated":
      case "model.updated":
      case "provider.updated":
      case "integration.updated":
      case "credential.updated":
      case "credential.switched":
      case "models-dev.refreshed": {
        // The state changes once the reload has answered; it emits then. An event without a location reaches every
        // folder of the window at once, so the folders in the background wait their turn as they do on a reconnect.
        const directory = ev.location?.directory
        const parts = catalogParts(ev.type, !!directory)
        if (parts && this.ownsLocation(directory)) this.reloads.request(parts, directory || this.active ? 0 : (this.opts.syncStaggerMs ?? 0))
        break
      }
      case "shell.created": {
        const info = d.info
        if (info?.id) {
          this.shells.set(info.id, { sessionID: typeof info.metadata?.sessionID === "string" ? info.metadata.sessionID : undefined, running: info.status === "running" })
          changed = true
        }
        break
      }
      case "shell.exited": {
        const sh = this.shells.get(d.id)
        if (sh) {
          this.shells.set(d.id, { ...sh, running: false })
          changed = true
        }
        break
      }
      case "shell.deleted":
        this.shells.delete(d.id)
        changed = true
        break
      case "session.deleted":
        await this.forget(d.sessionID)
        changed = true
        break
      case "session.archived":
      case "session.unarchived":
        await this.loadSessions()
        changed = true
        break
      case "session.moved": {
        const targetDir: string | undefined = d.location?.directory ?? ev.location?.directory
        const listedTarget = this.isListed(targetDir)
        const listedSession = !!sessionID && this.listsSession(sessionID)
        if (!listedTarget && !listedSession) break
        const isFolderRoot = sameDirectory(targetDir, this.dir) || sameDirectory(targetDir, this.opts.directory)
        if (isFolderRoot && typeof d.projectID === "string" && d.projectID) {
          this.setProjectID(d.projectID, "session.moved")
        }
        if (sessionID && listedTarget) {
          const patch = (s: SessionInfo): SessionInfo =>
            s.id === sessionID
              ? {
                  ...s,
                  ...(typeof d.projectID === "string" && d.projectID ? { projectID: d.projectID } : {}),
                  ...(d.location?.directory ? { location: { ...s.location, directory: d.location.directory } } : {}),
                }
              : s
          this.sessions = this.sessions.map(patch)
          this.archived = this.archived.map(patch)
          const child = this.children.get(sessionID)
          if (child) this.children.set(sessionID, patch(child))
          changed = true
        }
        this.scheduleMovedRefresh()
        break
      }
      case "session.viewed": {
        // Any client opened the session: its last turn is seen everywhere. `updated` does not move.
        const idle = typeof d.idle === "number" ? d.idle : undefined
        if (idle) {
          this.applyViewed(d.sessionID, idle)
          changed = true
        }
        break
      }
      case "session.idle": {
        // The turn's end stamp, as the server stores it. Keeping it here means the unread rule and the `session.view`
        // call that follows agree on the same moment.
        const at = ev.created
        if (!at) break
        this.sessions = this.sessions.map((s) => (s.id === d.sessionID && (s.time.idle ?? 0) < at ? { ...s, time: { ...s.time, idle: at } } : s))
        changed = true
        if (d.sessionID === this.currentSessionID && this.visible) this.markViewed(d.sessionID, at)
        break
      }
      case "session.agent.selected":
        this.sessions = this.sessions.map((s) => (s.id === d.sessionID ? { ...s, agent: d.agent } : s))
        changed = true
        break
      case "session.model.selected":
        this.sessions = this.sessions.map((s) => (s.id === d.sessionID ? { ...s, model: d.model } : s))
        // A worker's own model change shows in the panel too.
        if (this.children.has(d.sessionID)) this.children.set(d.sessionID, { ...this.children.get(d.sessionID)!, model: d.model })
        changed = true
        break
      case "session.execution.started":
        this.setRunning(d.sessionID, true)
        this.touch(d.sessionID, ev.created)
        if (this.children.has(d.sessionID)) this.unhideRunning()
        changed = true
        break
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted": {
        this.setRunning(d.sessionID, false)
        this.touch(d.sessionID, ev.created)
        const outcome = ev.type === "session.execution.succeeded" ? "succeeded" : ev.type === "session.execution.failed" ? "failed" : "interrupted"
        // The root record keeps the turn's result and end stamp, so the pane can say "New reply" or "Failed" without
        // waiting for a list reload (`session.idle` carries the same stamp).
        const ended = (s: SessionInfo): SessionInfo => (s.id === d.sessionID ? { ...s, outcome, time: { ...s.time, idle: ev.created ?? s.time.idle } } : s)
        this.sessions = this.sessions.map(ended)
        this.archived = this.archived.map(ended)
        const child = this.children.get(d.sessionID)
        if (child) this.children.set(child.id, { ...child, outcome })
        changed = true
        // A turn ended: the server's shell list is the truth. A lost `shell.exited`/`shell.deleted` (a stalled stream)
        // must not leave the terminal badge counting a command that is gone.
        if (d.sessionID === this.currentSessionID) {
          this.refreshShells()
          // The user is looking at this session: the turn that just ended is already seen. `session.idle` usually
          // carries the exact stamp; this is the fallback when a server sends only the execution event.
          if (this.visible) this.markViewed(d.sessionID, ev.created)
        }
        break
      }
      case "permission.asked":
        this.permissions.set(d.sessionID, [...(this.permissions.get(d.sessionID) ?? []).filter((p) => p.id !== d.id), d as PermissionRequest])
        changed = true
        break
      case "permission.replied":
        this.permissions.set(
          d.sessionID,
          (this.permissions.get(d.sessionID) ?? []).filter((p) => p.id !== d.requestID),
        )
        changed = true
        break
      case "form.created":
        if (d.form?.sessionID === GLOBAL_FORM) {
          this.globalForms = [...this.globalForms.filter((f) => f.id !== d.form.id), d.form as FormInfo]
          changed = true
        } else if (d.form) {
          this.forms.set(d.form.sessionID, [...(this.forms.get(d.form.sessionID) ?? []).filter((f) => f.id !== d.form.id), d.form as FormInfo])
          changed = true
        }
        break
      case "form.replied":
      case "form.cancelled":
        if (d.sessionID === GLOBAL_FORM) {
          this.globalForms = this.globalForms.filter((f) => f.id !== d.id)
          changed = true
          break
        }
        this.forms.set(
          d.sessionID,
          (this.forms.get(d.sessionID) ?? []).filter((f) => f.id !== d.id),
        )
        changed = true
        break
    }
    if (sessionID && sessionID === this.currentSessionID && ev.type.startsWith("session.")) {
      changed = this.feed.apply(ev) || changed
      // A prompt dropped after a cancel that the server delivered after all: its text is only in the history.
      if (this.feed.takeLostDelivery() && this.client) {
        await this.reloadTranscript(this.client, sessionID)
        changed = true
      }
    }
    return changed
  }

  /** Any event of a worker is a sign of life: the Background row's "quiet for …" counts from the last one. */
  private touchChild(id: string, at: number | undefined): boolean {
    const child = this.children.get(id)
    const when = at || Date.now()
    if (child && when > child.time.updated) {
      this.children.set(id, { ...child, time: { ...child.time, updated: when } })
      return true
    }
    return false
  }

  private touch(id: string, at: number | undefined) {
    if (!at) return
    this.sessions = this.sort(this.sessions.map((s) => (s.id === id ? { ...s, time: { ...s.time, updated: at } } : s)))
  }

  private sort(list: SessionInfo[]) {
    return [...list].sort((a, b) => b.time.updated - a.time.updated)
  }

  /* ----------------------------------------------------------------- sync */

  /** Events are live-only, so everything that can change while disconnected is refetched. */
  async sync(opts: { force?: boolean; unscopedFallback?: boolean } = {}): Promise<void> {
    const client = this.client
    if (!client) return
    try {
      await this.resolveDirectory(client, opts.force ?? false)
      this.catalog.invalidateCommands()
      this.catalog.invalidateSkills()
      // This loads the whole catalog: a reload still waiting or in flight is superseded and must not write over it.
      this.reloads.cancel()
      this.cancelMovedRefresh()
      await Promise.all([
        this.loadSessions({ unscopedFallback: opts.unscopedFallback }),
        this.loadPending(client),
        this.loadCatalog(client),
        this.loadShells(client),
        this.catalog.loadCommands(client, this.dir, this.opts.log),
        this.mcp.refresh(),
      ])
      const first = !this.synced
      this.synced = true
      if (first) {
        const remembered = this.opts.storage?.get(LAST_SESSION_KEY)
        this.target = initialTarget(
          this.sessions.map((s) => s.id),
          typeof remembered === "string" ? remembered : undefined,
        )
      }
      // A folder in the background has no chat to fill: its transcript is loaded when the view switches to it.
      if (this.target.kind === "session" && this.active) await this.loadView(this.target.id)
      else if (this.target.kind !== "session") this.children.clear()
      // A transcript that failed to load keeps its error: the user acts on it, a background refetch does not hide it.
      if (!this.feed.loadError) this.error = undefined
    } catch (e) {
      this.setConnection({ ...this.connection, status: "error", message: message(e) })
    }
    this.emitNow()
    for (const o of this.observers) o.resync?.()
  }

  /**
   * Re-resolve the folder's server location/project and reload its session lists. Used by the VS Code sessions pane
   * refresh button so a git init/remote change heals without reloading the window.
   */
  async refreshSessions(opts: { unscopedFallback?: boolean } = {}): Promise<void> {
    const client = this.client
    if (!client) return
    try {
      await this.resolveDirectory(client, true)
      this.cancelMovedRefresh()
      await this.loadSessions({ unscopedFallback: opts.unscopedFallback ?? true })
      this.emitNow()
    } catch (e) {
      this.opts.log?.(`Refreshing sessions failed for ${this.opts.directory}: ${message(e)}`)
    }
  }

  /**
   * Ask the server how it spells this folder. Session lists filter on the exact stored path, so on Windows a
   * `d:\\Work` from VS Code would miss sessions stored under `D:\\Work`. Older servers without `location.get` keep the
   * workspace path.
   */
  private async resolveDirectory(client: OpenCodeClient, force = false): Promise<void> {
    if (!this.opts.directory || (!force && this.serverDirectory)) return
    try {
      const info = await client.location.get({ location: { directory: this.opts.directory } })
      if (this.client !== client) return
      // Prefer the project's spelling: a server can echo VS Code's `d:\…` while the project and its older sessions are
      // stored under `D:\…` (seen on Windows, 2026-11-06). New sessions then join the old ones.
      const project = info?.project
      if (typeof project?.directory === "string" && sameDirectory(project.directory, this.opts.directory)) {
        this.serverDirectory = project.directory
      } else if (typeof info?.directory === "string" && sameDirectory(info.directory, this.opts.directory)) {
        this.serverDirectory = info.directory
      }
      const locProjectID = typeof project?.id === "string" && project.id ? project.id : undefined
      // If sessions already revealed a newer projectID while location.get still returns the same stale id, keep the
      // adopted projectID; only overwrite when no projectID is known yet or location.get itself reports a new change.
      if (locProjectID && (!this.projectID || (this.lastLocationProjectID !== undefined && locProjectID !== this.lastLocationProjectID))) {
        this.setProjectID(locProjectID, "location.get")
      }
      if (locProjectID) this.lastLocationProjectID = locProjectID
      this.opts.log?.(`Folder ${this.opts.directory} → server location ${info?.directory ?? "?"} (project ${info?.project?.id ?? "?"} at ${info?.project?.directory ?? "?"})`)
    } catch (e) {
      this.opts.log?.(`location.get failed for ${this.opts.directory}: ${message(e)}. Using the folder path as is.`)
    }
  }

  private setProjectID(next: string | undefined, reason: string): void {
    const id = typeof next === "string" && next ? next : undefined
    if (!id || id === this.projectID) return
    const prev = this.projectID
    this.projectID = id
    if (prev) this.opts.log?.(`Folder ${this.opts.directory} project changed: ${prev} → ${id} (${reason})`)
    this.opts.onProjectID?.(id)
  }

  private adoptProjectID(sessions: readonly SessionInfo[]): void {
    let newest: SessionInfo | undefined
    for (const s of sessions) {
      if (typeof s.projectID !== "string" || !s.projectID) continue
      if (!newest || (s.time?.updated ?? 0) > (newest.time?.updated ?? 0)) newest = s
    }
    if (newest) this.setProjectID(newest.projectID, "session.list")
  }

  private scheduleMovedRefresh(): void {
    this.movedPending = true
    if (this.movedTimer) clearTimeout(this.movedTimer)
    this.movedTimer = setTimeout(() => {
      this.movedTimer = undefined
      void this.runMovedRefresh()
    }, SESSION_MOVED_MS)
  }

  private cancelMovedRefresh(): void {
    this.movedEpoch++
    this.movedPending = false
    if (this.movedTimer) clearTimeout(this.movedTimer)
    this.movedTimer = undefined
  }

  private async runMovedRefresh(): Promise<void> {
    if (this.movedRunning || !this.movedPending || !this.client) return
    this.movedPending = false
    this.movedRunning = true
    const epoch = this.movedEpoch
    try {
      await this.loadSessions()
    } catch (e) {
      this.opts.log?.(`Refreshing sessions after move failed for ${this.opts.directory}: ${message(e)}`)
    } finally {
      this.movedRunning = false
      if (this.movedPending && !this.movedTimer && this.movedEpoch === epoch && this.client) this.scheduleMovedRefresh()
    }
  }

  /** Background shells of this project (`shell.list`). A server without it just has none to show. */
  private async loadShells(client: OpenCodeClient): Promise<void> {
    try {
      const res = await client.shell.list({ location: { directory: this.dir } })
      this.shells = new Map(res.data.map((i) => [i.id, { sessionID: typeof i.metadata?.sessionID === "string" ? i.metadata.sessionID : undefined, running: i.status === "running" }]))
    } catch {
      this.shells = new Map()
    }
  }

  private refreshShells(): void {
    const client = this.client
    if (!client) return
    void this.loadShells(client).then(() => this.emit())
  }

  /** Children of a session: `session.list({ parentID })`. Live `session.created` events keep the map current afterwards. */
  private async loadChildren(client: OpenCodeClient, parentID: string): Promise<void> {
    try {
      // The parent id alone picks the children; no folder filter, so a differently spelled path cannot hide them.
      const res = await client.session.list({ parentID, limit: CHILD_PAGE })
      for (const [id, c] of this.children) if (c.parentID === parentID) this.children.delete(id)
      for (const c of res.data) if (c.parentID === parentID) this.children.set(c.id, c)
      // Hidden keys of children the server no longer has are dropped (only when the list is complete).
      this.setHidden(
        pruneHidden(
          this.hidden,
          parentID,
          res.data.map((c) => c.id),
          res.data.length < CHILD_PAGE,
        ),
      )
    } catch {
      // Older server or a transient error: the Background row then relies on the tool lines alone.
    }
  }

  /** Children that are executing now (so a background worker shows as running after its tool call returned). */
  private async refreshChildRunning(client: OpenCodeClient): Promise<void> {
    try {
      const active = await client.session.active()
      for (const id of this.children.keys()) this.setRunning(id, !!active[id])
      // Workers of sessions that are not open: their row's indicator reads the same running set.
      for (const id of this.workerChildren.keys()) this.setRunning(id, !!active[id])
    } catch {
      // keep what events told us
    }
  }

  /** A session belongs in this window's list: started in this folder or a folder inside it (any spelling). */
  private isListed(directory: string | undefined): boolean {
    return withinDirectory(directory, this.dir) || withinDirectory(directory, this.opts.directory)
  }

  private async fetchListedSessions(
    client: OpenCodeClient,
    projectID: string | undefined,
    opts: { archived?: boolean; unscopedFallback?: boolean } = {},
  ): Promise<{ matched: SessionInfo[]; merged: SessionInfo[]; scopedData: SessionInfo[]; byDirData?: SessionInfo[]; usedUnscoped: boolean }> {
    const scope = projectID ? { project: projectID } : { directory: this.dir }
    const archivedFilter = opts.archived ? { archived: true } : {}
    const [scoped, byDir] = await Promise.all([
      client.session.list({ ...scope, ...archivedFilter, parentID: null, limit: 200 }),
      projectID ? client.session.list({ directory: this.dir, ...archivedFilter, parentID: null, limit: 200 }).catch(() => undefined) : undefined,
    ])
    let merged = mergeSessions(scoped.data, byDir?.data)
    let matched = merged.filter((s) => isRoot(s) && this.isListed(s.location?.directory))
    let usedUnscoped = false
    // Unscoped fallback avoids expensive 200-session dumps on empty POSIX folders during normal syncs; Windows path
    // casing and explicit manual refresh still recover via unscoped listing when scoped lookups return nothing.
    if (matched.length === 0 && (isWindowsPath(this.dir) || opts.unscopedFallback)) {
      const unscoped = await client.session.list({ ...archivedFilter, parentID: null, limit: 200 })
      merged = mergeSessions(merged, unscoped.data)
      matched = merged.filter((s) => isRoot(s) && this.isListed(s.location?.directory))
      usedUnscoped = true
    }
    return { matched, merged, scopedData: scoped.data, byDirData: byDir?.data, usedUnscoped }
  }

  private async loadSessions(opts: { unscopedFallback?: boolean } = {}): Promise<void> {
    const client = this.client
    if (!client) return
    const seq = ++this.loadSessionsSeq
    const previousProjectID = this.projectID
    const unscopedFallback = opts.unscopedFallback ?? false
    const scope = previousProjectID ? { project: previousProjectID } : { directory: this.dir }
    const [activeResult, active, all, archivedResult] = await Promise.all([
      this.fetchListedSessions(client, previousProjectID, { unscopedFallback }),
      client.session.active(),
      // Children (workers) of any of this project's sessions. One extra list, because the server has no children-only
      // endpoint and a running worker is always recent; without it an idle parent looks finished while its workers run.
      client.session.list({ ...scope, limit: 200 }).catch(() => undefined),
      this.showArchived ? this.fetchListedSessions(client, previousProjectID, { archived: true, unscopedFallback }) : undefined,
    ])
    if (this.client !== client || seq !== this.loadSessionsSeq) return

    let children = all?.data
    if (activeResult.usedUnscoped) {
      const unscopedChildren = await client.session.list({ limit: 200 }).catch(() => undefined)
      if (this.client !== client || seq !== this.loadSessionsSeq) return
      if (unscopedChildren) children = mergeSessions(children, unscopedChildren.data)
    }

    this.sessions = this.sort(activeResult.matched)
    if (archivedResult) this.archived = this.sort(archivedResult.matched)
    // Adopt projectID once across active + archived sessions so newer archived sessions cannot flip projectID twice.
    this.adoptProjectID(archivedResult ? [...this.sessions, ...this.archived] : this.sessions)

    const adoptedNewProject = !!this.projectID && this.projectID !== previousProjectID
    const hasWorktreeSession = activeResult.matched.some((s) => !sameDirectory(s.location?.directory, this.dir))
    // When previousProjectID was undefined, `all` already queried `{ directory: this.dir }`; only fetch project-scoped
    // children if projectID changed from a prior projectID or if sessions live in nested worktrees.
    if (adoptedNewProject && !activeResult.usedUnscoped && (previousProjectID !== undefined || hasWorktreeSession)) {
      const updatedChildren = await client.session.list({ project: this.projectID, limit: 200 }).catch(() => undefined)
      if (this.client !== client || seq !== this.loadSessionsSeq) return
      if (updatedChildren) children = mergeSessions(children, updatedChildren.data)
    } else if (activeResult.byDirData && activeResult.byDirData.some((s) => isRoot(s) && this.isListed(s.location?.directory) && !activeResult.scopedData.some((p) => p.id === s.id))) {
      const dirChildren = await client.session.list({ directory: this.dir, limit: 200 }).catch(() => undefined)
      if (this.client !== client || seq !== this.loadSessionsSeq) return
      if (dirChildren) children = mergeSessions(children, dirChildren.data)
    }

    // A transient error keeps the previous map rather than dropping every indicator.
    if (children) {
      const listed = new Set(this.sessions.map((s) => s.id))
      const next = new Map<string, string>()
      for (const s of children) if (s.parentID && listed.has(s.parentID)) next.set(s.id, s.parentID)
      this.workerChildren = next
    }
    const others = [...new Set(activeResult.merged.filter((s) => !this.isListed(s.location?.directory)).map((s) => s.location?.directory))]
    this.opts.log?.(
      `Sessions: ${this.sessions.length} for this folder of ${activeResult.merged.length} listed for ${this.projectID ? `project ${this.projectID}` : this.dir}${others.length ? `; other folders: ${others.slice(0, 5).join(", ")}` : ""}`,
    )
    this.running = new Set(
      Object.keys(active).filter((id) => this.sessions.some((s) => s.id === id) || this.children.has(id) || this.workerChildren.has(id) || this.running.has(id) || id === this.currentSessionID),
    )
    this.runningTick++
    this.sessionsLoaded = true
    this.emit()
  }

  private async loadArchived(opts: { unscopedFallback?: boolean } = {}): Promise<void> {
    const client = this.client
    if (!client) return
    const result = await this.fetchListedSessions(client, this.projectID, { archived: true, unscopedFallback: opts.unscopedFallback })
    if (this.client !== client) return
    this.archived = this.sort(result.matched)
    this.adoptProjectID([...this.sessions, ...this.archived])
  }

  private async loadPending(client: OpenCodeClient): Promise<void> {
    const location = { directory: this.dir }
    const [perms, forms] = await Promise.all([client.permission.request.list({ location }), client.form.list({ location })])
    this.permissions = new Map()
    for (const p of perms.data) this.permissions.set(p.sessionID, [...(this.permissions.get(p.sessionID) ?? []), p])
    this.forms = new Map()
    this.globalForms = forms.data.filter((f) => f.sessionID === GLOBAL_FORM)
    for (const f of forms.data) if (f.sessionID !== GLOBAL_FORM) this.forms.set(f.sessionID, [...(this.forms.get(f.sessionID) ?? []), f])
  }

  /**
   * Fetch the parts of the catalog asked for and keep them. Returns whether anything the view shows changed. Nothing is
   * written when the answer is stale: the client changed, the controller detached, or a full sync superseded this load
   * (`epoch`). The default model and the config are optional extras: a failed `model.default` or `config.get` keeps the
   * previous value instead of dropping the user's defaults for one bad answer.
   */
  private async loadCatalog(client: OpenCodeClient, parts: Iterable<CatalogPart> = ALL_PARTS, epoch = this.reloads.epoch): Promise<boolean> {
    const want = new Set(parts)
    const location = { directory: this.dir }
    const optional = <T>(p: Promise<T>) => p.catch((e: unknown) => (this.opts.log?.(`Loading OpenCode defaults failed: ${message(e)}. Keeping the previous ones.`), undefined))
    const [agents, models, providers, def, config] = await Promise.all([
      want.has("agents") ? client.agent.list({ location }) : undefined,
      want.has("models") ? client.model.list({ location }) : undefined,
      want.has("providers") ? client.provider.list({ location }) : undefined,
      want.has("defaultModel") ? optional(client.model.default({ location })) : undefined,
      want.has("config") ? optional(client.config.get({ location })) : undefined,
    ])
    if (this.client !== client || epoch !== this.reloads.epoch) return false
    const before = this.catalogState()
    if (agents) {
      this.agentModels = new Map(agents.data.flatMap((a) => (agentModel(a) ? [[a.id, agentModel(a)!] as const] : [])))
      this.agents = primaryAgents(agents.data).map((a) => ({ id: a.id, name: a.name, description: a.description, ...(this.agentModels.has(a.id) ? { model: this.agentModels.get(a.id) } : {}) }))
    }
    // Only what the pickers need. Provider settings, headers and keys never leave this method.
    if (models)
      this.models = models.data.map((m) => ({
        id: m.id,
        modelID: m.modelID,
        providerID: m.providerID,
        name: m.name,
        enabled: m.enabled,
        status: m.status,
        variants: m.variants.map((v) => ({ id: v.id })),
        input: m.capabilities?.input,
        ...(m.limit?.context ? { contextLimit: m.limit.context } : {}),
      }))
    if (providers) this.providers = providers.data.map((p) => ({ id: p.id, name: p.name }))
    if (def) this.defaultModel = def.data ? { id: def.data.id, providerID: def.data.providerID } : undefined
    if (config) {
      this.configModel = configuredModel(config)
      this.configAgent = readDefaultAgent(config)
    }
    this.defaultAgent = this.configAgent ?? this.agents.find((a) => a.id === "build")?.id ?? this.agents[0]?.id
    const after = this.catalogState()
    const changed = !sameValue(before, after)
    // A list that did not really change keeps its old reference, so the view's diff has nothing to send for it.
    if (sameValue(before.agents, after.agents)) this.agents = before.agents
    if (sameValue(before.models, after.models)) this.models = before.models
    if (sameValue(before.providers, after.providers)) this.providers = before.providers
    return changed
  }

  private catalogState() {
    return {
      agents: this.agents,
      agentModels: [...this.agentModels],
      models: this.models,
      providers: this.providers,
      defaultModel: this.defaultModel,
      configModel: this.configModel,
      defaultAgent: this.defaultAgent,
    }
  }

  /**
   * A catalog event concerns this folder: it names exactly this folder (in any spelling), or no folder at all (a
   * credential or the models.dev list changed for every location). A subfolder that is a workspace folder of its own
   * has its own controller, which reloads for it. A change to the global `~/.config/opencode` reaches every location
   * the server has open, each with its own folder, so every folder of a window reloads once for it.
   */
  private ownsLocation(directory: string | undefined): boolean {
    return !directory || sameDirectory(directory, this.dir) || sameDirectory(directory, this.opts.directory)
  }

  /** One reload for a burst of catalog events, emitting only when the lists or defaults really changed. */
  private async reloadCatalog(parts: ReadonlySet<CatalogPart>, epoch: number): Promise<void> {
    const client = this.client
    if (!client) return
    try {
      if (await this.loadCatalog(client, parts, epoch)) this.emit()
    } catch (e) {
      this.opts.log?.(`Reloading agents and models failed: ${message(e)}. Keeping the previous lists.`)
    }
  }

  /** Load the transcript since the last compaction, the children (workers) and any staged revert. */
  private async loadView(id: string): Promise<void> {
    const client = this.client
    if (!client) return
    this.restore = undefined
    this.children.clear()
    await this.feed.load(client, id)
    if (this.currentSessionID !== id) return
    // The transcript's error lives exactly as long as its load: shown while it fails, gone once the session loads.
    this.setTranscriptError(this.feed.loadError)
    await Promise.all([this.loadChildren(client, id), this.loadRevert(client, id)])
    await this.refreshChildRunning(client)
    this.unhideRunning()
    this.emitNow()
  }

  /**
   * Show or take away the transcript's own error. Other errors (a failed send, an MCP action) are left alone: only the
   * message this method put on screen is taken away again.
   */
  private setTranscriptError(text: string | undefined): void {
    if (text === this.transcriptError) return
    if (text) this.error = text
    else if (this.error === this.transcriptError) this.error = undefined
    this.transcriptError = text
  }

  /** A session that was left with a staged rollback shows its bar again (`Session.Info.revert`). */
  private async loadRevert(client: OpenCodeClient, id: string): Promise<void> {
    try {
      const info = await client.session.get({ sessionID: id })
      const revert = revertFromServer(info.revert as never)
      if (revert) this.feed.view = { ...this.feed.view, revert }
    } catch {
      // No revert info: the transcript is shown as is.
    }
  }

  /**
   * A session is gone from the server (`session.deleted`, or our own confirmed delete): drop everything we keep for it.
   * Safe to run twice (the event follows our own delete), and the session on screen falls back to the default target.
   * The only per-session state besides the lists is the hidden-worker map and the remembered last session; the draft
   * text and model pins are not keyed by session.
   */
  private async forget(id: string): Promise<void> {
    const gone = new Set([id])
    for (const [cid, c] of this.children) if (c.parentID === id) gone.add(cid)
    for (const [cid, parentID] of this.workerChildren) if (cid === id || parentID === id) gone.add(cid)
    this.sessions = this.sessions.filter((s) => s.id !== id)
    this.archived = this.archived.filter((s) => s.id !== id)
    for (const g of gone) {
      this.setRunning(g, false)
      this.permissions.delete(g)
      this.forms.delete(g)
      this.children.delete(g)
      this.workerChildren.delete(g)
    }
    this.setHidden(forgetSession(this.hidden, id))
    if (this.opts.storage?.get(LAST_SESSION_KEY) === id) this.opts.storage.set(LAST_SESSION_KEY, undefined)
    if (this.currentSessionID === id) await this.showDefaultTarget()
  }

  private async showDefaultTarget() {
    const first = this.sessions[0]
    if (first) await this.open(first.id)
    else this.openDraft()
  }

  /* -------------------------------------------------------------- actions */

  async dispatch(action: Action): Promise<void> {
    // Refreshing the popup's lists is not something the user did: it must not wipe an error they have not read yet.
    if (action.type !== "dismissError" && action.type !== "ready" && action.type !== "loadCommands" && action.type !== "loadSkills" && action.type !== "enhanceCancel") this.error = undefined
    try {
      switch (action.type) {
        case "ready":
          this.emitNow()
          return
        case "openSession":
          return await this.open(action.id)
        case "newDraft":
          return this.newDraft(action.hasText)
        case "send":
          return await this.send(action.text, action.files, action.skills)
        case "stop":
          return await this.stop()
        case "stopWorker":
          return await this.stopWorker(action.sessionID)
        case "stopShell":
          return await this.stopShell(action.shellID)
        case "queued":
          return await this.queuedAction(action.inboxID, action.op)
        case "rename":
          return await this.rename(action.id, action.title)
        case "togglePin":
          return this.togglePin(action.key)
        case "deleteSession":
          return await this.deleteSession(action.sessionID)
        case "archiveSession":
          return await this.archiveSession(action.sessionID, action.archived)
        case "hideWorkers":
          return this.hideWorkers(action.keys)
        case "revert":
          return await this.revert(action.messageID)
        case "redo":
          return await this.redo()
        case "compact":
          return await this.compact()
        case "fork":
          return await this.fork()
        case "loadCommands":
          return await this.loadCommands()
        case "loadSkills":
          if (await this.catalog.loadSkills(this.need(), this.dir, this.opts.log)) this.emitNow()
          return
        case "mcp":
          return await this.mcpAction(action)
        case "loadEarlier":
          return await this.loadEarlier()
        case "trimCompacted":
          this.feed.trim()
          this.emitNow()
          return
        case "pickAgent":
          return await this.pickAgent(action.id)
        case "pickModel":
          return await this.pickModel(action.model)
        case "enhance":
          return await this.enhanceText(action.mode, action.text)
        case "enhanceCancel":
          return this.enhanceCancel()
        case "pickEnhanceModel":
          return this.pickEnhanceModel(action.model)
        case "permission":
          await this.need().permission.reply({ sessionID: action.sessionID, requestID: action.requestID, decision: action.decision })
          return
        case "formReply": {
          const form = this.currentForm()
          if (form) await this.settleForm(form, () => this.need().session.form.reply({ sessionID: form.sessionID, formID: form.id, answer: action.answer }, this.formOptions(form)))
          return
        }
        case "formCancel": {
          const form = this.currentForm()
          if (form) await this.settleForm(form, () => this.need().session.form.cancel({ sessionID: form.sessionID, formID: form.id }, this.formOptions(form)))
          return
        }
        case "toggleArchived":
          this.showArchived = !this.showArchived
          if (this.showArchived) await this.loadArchived()
          this.emitNow()
          return
        case "refresh":
          return await this.sync({ force: true, unscopedFallback: true })
        case "dismissError":
          this.emitNow()
          return
      }
    } catch (e) {
      this.sending = false
      this.error = message(e)
      this.emitNow()
    }
  }

  private need(): OpenCodeClient {
    if (!this.client) throw new Error("Not connected to OpenCode")
    return this.client
  }

  /** The current session's own question first, else a folder-wide one (an MCP tool asking for permission). */
  private currentForm(): FormInfo | undefined {
    const id = this.currentSessionID
    return (id ? this.forms.get(id)?.[0] : undefined) ?? this.globalForms[0]
  }

  /** A global form lives in a folder, not a session: the server finds it only with the folder in this header. */
  private formOptions(form: FormInfo): { headers: Record<string, string> } | undefined {
    return form.sessionID === GLOBAL_FORM ? { headers: { "x-opencode-directory": encodeURIComponent(this.dir) } } : undefined
  }

  /**
   * Send a reply or a cancel. A form the server no longer has (answered elsewhere, or expired) is dropped here, so the
   * prompt does not stay on screen with a Submit that can never succeed.
   */
  private async settleForm(form: FormInfo, send: () => Promise<unknown>): Promise<void> {
    try {
      await send()
    } catch (e) {
      if (!isGone(e)) throw e
    }
    if (form.sessionID === GLOBAL_FORM) this.globalForms = this.globalForms.filter((f) => f.id !== form.id)
    else
      this.forms.set(
        form.sessionID,
        (this.forms.get(form.sessionID) ?? []).filter((f) => f.id !== form.id),
      )
    this.emitNow()
  }

  async open(id: string): Promise<void> {
    // A load that failed is retried: its empty view must not pass for an empty session (the session on screen would
    // stay blank for as long as the window lives).
    if (this.target.kind === "session" && this.target.id === id && this.feed.view.loaded && !this.feed.loadError) {
      // The same session again (a row clicked, a link followed): the user is looking at it, whatever ended since.
      this.markViewed(id)
      return
    }
    this.opening = id
    try {
      this.target = { kind: "session", id }
      this.opts.storage?.set(LAST_SESSION_KEY, id)
      await this.loadView(id)
      this.markViewed(id)
    } finally {
      if (this.opening === id) this.opening = undefined
    }
  }

  /**
   * The chat view went on or off screen (VS Code's `onDidChangeVisibility`, the phone's pause/resume). Coming back is
   * a look at the session on screen, so a turn that finished while the view was hidden stops being "New reply". Also
   * called on every bind, so a folder switched back to marks what finished in the meantime. `markViewed` itself is a
   * no-op when the last turn is already seen.
   */
  setVisible(visible: boolean): void {
    this.visible = visible
    if (visible && this.target.kind === "session") this.markViewed(this.target.id)
  }

  /**
   * The chat view switched to this folder (or away from it). Every folder's controller stays attached so sessions,
   * notifications and running state keep working, but only the folder on screen loads its transcript: nine folders
   * loading at startup put nine slow requests on the server at once, and a busy server closes one after ten seconds.
   * A folder that comes on screen loads what it skipped.
   */
  setActive(active: boolean): void {
    if (this.active === active) return
    this.active = active
    // In a microtask: the host switches the folder and opens the clicked row in the same tick, and that row's session is
    // the one to load. A plain switch has no `open` by then and loads the session this folder remembers.
    if (active) void Promise.resolve().then(() => this.loadPendingView())
  }

  /** The transcript of the session on screen, when this folder never loaded one (it started in the background). */
  private async loadPendingView(): Promise<void> {
    const id = this.currentSessionID
    if (!id || !this.client || this.feed.loading) return
    // A session is being opened in this folder right now: that load is the one the user asked for. Loading the
    // remembered session first would send its requests too and throw the answer away.
    if (this.opening) return
    if (this.feed.view.loaded && !this.feed.loadError) return
    await this.loadView(id)
  }

  /**
   * Tell the server the session's last finished turn has been seen (`session.view`), so "unread" clears in every
   * client: the editor, the phone's drawer and OpenCode's own UI. Best effort, and never twice for the same turn: a
   * view stamp must not interrupt opening the transcript or an incoming event.
   */
  private markViewed(id: string, idle?: number): void {
    const client = this.client
    if (!client) return
    const session = this.sessions.find((s) => s.id === id) ?? this.archived.find((s) => s.id === id)
    const at = idle ?? session?.time.idle
    if (!at || (session && (session.time.viewed ?? 0) >= at)) return
    this.applyViewed(id, at)
    // The row clears now, not on the server's `session.viewed` echo: the pane and the drawer read the controller.
    this.emit()
    void client.session.view({ sessionID: id, idle: at }).catch(() => undefined)
  }

  /** Record a view stamp locally (never backwards), so the row clears without waiting for the event or a reload. */
  private applyViewed(id: string | undefined, idle: number): void {
    if (!id) return
    const seen = (s: SessionInfo): SessionInfo => (s.id === id && (s.time.viewed ?? 0) < idle ? { ...s, time: { ...s.time, viewed: idle } } : s)
    this.sessions = this.sessions.map(seen)
    this.archived = this.archived.map(seen)
  }

  private openDraft() {
    this.target = { kind: "draft" }
    this.draftAgent = undefined
    this.draftModels = new Map()
    this.feed.reset()
    this.children.clear()
    this.restore = undefined
    this.draftEpoch++
    this.emitNow()
  }

  /** `+` never creates a server session. It opens a local draft, or focuses the input if one is already open. */
  newDraft(hasText: boolean) {
    const plan = planNewSession(this.target, hasText)
    if (plan.action === "focus") {
      this.focusTick++
      this.emitNow()
    } else {
      this.openDraft()
      // `+` is a user action: the new draft's prompt box may take focus. Other paths into a draft (a session deleted
      // elsewhere) go through openDraft() alone and never ask for focus.
      this.focusTick++
      this.emitNow()
    }
  }

  /**
   * A prompt, or a server slash command (`/review args`) when the text names one we know. Unknown `/xyz` text is an
   * ordinary prompt. Client commands (`/undo`, …) never get here: the prompt box runs them itself.
   */
  private async send(text: string, files: PromptFile[] = [], skills: Array<{ id: string }> = []): Promise<void> {
    const body = text.trim()
    if (!body && files.length === 0) return
    const client = this.need()
    const slash = parseSlash(body)
    const command = slash && !isClientCommand(slash.name) && this.catalog.has(slash.name) ? slash : undefined
    const deliver = (sessionID: string) =>
      command
        ? client.session.command({ sessionID, name: command.name, text: command.args, ...filesInput(files), ...skillsInput(skills) })
        : client.session.prompt({ sessionID, text: body, ...filesInput(files), ...skillsInput(skills) })
    if (this.target.kind === "draft") {
      // First prompt of a draft: create the session, then prompt. This is the only place a session is created.
      this.sending = true
      this.emitNow()
      // The agent and model the footer shows, variant included, like OpenCode's web app: the session then keeps them.
      const created = await client.session.create({
        location: { directory: this.dir },
        agent: this.draftAgentNow() ?? null,
        model: this.shownModel(undefined) ?? null,
        // Marks a session a person started here, so the phone's notification service can tell it from an agent's own
        // probe session before any client has had the chance to view it.
        metadata: { ...CLIENT_METADATA },
      })
      this.sessions = this.sort(upsertSession(this.sessions, { ...created, location: created.location ?? { directory: this.dir } } as SessionInfo))
      this.target = { kind: "session", id: created.id }
      this.opts.storage?.set(LAST_SESSION_KEY, created.id)
      this.feed.startEmpty()
      this.children.clear()
      this.sentTick++
      try {
        await deliver(created.id)
      } finally {
        this.sending = false
        this.emitNow()
      }
      return
    }
    // The server commits a staged revert by itself when a prompt arrives (live-checked on 2.2.5): no commit call here.
    const id = this.target.id
    this.restore = undefined
    this.feed.trim()
    this.sentTick++
    this.emitNow()
    // No `delivery`: the server default is `steer`, so a prompt sent while the agent works joins the running turn at
    // its next step. Prompts queued by other clients still show, with Send now / Remove.
    await deliver(id)
  }

  /* ------------------------------------------------------ slash commands */

  /** The server's commands, for the popup. Cheap: cached for a few seconds. */
  private async loadCommands(): Promise<void> {
    if (!this.client) return
    if (await this.catalog.loadCommands(this.client, this.dir, this.opts.log)) this.emitNow()
  }

  /** `/compact`: the server queues it like a prompt (steer by default), so it also works while the agent runs. */
  private async compact(): Promise<void> {
    const id = this.currentSessionID
    const block = commandBlock("compact", { hasSession: !!id, running: false, revertStaged: false, canRevert: true })
    if (!id || block) throw new Error(block)
    await this.need().session.compact({ sessionID: id })
  }

  /** `/fork`: a new root session with this history (`fork` metadata), opened right away and added to the list. */
  private async fork(): Promise<void> {
    const id = this.currentSessionID
    if (!id) throw new Error(commandBlock("fork", { hasSession: false, running: false, revertStaged: false, canRevert: true }))
    let created: SessionInfo
    try {
      created = await this.need().session.fork({ sessionID: id })
    } catch (e) {
      throw isEmptySession(e) ? new Error("Nothing to fork yet.") : e
    }
    this.sessions = this.sort(upsertSession(this.sessions, { ...created, location: created.location ?? { directory: this.dir } } as SessionInfo))
    await this.open(created.id)
  }

  /**
   * `/export`: the session on screen as a file. Read-only — no prompt, no server state change. The hosts own the
   * format question and the save; this only reads the session and its whole history and builds the text. A running
   * session exports what has been written so far, like OpenCode's own export.
   */
  async exportSession(format: ExportFormat): Promise<{ filename: string; content: string; running: boolean }> {
    const id = this.currentSessionID
    if (!id) throw new Error("Nothing to export yet.")
    const client = this.need()
    const info = await client.session.get({ sessionID: id })
    const messages = await this.allMessages(client, id)
    const modelName = (model: { id?: string; providerID?: string }): string | undefined => this.models.find((m) => m.providerID === model.providerID && m.modelID === model.id)?.name
    const content = format === "json" ? exportJson(info, messages) : exportMarkdown(info, messages, { modelName })
    return { filename: exportFileName(info, format), content, running: this.running.has(id) }
  }

  /**
   * Every message of a session, oldest first. `message.list` pages with a cursor; the first page asks for `asc` and the
   * later ones only pass the cursor (the server refuses an order together with a cursor), which keeps that order.
   */
  private async allMessages(client: OpenCodeClient, sessionID: string): Promise<SessionMessageInfo[]> {
    const out: SessionMessageInfo[] = []
    let cursor: string | undefined
    for (;;) {
      const page = cursor ? await client.message.list({ sessionID, cursor, limit: EXPORT_PAGE }) : await client.message.list({ sessionID, order: "asc", limit: EXPORT_PAGE })
      out.push(...page.data)
      cursor = page.cursor.next ?? undefined
      if (!cursor) return out
    }
  }

  private async mcpAction(action: Extract<Action, { type: "mcp" }>): Promise<void> {
    switch (action.op) {
      case "open":
        return this.mcp.open()
      case "close":
        return this.mcp.close()
      case "refresh":
        return await this.mcp.refresh()
      case "cancelSignIn":
        return await this.mcp.cancelSignIn()
      case "toggle":
        return await this.mcp.toggle(action.server)
      case "signIn":
        return await this.mcp.signIn(action.server)
      case "signOut":
        return await this.mcp.signOut(action.server)
    }
  }

  /** Send a queued prompt now (it joins the running turn at the next step) or remove it from the queue. */
  private async queuedAction(inboxID: string, op: "steer" | "cancel"): Promise<void> {
    const id = this.currentSessionID
    if (!id) return
    const client = this.need()
    if (op === "steer") {
      await client.session.inbox.update({ sessionID: id, inboxID, delivery: "steer" })
      return
    }
    // A second click while the first request is out must not send a second cancel.
    if (this.cancelling.has(inboxID)) return
    this.cancelling.add(inboxID)
    try {
      await client.session.inbox.cancel({ sessionID: id, inboxID })
      await this.settleCancelled(client, id, inboxID)
    } finally {
      this.cancelling.delete(inboxID)
    }
  }

  /**
   * The server answers a cancel with success even when it had nothing to cancel (the prompt was already handed to the
   * model), and then sends no `session.inbox.cancelled` event. So the row is settled from what the server holds now:
   * gone from the inbox and from the history means cancelled (drop the row at once, without waiting for the event);
   * delivered means the prompt now belongs to the transcript (the row becomes its turn); still pending means it cannot
   * be removed. A check that fails says nothing about the prompt: the row stays and the user is told to try again.
   */
  private async settleCancelled(client: OpenCodeClient, sessionID: string, inboxID: string): Promise<void> {
    // An event (`cancelled`, `delivered`) or a session switch during the awaits already settled the row.
    const settled = () => this.currentSessionID !== sessionID || !this.feed.view.queued.some((q) => q.id === inboxID)
    let pending: boolean
    try {
      const items = (await client.session.inbox.list({ sessionID })) as Array<{ id?: string }>
      pending = items.some((item) => item.id === inboxID)
    } catch {
      if (settled()) return
      throw new Error(QUEUED_UNKNOWN)
    }
    if (settled()) return
    if (pending) throw new Error(QUEUED_NOT_REMOVED)
    let created: number | undefined
    let newest = false
    let delivered = true
    try {
      const found = (await client.session.message.get({ sessionID, messageID: inboxID })) as { time?: { created?: number } }
      created = found.time?.created
      // Is anything after it? The `delivered` path adds the turn at the end and settles a running last turn, which is
      // only right for a prompt handed over just now. A missed event can leave the prompt long answered.
      const latest = (await client.message.list({ sessionID, order: "desc", limit: 1 })) as { data?: Array<{ id?: string }> }
      newest = latest.data?.[0]?.id === inboxID
    } catch (e) {
      if (!isMessageGone(e)) {
        if (settled()) return
        throw new Error(QUEUED_UNKNOWN)
      }
      delivered = false
    }
    if (settled()) return
    if (!delivered) this.feed.dropQueued(inboxID)
    else if (newest) this.feed.deliverQueued(inboxID, created ?? Date.now())
    else await this.reloadTranscript(client, sessionID)
    this.emitNow()
  }

  /** Read the transcript again (a prompt landed somewhere the live path cannot place it) and show its error, if any. */
  private async reloadTranscript(client: OpenCodeClient, sessionID: string): Promise<void> {
    await this.feed.load(client, sessionID)
    if (this.currentSessionID === sessionID) this.setTranscriptError(this.feed.loadError)
  }

  /* ----------------------------------------------------------- title, pins */

  private async rename(id: string, title: string): Promise<void> {
    const next = title.trim()
    const known = this.sessions.find((s) => s.id === id) ?? this.archived.find((s) => s.id === id)
    if (!next || !known || next === (known.title ?? "")) return
    const client = this.need()
    try {
      await client.session.update({ sessionID: id, title: next })
    } catch (e) {
      if (isUnsupported(e)) this.broken.rename = true
      throw e
    }
    // `session.renamed` normally follows; apply it now so the title does not flicker back.
    this.sessions = this.sessions.map((s) => (s.id === id ? { ...s, title: next } : s))
    this.archived = this.archived.map((s) => (s.id === id ? { ...s, title: next } : s))
    this.emitNow()
  }

  /**
   * Delete a session on the server. Only ever reached from an explicit, confirmed user action (the host asks first).
   * Refused, with a line on the error state and no server call, for anything but a stopped, answered root session of
   * this folder: workers go with their parent. The checks run against the server's view (`session.active`, the
   * children) as well as ours, because a worker of a session that is not open here is not tracked locally.
   */
  private async deleteSession(id: string): Promise<void> {
    const client = this.need()
    const known = this.sessions.find((s) => s.id === id) ?? this.archived.find((s) => s.id === id)
    if (!known || !isRoot(known) || this.children.has(id)) return this.refuse(NOT_DELETABLE)
    if (this.running.has(id) || (id === this.currentSessionID && isRunning(this.feed.view))) return this.refuse(STOP_FIRST)
    const family = await this.family(client, id)
    if (family.some((f) => (this.permissions.get(f)?.length ?? 0) > 0 || (this.forms.get(f)?.length ?? 0) > 0)) return this.refuse(WAITING_FOR_USER)
    const active = await client.session.active()
    if (active[id]) return this.refuse(STOP_FIRST)
    if (family.some((f) => active[f] || this.running.has(f))) return this.refuse(WORKER_RUNNING)
    try {
      await client.session.remove({ sessionID: id })
    } catch (e) {
      // Already gone (deleted from the TUI a moment ago): the outcome is the one the user asked for.
      if (!isGone(e)) throw e
    }
    // `session.deleted` follows; apply it now so the row disappears at once. The event handler does the same, idempotently.
    await this.forget(id)
    this.emitNow()
  }

  /**
   * Archive (or unarchive) a session on the server. Reversible, so unlike deletion it needs no host confirmation and
   * stays available while the session runs: the row simply moves between the visible list and "Show archived".
   * Refused, with a line on the error state and no server call, for workers and unknown sessions. The
   * `session.archived` / `session.unarchived` events reconcile the same way, idempotently.
   */
  private async archiveSession(id: string, archived: boolean): Promise<void> {
    const client = this.need()
    const known = this.sessions.find((s) => s.id === id) ?? this.archived.find((s) => s.id === id)
    if (!known || !isRoot(known) || this.children.has(id)) return this.refuse(NOT_ARCHIVABLE)
    try {
      await client.session.update({ sessionID: id, archived })
    } catch (e) {
      if (isGone(e)) {
        await this.forget(id)
        this.emitNow()
        return
      }
      throw e
    }
    const at = Date.now()
    if (archived) {
      this.sessions = this.sessions.filter((s) => s.id !== id)
      if (!this.archived.some((s) => s.id === id)) {
        this.archived = [...this.archived, { ...known, time: { ...known.time, archived: at } }]
      }
    } else {
      this.archived = this.archived.filter((s) => s.id !== id)
      if (!this.sessions.some((s) => s.id === id)) {
        this.sessions = [...this.sessions, { ...known, time: { ...known.time, archived: undefined, updated: at } }]
      }
    }
    this.emitNow()
  }

  /** The session and all its descendants (workers, their workers), from the server. Capped: a runaway tree is not walked forever. */
  private async family(client: OpenCodeClient, id: string): Promise<string[]> {
    const seen = [id]
    for (let i = 0; i < seen.length && seen.length < 200; i++) {
      const res = await client.session.list({ parentID: seen[i]!, limit: CHILD_PAGE })
      for (const c of res.data) if (c.parentID === seen[i] && !seen.includes(c.id)) seen.push(c.id)
    }
    return seen
  }

  private refuse(line: string): void {
    this.error = line
    this.emitNow()
  }

  private togglePin(key: string): void {
    this.opts.pins?.set(togglePin(this.pins(), key))
    this.emitNow()
  }

  /* ---------------------------------------------------------------- revert */

  private canRevertNow(): boolean {
    return detectFeatures(this.client, this.connection.version, this.broken).revert
  }

  /** Stage a rollback to a prompt: files restored by the server, the prompt text goes back to the prompt box. */
  private async revert(messageID: string): Promise<void> {
    const id = this.currentSessionID
    if (!id || !this.canRevertNow()) return
    if (this.running.has(id) || isRunning(this.feed.view)) throw new Error("Stop the session first, then revert.")
    const view = this.feed.view
    const prompt = view.turns.find((t) => t.user?.id === messageID)?.user?.text
    let staged: unknown
    try {
      staged = await this.need().session.revert.stage({ sessionID: id, messageID, files: true })
    } catch (e) {
      if (isUnsupported(e)) this.broken.revert = true
      throw e
    }
    // The `session.revert.staged` event follows. Apply the answer now so the bar and the hidden turns appear at once.
    this.feed.view = applyRevertEvent(this.feed.view, "session.revert.staged", { revert: staged })
    const text = prompt ?? revertedPrompt(this.feed.view) ?? ""
    this.restore = { tick: ++this.restoreTick, text }
    this.focusTick++
    this.emitNow()
  }

  private async redo(): Promise<void> {
    const id = this.currentSessionID
    if (!id) return
    await this.need().session.revert.clear({ sessionID: id })
    this.feed.view = applyRevertEvent(this.feed.view, "session.revert.cleared", { sessionID: id })
    this.emitNow()
  }

  private async loadEarlier(): Promise<void> {
    const id = this.currentSessionID
    if (id) await this.feed.loadEarlier(this.need(), id)
  }

  private async stop(): Promise<void> {
    const id = this.currentSessionID
    if (id) await this.need().session.interrupt({ sessionID: id })
  }

  /**
   * Stop one worker. Only a known child of the current session is interrupted, never an arbitrary session id. The
   * server then publishes `session.execution.interrupted` for the child: the row turns "Stopped" through `apply`.
   */
  private async stopWorker(sessionID: string): Promise<void> {
    const parent = this.currentSessionID
    const child = this.children.get(sessionID)
    if (!parent || !child || child.parentID !== parent) {
      this.error = "This worker belongs to a session that is not open here, so it cannot be stopped from this view."
      this.emitNow()
      return
    }
    await this.need().session.interrupt({ sessionID })
  }

  /**
   * Stop one running command. Only a shell of the current session or of one of its workers is removed, never an
   * arbitrary shell id. A shell the server no longer has is not running either way: that is not an error.
   */
  private async stopShell(shellID: string): Promise<void> {
    const current = this.currentSessionID
    const owner = this.shellSessionOf(shellID) ?? (await this.shellSessionID(shellID))
    const ours = !!current && !!owner && (owner === current || this.children.get(owner)?.parentID === current)
    if (!ours) {
      this.error = "This command belongs to a session that is not open here, so it cannot be stopped from this view."
      this.emitNow()
      return
    }
    try {
      await this.need().shell.remove({ id: shellID, location: this.locationOf(owner) })
    } catch (e) {
      if (!isGone(e) && !/not found/i.test(message(e))) throw e
    }
  }

  private async pickAgent(agent: string): Promise<void> {
    const id = this.currentSessionID
    if (!id) {
      this.draftAgent = agent
      this.emitNow()
      return
    }
    // The server's `switchAgent` leaves the session's model alone. An agent that names its own model brings it along,
    // variant included, as OpenCode's web app does; one without keeps the session's model.
    const own = this.agentModels.get(agent)
    const model = own && usableModel(this.models, own) ? resolveModel({ agent: own, configured: this.configModel, models: this.models }) : undefined
    this.sessions = this.sessions.map((s) => (s.id === id ? { ...s, agent, ...(model ? { model } : {}) } : s))
    this.emitNow()
    const client = this.need()
    await client.session.switchAgent({ sessionID: id, agent })
    if (model) await client.session.switchModel({ sessionID: id, model })
  }

  private async pickModel(picked: ModelSelection): Promise<void> {
    const id = this.currentSessionID
    if (!id) {
      // The pick belongs to the agent on screen. That agent is pinned too, so a config reload that changes the default
      // agent does not take the user's choice away.
      this.draftAgent = this.draftAgentNow()
      this.draftModels.set(this.draftAgent ?? "", picked)
      this.emitNow()
      return
    }
    // A session records its variant. Another model picked without one gets the variant it would inherit (the agent's or
    // the configured one for that model), as OpenCode's web app commits it; the model on screen keeps what it shows. An
    // explicit "Default" is recorded as no variant, which the server runs as the model's default.
    const session = this.sessions.find((s) => s.id === id) ?? this.archived.find((s) => s.id === id)
    const shown = this.shownModel(session)
    const agent = this.shownAgent(session)
    const inherit = !picked.variant && !sameModel(shown, picked)
    const variant = inherit ? inheritedVariant({ model: picked, models: this.models, agent: agent ? this.agentModels.get(agent) : undefined, configured: this.configModel }) : undefined
    const model: ModelSelection = variant ? { ...picked, variant } : withoutDefaultVariant(picked)
    this.sessions = this.sessions.map((s) => (s.id === id ? { ...s, model } : s))
    this.emitNow()
    await this.need().session.switchModel({ sessionID: id, model })
  }

  /* -------------------------------------------------------------- enhance */

  /** The saved enhancement model, but only while this server still offers it (otherwise the default is used). */
  private validEnhanceModel(): ModelSelection | undefined {
    const saved = this.opts.enhanceModel?.get()
    if (!saved) return undefined
    return this.models.find((m) => m.id === saved.id && m.providerID === saved.providerID && m.enabled && m.status !== "deprecated") ? saved : undefined
  }

  /** A saved model this server no longer lists. Before the first sync the list is empty, so nothing is stale yet. */
  private enhanceModelStale(): boolean {
    if (!this.opts.enhanceModel?.get() || this.models.length === 0) return false
    return !this.validEnhanceModel()
  }

  private pickEnhanceModel(model: ModelSelection | undefined): void {
    // Only a model this server lists can be chosen; anything else (a hand-edited value) is ignored.
    if (model && !this.models.some((m) => m.id === model.id && m.providerID === model.providerID && m.enabled && m.status !== "deprecated")) return
    this.opts.enhanceModel?.set(model)
    this.emitNow()
  }

  /**
   * One stateless call with the prompt box text and a fixed instruction. It never sends files, images or history, and
   * never touches the session, its agent or its model. The result is ignored when the request was cancelled or a newer
   * one started; the prompt box decides whether its text still matches `source`.
   */
  private async enhanceText(mode: EnhanceMode, text: string): Promise<void> {
    if (!text.trim()) return
    this.enhanceAbort?.abort()
    const abort = new AbortController()
    this.enhanceAbort = abort
    const tick = ++this.enhanceTick
    const model = this.validEnhanceModel()
    const base = { tick, mode, source: text }
    this.enhance = { ...base, status: "running" }
    this.emitNow()
    const started = Date.now()
    const label = model ? `${model.providerID}/${model.id}` : "server default"
    try {
      const client = this.need()
      const generate = client.experimental?.generate?.text
      if (typeof generate !== "function") throw new Error(ENHANCE_UNSUPPORTED)
      const answer = await generate({ prompt: buildEnhancePrompt(mode, text, this.opts.enhanceRules?.()), model: model ?? null }, { signal: abort.signal })
      if (abort.signal.aborted || this.enhance?.tick !== tick) return
      const cleaned = cleanEnhanced(answer?.text ?? "")
      if (!cleaned) throw new Error("The model returned an empty answer. Try again.")
      this.enhance = { ...base, status: "done", text: cleaned }
      this.opts.log?.(`Enhance ${mode} with ${label}: done in ${Date.now() - started} ms`)
    } catch (e) {
      if (abort.signal.aborted || this.enhance?.tick !== tick) return
      const error = enhanceError(e)
      this.enhance = { ...base, status: "error", error }
      this.opts.log?.(`Enhance ${mode} with ${label}: failed after ${Date.now() - started} ms (${error})`)
    } finally {
      if (this.enhanceAbort === abort) this.enhanceAbort = undefined
      this.emitNow()
    }
  }

  /** Esc or a second click on the button: drop the running request. The prompt box text is never touched. */
  private enhanceCancel(): void {
    const abort = this.enhanceAbort
    if (!abort) return
    this.enhanceAbort = undefined
    abort.abort()
    this.enhance = undefined
    this.emitNow()
  }
}

const skillsInput = (skills: ReadonlyArray<{ id: string }>) => (skills.length > 0 ? { skills: skills.map(({ id }) => ({ id })) } : {})

const filesInput = (files: readonly PromptFile[]) => (files.length > 0 ? { files: toPromptFiles(files as never) } : {})

/**
 * `config.get` lists the location's config documents from lowest to highest priority (the global `opencode.json`
 * first, the folder's later), so the last document that sets `default_agent` wins, as on the server.
 */
function readDefaultAgent(config: unknown): string | undefined {
  const docs: unknown[] = Array.isArray(config) ? config : []
  for (let i = docs.length - 1; i >= 0; i--) {
    const doc = docs[i] as { type?: unknown; info?: { default_agent?: unknown } } | undefined
    if (doc?.type !== undefined && doc.type !== "document") continue
    const v = doc?.info?.default_agent
    if (typeof v === "string" && v) return v
  }
  return undefined
}

/** Merge session lists by id, keeping the most recently updated record when both contain the same session. */
function mergeSessions(...lists: Array<readonly SessionInfo[] | undefined>): SessionInfo[] {
  const byID = new Map<string, SessionInfo>()
  for (const list of lists) {
    if (!list) continue
    for (const s of list) {
      const existing = byID.get(s.id)
      if (!existing || (s.time?.updated ?? 0) >= (existing.time?.updated ?? 0)) byID.set(s.id, s)
    }
  }
  return [...byID.values()]
}

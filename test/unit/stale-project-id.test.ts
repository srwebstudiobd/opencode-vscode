import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test"
import { Controller, SESSION_MOVED_MS } from "@occ/core/controller"
import type { EventEnvelope, OpenCodeClient, SessionInfo } from "@occ/core/api"

type TestSession = SessionInfo & { location: { directory: string } }

const mkSession = (id: string, projectID: string, directory: string, updated: number, extra: Partial<SessionInfo> = {}): TestSession =>
  ({
    id,
    title: id,
    projectID,
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: updated, updated },
    location: { directory },
    ...extra,
  }) as TestSession

type ServerState = {
  locationProjectID: string
  sessions: TestSession[]
  archived: TestSession[]
  children: TestSession[]
  matchDirInList: boolean
}

function createServer(init: Partial<ServerState> = {}) {
  const state: ServerState = {
    locationProjectID: "prj_old",
    sessions: [],
    archived: [],
    children: [],
    matchDirInList: true,
    ...init,
  }
  const calls = {
    locationGet: 0,
    locationReload: 0,
    sessionList: [] as Array<Record<string, unknown>>,
    pendingList: 0,
  }
  const empty = { data: [] }
  const unsupported = () => Promise.reject(new Error("404 not found"))

  const client: any = {
    location: {
      get: async ({ location: loc }: { location: { directory: string } }) => {
        calls.locationGet++
        return {
          directory: loc.directory,
          project: { id: state.locationProjectID, directory: loc.directory, canonical: loc.directory },
        }
      },
      reload: async () => {
        calls.locationReload++
      },
    },
    session: {
      list: async (input: Record<string, unknown>) => {
        calls.sessionList.push(input)
        const pool = input.archived ? state.archived : [...state.sessions, ...state.children]
        let rows = pool.filter((s) => (input.parentID === null ? !s.parentID : input.parentID ? s.parentID === input.parentID : true))
        if (typeof input.project === "string") rows = rows.filter((s) => s.projectID === input.project)
        else if (typeof input.directory === "string") rows = state.matchDirInList ? rows.filter((s) => s.location.directory === input.directory) : []
        return { data: rows }
      },
      active: async () => ({}),
      get: async ({ sessionID }: { sessionID: string }) => [...state.sessions, ...state.archived, ...state.children].find((s) => s.id === sessionID),
      inbox: { list: async () => [] },
    },
    command: { list: async () => empty },
    skill: { list: async () => empty },
    mcp: { list: async () => empty },
    permission: {
      request: {
        list: async () => {
          calls.pendingList++
          return empty
        },
      },
    },
    form: { list: async () => empty },
    agent: { list: async () => empty },
    model: { list: async () => empty, default: unsupported },
    provider: { list: async () => empty },
    config: { get: unsupported },
    shell: { list: async () => empty },
    message: { list: async () => ({ data: [], cursor: { next: null, previous: null } }) },
    event: { subscribe: async function* () {} },
  }

  return { client: client as OpenCodeClient, state, calls }
}

function makeController(directory = "/home/dev/repo", extra: { onEvent?: (ev: EventEnvelope) => void } = {}) {
  const projectIDs: string[] = []
  const logs: string[] = []
  const ctl = new Controller({
    directory,
    folderName: "repo",
    displayPath: directory,
    log: (line) => logs.push(line),
    onProjectID: (id) => projectIDs.push(id),
    onEvent: extra.onEvent,
    sleep: async () => {},
  })
  return { ctl, projectIDs, logs }
}

async function flushMicrotasks() {
  for (let i = 0; i < 40; i++) await Promise.resolve()
}

describe("stale projectID recovery in Controller", () => {
  test("Linux/POSIX: stale cached projectID returning 0 sessions recovers sessions via directory and adopts new projectID", async () => {
    const srv = createServer({
      locationProjectID: "prj_old",
      sessions: [mkSession("ses_1", "prj_new", "/home/dev/repo", 10), mkSession("ses_2", "prj_new", "/home/dev/repo", 20)],
    })
    const { ctl, projectIDs, logs } = makeController("/home/dev/repo")
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client
    await ctl.sync()

    expect(ctl.snapshot().sessions.map((s) => s.id)).toEqual(["ses_2", "ses_1"])
    expect(projectIDs).toEqual(["prj_old", "prj_new"])
    expect(ctl.getProjectID()).toBe("prj_new")
    expect(logs.some((l) => l.includes("prj_old → prj_new"))).toBe(true)
    // Subsequent archived load uses the adopted live projectID.
    srv.state.archived = [mkSession("ses_arch", "prj_new", "/home/dev/repo", 30, { time: { created: 5, updated: 30, archived: 30 } })]
    srv.calls.sessionList.length = 0
    await ctl.dispatch({ type: "toggleArchived" })
    expect(ctl.snapshot().archived.map((s) => s.id)).toEqual(["ses_arch"])
    expect(srv.calls.sessionList.some((q) => q.project === "prj_new" && q.archived === true)).toBe(true)
  })

  test("empty POSIX folder does NOT run unscoped 200-session dump on normal sync(), while manual refresh does", async () => {
    const srv = createServer({
      locationProjectID: "prj_old",
      matchDirInList: false,
      sessions: [mkSession("ses_sub", "prj_new", "/home/dev/repo/packages/app", 25), mkSession("ses_other", "prj_other", "/home/dev/other-repo", 50)],
    })
    const { ctl, projectIDs } = makeController("/home/dev/repo")
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client
    await ctl.sync()

    // Normal sync on POSIX skips unscoped dump when directory/project queries return 0.
    expect(ctl.snapshot().sessions).toEqual([])
    expect(srv.calls.sessionList.some((q) => !("project" in q) && !("directory" in q))).toBe(false)

    // Manual refresh explicitly passes unscopedFallback and recovers subfolder sessions.
    await ctl.dispatch({ type: "refresh" })
    expect(ctl.snapshot().sessions.map((s) => s.id)).toEqual(["ses_sub"])
    expect(projectIDs).toEqual(["prj_old", "prj_new"])
    expect(srv.calls.sessionList.some((q) => !("project" in q) && !("directory" in q) && q.parentID === null)).toBe(true)
    expect(srv.calls.locationReload).toBe(0)
  })

  test("stale location.get returning prj_old during refresh and server.connected causes zero projectID oscillation", async () => {
    const srv = createServer({
      locationProjectID: "prj_old",
      sessions: [mkSession("ses_1", "prj_new", "/home/dev/repo", 20)],
    })
    const { ctl, projectIDs } = makeController("/home/dev/repo")
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client
    await ctl.sync()
    expect(projectIDs).toEqual(["prj_old", "prj_new"])
    expect(ctl.getProjectID()).toBe("prj_new")

    // location.get still returns stale prj_old on manual refresh and reconnect: no oscillation back to prj_old.
    await ctl.refreshSessions()
    await ctl.dispatch({ type: "refresh" })
    await ctl.onEvent({ type: "server.connected", data: {} } as EventEnvelope)
    expect(projectIDs).toEqual(["prj_old", "prj_new"])
    expect(ctl.getProjectID()).toBe("prj_new")
    expect(srv.calls.locationReload).toBe(0)

    // Once location.get itself updates to a newer projectID (e.g. prj_newer), Controller adopts it cleanly.
    srv.state.locationProjectID = "prj_newer"
    srv.state.sessions = [mkSession("ses_1", "prj_newer", "/home/dev/repo", 30)]
    await ctl.refreshSessions()
    expect(projectIDs).toEqual(["prj_old", "prj_new", "prj_newer"])
    expect(ctl.getProjectID()).toBe("prj_newer")
  })

  test("partial drift across worktrees: old projectID still has a sibling worktree session, folder sessions moved to new projectID", async () => {
    const srv = createServer({
      locationProjectID: "prj_old",
      sessions: [
        mkSession("ses_sibling_wt", "prj_old", "/home/dev/repo-wt-other", 100),
        mkSession("ses_here_1", "prj_new", "/home/dev/repo", 20),
        mkSession("ses_here_2", "prj_new", "/home/dev/repo", 30),
      ],
    })
    const { ctl, projectIDs } = makeController("/home/dev/repo")
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client
    await ctl.sync()

    expect(ctl.snapshot().sessions.map((s) => s.id)).toEqual(["ses_here_2", "ses_here_1"])
    expect(projectIDs).toEqual(["prj_old", "prj_new"])
  })

  test("partial drift in same folder: old and new projectIDs coexist, newest session's projectID wins and never downgrades", async () => {
    const srv = createServer({
      locationProjectID: "prj_old",
      sessions: [mkSession("ses_legacy", "prj_old", "/home/dev/repo", 10), mkSession("ses_mid", "prj_mid", "/home/dev/repo", 20), mkSession("ses_latest", "prj_latest", "/home/dev/repo", 30)],
    })
    const { ctl, projectIDs } = makeController("/home/dev/repo")
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client
    await ctl.sync()

    expect(ctl.snapshot().sessions.map((s) => s.id)).toEqual(["ses_latest", "ses_mid", "ses_legacy"])
    expect(projectIDs).toEqual(["prj_old", "prj_latest"])

    // Toggling archived with an older archived session under prj_old must not downgrade from prj_latest.
    srv.state.archived = [mkSession("ses_arch_old", "prj_old", "/home/dev/repo", 5, { time: { created: 1, updated: 5, archived: 5 } })]
    await ctl.dispatch({ type: "toggleArchived" })
    expect(ctl.snapshot().archived.map((s) => s.id)).toEqual(["ses_arch_old"])
    expect(projectIDs).toEqual(["prj_old", "prj_latest"])
  })

  test("showArchived enabled during loadSessions adopts projectID once without flip-flop when archived session is newer", async () => {
    const srv = createServer({
      locationProjectID: "prj_old",
      sessions: [mkSession("ses_active", "prj_mid", "/home/dev/repo", 10)],
      archived: [mkSession("ses_arch_newer", "prj_new", "/home/dev/repo", 50, { time: { created: 5, updated: 50, archived: 50 } })],
    })
    const { ctl, projectIDs } = makeController("/home/dev/repo")
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client
    await ctl.dispatch({ type: "toggleArchived" })
    expect(projectIDs).toEqual(["prj_new"])

    // Reset via detach/re-attach with stale prj_old from location.get and showArchived already true.
    srv.state.locationProjectID = "prj_old"
    projectIDs.length = 0
    ctl.detach()
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client
    await ctl.sync()
    expect(projectIDs).toEqual(["prj_old", "prj_new"])
    expect(projectIDs).not.toContain("prj_mid")
  })

  test("loadArchived recovers archived sessions after projectID change and adopts new projectID when active list is empty", async () => {
    const srv = createServer({
      locationProjectID: "prj_old",
      matchDirInList: false,
      sessions: [],
      archived: [mkSession("ses_arch_new", "prj_new", "/home/dev/repo", 40, { time: { created: 10, updated: 40, archived: 40 } })],
    })
    const { ctl, projectIDs } = makeController("/home/dev/repo")
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client
    await ctl.sync()
    expect(ctl.snapshot().sessions).toEqual([])
    expect(projectIDs).toEqual(["prj_old"])

    // Manual refresh with unscopedFallback or Windows recovers via archived list too.
    await ctl.dispatch({ type: "toggleArchived" })
    await ctl.refreshSessions({ unscopedFallback: true })
    expect(ctl.snapshot().archived.map((s) => s.id)).toEqual(["ses_arch_new"])
    expect(projectIDs).toEqual(["prj_old", "prj_new"])
  })

  test("worktree sessions inside the folder stay visible when projectID is current", async () => {
    const srv = createServer({
      locationProjectID: "prj_curr",
      sessions: [
        mkSession("ses_root", "prj_curr", "/home/dev/repo", 20),
        mkSession("ses_wt", "prj_curr", "/home/dev/repo/.worktrees/feat", 30),
        mkSession("ses_outside", "prj_curr", "/home/dev/other-clone", 40),
      ],
    })
    const { ctl } = makeController("/home/dev/repo")
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client
    await ctl.sync()

    expect(ctl.snapshot().sessions.map((s) => s.id)).toEqual(["ses_wt", "ses_root"])
  })

  test("avoids redundant project-scoped worker fetch when previousProjectID was undefined and sessions are in folder root", async () => {
    const srv = createServer({
      sessions: [mkSession("ses_1", "prj_1", "/home/dev/repo", 10)],
    })
    ;(srv.client.location as any).get = async () => {
      throw new Error("404 not found")
    }
    const { ctl } = makeController("/home/dev/repo")
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client
    await ctl.sync()

    expect(srv.calls.sessionList.filter((q) => q.project === "prj_1")).toHaveLength(0)
    expect(srv.calls.sessionList.filter((q) => q.directory === "/home/dev/repo" && q.parentID === undefined)).toHaveLength(1)
  })

  test("location.shutdown SSE event triggers sync({ force: true }) for matching or global locations and ignores other folders", async () => {
    const srv = createServer({
      locationProjectID: "prj_1",
      sessions: [mkSession("ses_1", "prj_1", "/home/dev/repo", 10)],
    })
    const { ctl, projectIDs } = makeController("/home/dev/repo")
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client
    await ctl.sync()
    srv.calls.locationGet = 0
    srv.calls.pendingList = 0

    // Unrelated folder shutdown is ignored.
    await ctl.onEvent({ type: "location.shutdown", location: { directory: "/home/dev/other" }, data: {} } as EventEnvelope)
    expect(srv.calls.locationGet).toBe(0)
    expect(srv.calls.pendingList).toBe(0)

    // Matching folder shutdown triggers full force sync and recovers new projectID + pending items.
    srv.state.locationProjectID = "prj_2"
    srv.state.sessions = [mkSession("ses_1", "prj_2", "/home/dev/repo", 20)]
    await ctl.onEvent({ type: "location.shutdown", location: { directory: "/home/dev/repo" }, data: {} } as EventEnvelope)
    expect(srv.calls.locationGet).toBe(1)
    expect(srv.calls.pendingList).toBe(1)
    expect(projectIDs).toEqual(["prj_1", "prj_2"])

    // Global shutdown (no location) also triggers recovery.
    srv.state.locationProjectID = "prj_3"
    srv.state.sessions = [mkSession("ses_1", "prj_3", "/home/dev/repo", 30)]
    await ctl.onEvent({ type: "location.shutdown", data: {} } as EventEnvelope)
    expect(srv.calls.locationGet).toBe(2)
    expect(projectIDs).toEqual(["prj_1", "prj_2", "prj_3"])
  })

  test("detach clears cached projectID, lastLocationProjectID, and serverDirectory before re-attaching", async () => {
    const srv1 = createServer({
      locationProjectID: "prj_a",
      sessions: [mkSession("ses_a", "prj_a", "/home/dev/repo", 10)],
    })
    const { ctl, projectIDs } = makeController("/home/dev/repo")
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv1.client
    await ctl.sync()
    expect(projectIDs).toEqual(["prj_a"])

    ctl.detach()
    expect(ctl.getProjectID()).toBeUndefined()
    const srv2 = createServer({
      locationProjectID: "prj_b",
      sessions: [mkSession("ses_b", "prj_b", "/home/dev/repo", 20)],
    })
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv2.client
    await ctl.sync()
    expect(projectIDs).toEqual(["prj_a", "prj_b"])
    expect(ctl.snapshot().sessions.map((s) => s.id)).toEqual(["ses_b"])
  })
})

describe("session.moved SSE handling", () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  test("session.moved adopts new projectID and coalesces burst moves into one list refresh", async () => {
    const srv = createServer({
      locationProjectID: "prj_old",
      sessions: [mkSession("ses_1", "prj_old", "/home/dev/repo", 10), mkSession("ses_2", "prj_old", "/home/dev/repo", 20)],
    })
    const { ctl, projectIDs } = makeController("/home/dev/repo")
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client
    await ctl.sync()
    srv.calls.sessionList.length = 0

    srv.state.sessions = [mkSession("ses_1", "prj_new", "/home/dev/repo", 10), mkSession("ses_2", "prj_new", "/home/dev/repo", 20), mkSession("ses_3", "prj_new", "/home/dev/repo", 30)]

    await ctl.onEvent({
      type: "session.moved",
      created: 25,
      location: { directory: "/home/dev/repo" },
      data: { sessionID: "ses_1", location: { directory: "/home/dev/repo" }, projectID: "prj_new" },
    })
    await ctl.onEvent({
      type: "session.moved",
      created: 26,
      location: { directory: "/home/dev/repo" },
      data: { sessionID: "ses_2", location: { directory: "/home/dev/repo" }, projectID: "prj_new" },
    })

    // ProjectID adopted immediately; server reload has not fired yet during debounce.
    expect(projectIDs).toEqual(["prj_old", "prj_new"])
    expect(srv.calls.sessionList).toHaveLength(0)

    jest.advanceTimersByTime(SESSION_MOVED_MS + 50)
    await flushMicrotasks()

    expect(srv.calls.sessionList.some((q) => q.project === "prj_new" && q.parentID === null)).toBe(true)
    expect(srv.calls.sessionList.filter((q) => q.parentID === null && "project" in q)).toHaveLength(1)
    expect(ctl.snapshot().sessions.map((s) => s.id)).toEqual(["ses_3", "ses_2", "ses_1"])

    ctl.detach()
  })

  test("session.moved from unrelated folder without envelope location does not pass belongs() or trigger onEvent", async () => {
    const srv = createServer({
      locationProjectID: "prj_here",
      sessions: [mkSession("ses_1", "prj_here", "/home/dev/repo", 10)],
    })
    const forwarded: EventEnvelope[] = []
    const { ctl, projectIDs } = makeController("/home/dev/repo", { onEvent: (ev) => forwarded.push(ev) })
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client
    await ctl.sync()
    srv.calls.sessionList.length = 0

    // No envelope `ev.location`, and `data.location.directory` belongs to an unrelated folder.
    await ctl.onEvent({
      type: "session.moved",
      created: 15,
      data: { sessionID: "ses_other", location: { directory: "/home/dev/other" }, projectID: "prj_other" },
    })
    jest.advanceTimersByTime(SESSION_MOVED_MS + 50)
    await flushMicrotasks()
    expect(forwarded).toEqual([])
    expect(srv.calls.sessionList).toHaveLength(0)
    expect(projectIDs).toEqual(["prj_here"])

    // Moving ses_1 out of this folder triggers refresh and removes it without changing this folder's projectID.
    srv.state.sessions = [mkSession("ses_1", "prj_other", "/home/dev/other", 30)]
    await ctl.onEvent({
      type: "session.moved",
      created: 30,
      location: { directory: "/home/dev/repo" },
      data: { sessionID: "ses_1", location: { directory: "/home/dev/other" }, projectID: "prj_other" },
    })
    jest.advanceTimersByTime(SESSION_MOVED_MS + 50)
    await flushMicrotasks()
    expect(projectIDs).toEqual(["prj_here"])
    expect(ctl.snapshot().sessions).toEqual([])

    ctl.detach()
  })

  test("session.moved for a nested sub-repo does not immediately overwrite folder root projectID", async () => {
    const srv = createServer({
      locationProjectID: "prj_root",
      sessions: [mkSession("ses_root", "prj_root", "/home/dev/repo", 50), mkSession("ses_nested", "prj_nested", "/home/dev/repo/packages/sub", 20)],
    })
    const { ctl, projectIDs } = makeController("/home/dev/repo")
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client
    await ctl.sync()
    expect(projectIDs).toEqual(["prj_root"])

    await ctl.onEvent({
      type: "session.moved",
      created: 25,
      location: { directory: "/home/dev/repo/packages/sub" },
      data: { sessionID: "ses_nested", location: { directory: "/home/dev/repo/packages/sub" }, projectID: "prj_nested" },
    })
    // Immediate change did NOT overwrite prj_root with prj_nested.
    expect(projectIDs).toEqual(["prj_root"])
    jest.advanceTimersByTime(SESSION_MOVED_MS + 50)
    await flushMicrotasks()
    // Reconciled via adoptProjectID: newest session is still ses_root (prj_root).
    expect(ctl.getProjectID()).toBe("prj_root")

    ctl.detach()
  })

  test("session.moved refreshes archived sessions too when showArchived is enabled", async () => {
    const srv = createServer({
      locationProjectID: "prj_old",
      sessions: [mkSession("ses_active", "prj_old", "/home/dev/repo", 10)],
      archived: [mkSession("ses_arch", "prj_old", "/home/dev/repo", 5, { time: { created: 1, updated: 5, archived: 5 } })],
    })
    const { ctl, projectIDs } = makeController("/home/dev/repo")
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client
    await ctl.sync()
    await ctl.dispatch({ type: "toggleArchived" })
    expect(ctl.snapshot().archived.map((s) => s.id)).toEqual(["ses_arch"])

    srv.state.sessions = [mkSession("ses_active", "prj_new", "/home/dev/repo", 10)]
    srv.state.archived = [
      mkSession("ses_arch", "prj_new", "/home/dev/repo", 5, { time: { created: 1, updated: 5, archived: 5 } }),
      mkSession("ses_arch_2", "prj_new", "/home/dev/repo", 15, { time: { created: 2, updated: 15, archived: 15 } }),
    ]

    await ctl.onEvent({
      type: "session.moved",
      created: 20,
      location: { directory: "/home/dev/repo" },
      data: { sessionID: "ses_arch", location: { directory: "/home/dev/repo" }, projectID: "prj_new" },
    })

    expect(projectIDs).toEqual(["prj_old", "prj_new"])
    jest.advanceTimersByTime(SESSION_MOVED_MS + 50)
    await flushMicrotasks()
    expect(ctl.snapshot().archived.map((s) => s.id)).toEqual(["ses_arch_2", "ses_arch"])

    ctl.detach()
  })

  test("older overlapping loadSessions cannot clobber newer loadSessions result", async () => {
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((r) => (releaseFirst = r))
    let callNum = 0
    const srv = createServer({
      locationProjectID: "prj_1",
      sessions: [mkSession("ses_stale", "prj_1", "/home/dev/repo", 10)],
    })
    const originalList = srv.client.session.list
    ;(srv.client.session as any).list = async (input: Record<string, unknown> = {}) => {
      callNum++
      if (callNum <= 3) await firstGate
      return originalList(input)
    }
    const { ctl } = makeController("/home/dev/repo")
    ;(ctl as unknown as { client: OpenCodeClient }).client = srv.client

    const slowFirst = ctl.refreshSessions()
    srv.state.sessions = [mkSession("ses_fresh", "prj_1", "/home/dev/repo", 20)]
    const fastSecond = ctl.refreshSessions()
    await fastSecond
    expect(ctl.snapshot().sessions.map((s) => s.id)).toEqual(["ses_fresh"])

    releaseFirst()
    await slowFirst
    expect(ctl.snapshot().sessions.map((s) => s.id)).toEqual(["ses_fresh"])

    ctl.detach()
  })
})

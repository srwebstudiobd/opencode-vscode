import { describe, expect, test } from "bun:test"
import { Controller } from "@occ/core/controller"

/** Stop on a running command: the controller removes the shell, but only one of the open session or its workers. */

const session = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id, projectID: "prj", time: { created: 1, updated: 1 }, location: { directory: "/w" }, ...extra })
const shell = (id: string, sessionID: string) => ({ id, status: "running", command: "sleep 100", cwd: "/w", shell: "bash", file: "", metadata: { sessionID }, time: { started: 1 } })

function fakeServer(shells: unknown[], remove: (input: unknown) => Promise<void>) {
  const unsupported = () => Promise.reject(new Error("404 not found"))
  const empty = { data: [] }
  return {
    location: { get: unsupported },
    session: {
      list: async (q?: { parentID?: string | null }) => ({ data: q?.parentID ? [session("ses_kid", { parentID: q.parentID })] : [session("ses_a")] }),
      active: async () => ({}),
      get: async ({ sessionID }: { sessionID: string }) => session(sessionID),
    },
    command: { list: async () => empty },
    skill: { list: async () => empty },
    mcp: { list: async () => empty },
    permission: { request: { list: async () => empty } },
    form: { list: async () => empty },
    agent: { list: async () => empty },
    model: { list: async () => empty, default: unsupported },
    provider: { list: async () => empty },
    config: { get: unsupported },
    shell: {
      list: async () => ({ data: shells }),
      get: async ({ id }: { id: string }) => {
        const found = (shells as Array<{ id: string }>).find((s) => s.id === id)
        if (!found) throw Object.assign(new Error("Shell not found"), { status: 404 })
        return { data: found }
      },
      remove,
    },
    message: { list: async () => ({ data: [], cursor: { next: null, previous: null } }) },
    event: { subscribe: async function* () {} },
  }
}

async function ready(shells: unknown[], remove: (input: unknown) => Promise<void> = async () => {}) {
  const ctl = new Controller({ directory: "/w", folderName: "w", displayPath: "/w" })
  ;(ctl as any).client = fakeServer(shells, remove)
  await ctl.sync()
  return ctl
}

describe("stopping a running command", () => {
  test("a command of the open session is removed on the server", async () => {
    const calls: unknown[] = []
    const ctl = await ready([shell("sh_1", "ses_a")], async (input) => void calls.push(input))
    expect(ctl.currentSessionID).toBe("ses_a")
    await ctl.dispatch({ type: "stopShell", shellID: "sh_1" })
    expect(calls).toEqual([{ id: "sh_1", location: { directory: "/w" } }])
    expect(ctl.snapshot().error).toBeUndefined()
  })

  test("a command of one of its workers is removed too", async () => {
    const calls: unknown[] = []
    const ctl = await ready([shell("sh_k", "ses_kid")], async (input) => void calls.push(input))
    ;(ctl as any).children.set("ses_kid", session("ses_kid", { parentID: "ses_a" }))
    await ctl.dispatch({ type: "stopShell", shellID: "sh_k" })
    expect(calls).toEqual([{ id: "sh_k", location: { directory: "/w" } }])
  })

  test("a command of another session is refused", async () => {
    const calls: unknown[] = []
    const ctl = await ready([shell("sh_x", "ses_other")], async (input) => void calls.push(input))
    await ctl.dispatch({ type: "stopShell", shellID: "sh_x" })
    expect(calls).toEqual([])
    expect(ctl.snapshot().error).toMatch(/not open here/)
  })

  test("a command that already ended (shell gone) is not an error", async () => {
    const ctl = await ready([shell("sh_1", "ses_a")], async () => {
      throw Object.assign(new Error("Shell not found"), { status: 404 })
    })
    await ctl.dispatch({ type: "stopShell", shellID: "sh_1" })
    expect(ctl.snapshot().error).toBeUndefined()
  })

  test("another failure shows the error", async () => {
    const ctl = await ready([shell("sh_1", "ses_a")], async () => {
      throw new Error("server busy")
    })
    await ctl.dispatch({ type: "stopShell", shellID: "sh_1" })
    expect(ctl.snapshot().error).toMatch(/server busy/)
  })
})

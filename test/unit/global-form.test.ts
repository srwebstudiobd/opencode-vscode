import { describe, expect, test } from "bun:test"
import { Controller } from "@occ/core/controller"
import { stackForSession } from "../../apps/mobile/src/lib/nav"

/**
 * A form with `sessionID: "global"` (an MCP tool's permission prompt) belongs to a folder, not a session. It shows in
 * the folder's chat, its reply names the folder in a header, and a form the server no longer has leaves the screen.
 */

const session = (id: string) => ({ id, title: id, projectID: "prj", time: { created: 1, updated: 1 }, location: { directory: "/w" } })
const globalForm = (id = "frm_g") => ({ id, sessionID: "global", title: "Allow opencode to use search_threads?", fields: [] })

function fakeServer(pending: unknown[], reply: (input: unknown, options: unknown) => Promise<void>) {
  const unsupported = () => Promise.reject(new Error("404 not found"))
  const empty = { data: [] }
  return {
    location: { get: unsupported },
    session: {
      list: async () => ({ data: [session("ses_a")] }),
      active: async () => ({}),
      get: async ({ sessionID }: { sessionID: string }) => session(sessionID),
      form: { reply, cancel: reply },
    },
    command: { list: async () => empty },
    skill: { list: async () => empty },
    mcp: { list: async () => empty },
    permission: { request: { list: async () => empty } },
    form: { list: async () => ({ data: pending }) },
    agent: { list: async () => empty },
    model: { list: async () => empty, default: unsupported },
    provider: { list: async () => empty },
    config: { get: unsupported },
    shell: { list: async () => empty },
    message: { list: async () => ({ data: [], cursor: { next: null, previous: null } }) },
    event: { subscribe: async function* () {} },
  }
}

async function ready(pending: unknown[], reply: (input: unknown, options: unknown) => Promise<void> = async () => {}) {
  const ctl = new Controller({ directory: "/w", folderName: "w", displayPath: "/w" })
  ;(ctl as any).client = fakeServer(pending, reply)
  await ctl.sync()
  return ctl
}

describe("a folder-wide (global) form", () => {
  test("shows in the open session's chat and does not mark a session as waiting", async () => {
    const ctl = await ready([globalForm()])
    expect(ctl.currentSessionID).toBe("ses_a")
    expect(ctl.snapshot().form?.id).toBe("frm_g")
    expect(ctl.snapshot().waiting).toEqual([])
  })

  test("a reply names the folder in the directory header, then the form is gone", async () => {
    const calls: unknown[] = []
    const ctl = await ready([globalForm()], async (input, options) => void calls.push([input, options]))
    await ctl.dispatch({ type: "formReply", answer: { decision: "once" } })
    expect(calls).toEqual([[{ sessionID: "global", formID: "frm_g", answer: { decision: "once" } }, { headers: { "x-opencode-directory": encodeURIComponent("/w") } }]])
    expect(ctl.snapshot().form).toBeUndefined()
    expect(ctl.snapshot().error).toBeUndefined()
  })

  test("a form the server no longer has (404) leaves the screen without an error", async () => {
    const ctl = await ready([globalForm()], async () => {
      throw Object.assign(new Error("Form not found: frm_g"), { status: 404 })
    })
    await ctl.dispatch({ type: "formReply", answer: {} })
    expect(ctl.snapshot().form).toBeUndefined()
    expect(ctl.snapshot().error).toBeUndefined()
  })

  test("another failure keeps the form and shows the error", async () => {
    const ctl = await ready([globalForm()], async () => {
      throw new Error("server busy")
    })
    await ctl.dispatch({ type: "formReply", answer: {} })
    expect(ctl.snapshot().form?.id).toBe("frm_g")
    expect(ctl.snapshot().error).toMatch(/server busy/)
  })

  test("live events add and remove it", async () => {
    const ctl = await ready([])
    await ctl.onEvent({ type: "form.created", location: { directory: "/w" }, data: { form: globalForm("frm_live") } } as any)
    expect(ctl.snapshot().form?.id).toBe("frm_live")
    await ctl.onEvent({ type: "form.replied", location: { directory: "/w" }, data: { sessionID: "global", id: "frm_live" } } as any)
    expect(ctl.snapshot().form).toBeUndefined()
  })

  test("a session's own question comes before a folder-wide one", async () => {
    const ctl = await ready([globalForm(), { id: "frm_s", sessionID: "ses_a", title: "Q", fields: [] }])
    expect(ctl.snapshot().form?.id).toBe("frm_s")
    expect(ctl.snapshot().waiting).toEqual(["ses_a"])
  })

  test("a phone notification for it opens the folder's chat, not a session called global", () => {
    let k = 0
    const stack = stackForSession("/w", () => ++k, "global")
    expect(stack.at(-1)?.screen).toMatchObject({ kind: "chat", directory: "/w", sessionID: undefined })
  })
})

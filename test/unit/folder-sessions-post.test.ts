import { describe, expect, mock, test } from "bun:test"
import type { FolderSessions, FolderSession } from "@occ/core/protocol"
import { applyFolderSessions, sameFolderSessions } from "@occ/core/state-post"

/**
 * The sessions pane's per-folder lists. A busy background folder used to make every folder's list travel again; now only
 * the folders whose summary changed are posted, and the webview merges them into the list it holds.
 */

/** The window's focus and the listeners the provider registered for it. Tests flip it with `focusChanged`. */
const win = { focused: true }
let windowListeners: Array<() => void> = []
let windowListenersDisposed = 0

const vscodeMock = {
  window: {
    state: {
      get focused() {
        return win.focused
      },
    },
    onDidChangeWindowState: (listener: () => void) => {
      windowListeners.push(listener)
      return {
        dispose: () => {
          windowListenersDisposed++
          windowListeners = windowListeners.filter((l) => l !== listener)
        },
      }
    },
  },
  workspace: { workspaceFolders: [] },
  commands: { executeCommand: async () => undefined },
  Uri: { joinPath: (...parts: any[]) => ({ path: parts.map((part) => part?.path ?? part).join("/") }), file: (path: string) => ({ path }) },
  EventEmitter: class {
    event = () => ({ dispose() {} })
    fire() {}
    dispose() {}
  },
  Disposable: class {
    dispose() {}
  },
}
mock.module("vscode", () => vscodeMock)

const { ChatViewProvider } = await import("../../apps/vscode/src/extension/view")

const row = (id: string, updated = 1): FolderSession => ({ id, title: `Session ${id}`, time: { created: 1, updated } })

/** A folder summary the way `controller.folderSessions()` builds one: fresh id lists on every call. */
function summary(directory: string, sessions: FolderSession[], running: string[] = []): FolderSessions {
  return { directory, sessions, running: [...running], waiting: [], workerRunning: {}, loaded: true }
}

/** A controller stub: only what the provider reads. */
function controller(folderPath: string, read: () => FolderSessions) {
  return {
    folderPath,
    directory: folderPath,
    currentSessionID: undefined,
    subscribe: () => () => {},
    setVisible: () => {},
    folderSessions: read,
    snapshot: () => ({ view: { turns: [], queued: [], loaded: true } }),
    dispatch: async () => {},
  }
}

/** A registry stub: the provider only asks for the folder list and each folder's controller. */
function registry(folders: Array<{ directory: string; controller: ReturnType<typeof controller> }>) {
  const active = folders[0]!.controller
  return {
    folders,
    get active() {
      return active
    },
    foldersState: () => folders.map((folder, index) => ({ directory: folder.directory, name: folder.directory, displayPath: folder.directory, active: index === 0 })),
    controllerAt: (directory: string) => folders.find((folder) => folder.directory === directory)?.controller,
    directories: () => folders.map((folder) => folder.directory),
    controllers: () => folders.map((folder) => folder.controller),
    onActive: () => () => {},
    onChange: () => () => {},
    onProjectNames: () => () => {},
    projectName: () => undefined,
  }
}

/** The provider with a visible webview that records every message it is given. */
function harness(folders: Array<{ directory: string; controller: ReturnType<typeof controller> }>) {
  const messages: Array<{ type: string; folders: FolderSessions[]; partial?: boolean }> = []
  const provider = new ChatViewProvider({ path: "/ext" } as never, registry(folders) as never, {} as never, { noteVisible() {} } as never)
  const view = {
    visible: true,
    webview: { options: {}, cspSource: "vscode-resource:", postMessage: (message: never) => (messages.push(message), Promise.resolve(true)) },
  }
  ;(provider as unknown as { view: unknown }).view = view
  return {
    provider,
    messages,
    view,
    post: () => (provider as unknown as { postFolderSessions(): void }).postFolderSessions(),
    /** What the webview store holds after applying every message in order. */
    store: () => messages.reduce<FolderSessions[]>((held, message) => applyFolderSessions(held, message.folders, message.partial === true), []),
  }
}

describe("only the folders whose list changed are posted", () => {
  test("a first refresh is full, an unchanged one posts nothing, a changed one carries only that folder", () => {
    const lists = new Map<string, FolderSession[]>([
      ["/a", [row("a1")]],
      ["/b", [row("b1")]],
      ["/c", [row("c1")]],
    ])
    const { post, messages, store } = harness(
      [...lists.keys()].map((directory) => ({ directory, controller: controller(directory, () => summary(directory, lists.get(directory)!, [directory === "/b" ? "b1" : ""].filter(Boolean))) })),
    )

    post()
    expect(messages).toHaveLength(1)
    expect(messages[0]!.partial).toBeUndefined()
    expect(messages[0]!.folders.map((folder) => folder.directory)).toEqual(["/a", "/b", "/c"])

    // The controllers rebuild their id lists on every call; equal content must not count as a change.
    post()
    expect(messages).toHaveLength(1)

    lists.set("/b", [row("b1", 99), row("b2")])
    post()
    expect(messages).toHaveLength(2)
    expect(messages[1]).toMatchObject({ partial: true, folders: [{ directory: "/b" }] })
    expect(store().map((folder) => folder.directory)).toEqual(["/a", "/b", "/c"])
    expect(store()[1]!.sessions.map((session) => session.id)).toEqual(["b1", "b2"])
  })

  test("an untouched folder keeps the object the webview already had", () => {
    const lists = new Map<string, FolderSession[]>([
      ["/a", [row("a1")]],
      ["/b", [row("b1")]],
    ])
    const { post, store } = harness([...lists.keys()].map((directory) => ({ directory, controller: controller(directory, () => summary(directory, lists.get(directory)!)) })))
    post()
    const before = store()
    lists.set("/b", [row("b1", 2)])
    post()
    const after = store()
    expect(after[0]).toBe(before[0])
    expect(after[1]).not.toBe(before[1])
  })

  test("a hidden view is reset: the next post is full again", () => {
    const lists = new Map<string, FolderSession[]>([
      ["/a", [row("a1")]],
      ["/b", [row("b1")]],
    ])
    const { post, messages, view } = harness([...lists.keys()].map((directory) => ({ directory, controller: controller(directory, () => summary(directory, lists.get(directory)!)) })))
    post()
    expect(messages).toHaveLength(1)
    view.visible = false
    post()
    expect(messages).toHaveLength(1)
    view.visible = true
    post()
    expect(messages).toHaveLength(2)
    expect(messages[1]!.partial).toBeUndefined()
    expect(messages[1]!.folders).toHaveLength(2)
  })

  test("a folder that left is posted as a full list, so the webview drops it", () => {
    const folders = [
      { directory: "/a", controller: controller("/a", () => summary("/a", [row("a1")])) },
      { directory: "/b", controller: controller("/b", () => summary("/b", [row("b1")])) },
      { directory: "/c", controller: controller("/c", () => summary("/c", [row("c1")])) },
    ]
    const { post, messages, store } = harness(folders)
    post()
    expect(store()).toHaveLength(3)
    folders.pop()
    post()
    expect(messages[1]!.partial).toBeUndefined()
    expect(messages[1]!.folders.map((folder) => folder.directory)).toEqual(["/a", "/b"])
    expect(store().map((folder) => folder.directory)).toEqual(["/a", "/b"])
  })

  test("a folder that joined is posted as a full list, so the webview learns about it", () => {
    const folders = [
      { directory: "/a", controller: controller("/a", () => summary("/a", [row("a1")])) },
      { directory: "/b", controller: controller("/b", () => summary("/b", [row("b1")])) },
    ]
    const { post, messages, store } = harness(folders)
    post()
    folders.push({ directory: "/c", controller: controller("/c", () => summary("/c", [row("c1")])) })
    post()
    expect(messages[1]!.partial).toBeUndefined()
    expect(store().map((folder) => folder.directory)).toEqual(["/a", "/b", "/c"])
  })

  test("a single folder needs no list: the state already carries it", () => {
    const { post, messages } = harness([{ directory: "/a", controller: controller("/a", () => summary("/a", [row("a1")])) }])
    post()
    expect(messages).toHaveLength(0)
  })
})

describe("sameFolderSessions", () => {
  test("compares the rows by value and the small id lists by content", () => {
    const base = summary("/a", [row("a1")], ["a1"])
    expect(sameFolderSessions(base, summary("/a", [row("a1")], ["a1"]))).toBe(true)
    expect(sameFolderSessions(base, summary("/a", [row("a1", 2)], ["a1"]))).toBe(false)
    expect(sameFolderSessions(base, summary("/a", [row("a1")], []))).toBe(false)
    expect(sameFolderSessions(base, summary("/a", [row("a1")], ["a1", "a2"]))).toBe(false)
    expect(sameFolderSessions(base, { ...base, loaded: false })).toBe(false)
    expect(sameFolderSessions(base, { ...base, workerRunning: { a1: 1 } })).toBe(false)
  })
})

describe("applyFolderSessions", () => {
  test("a full post replaces the list", () => {
    const held = [summary("/a", [row("a1")]), summary("/b", [row("b1")])]
    const next = [summary("/c", [row("c1")])]
    expect(applyFolderSessions(held, next, false)).toBe(next)
  })

  test("a partial post swaps only the folders it names", () => {
    const a = summary("/a", [row("a1")])
    const b = summary("/b", [row("b1")])
    const changed = summary("/b", [row("b1", 5)])
    const next = applyFolderSessions([a, b], [changed], true)
    expect(next[0]).toBe(a)
    expect(next[1]).toBe(changed)
  })

  test("a partial post naming a folder the webview does not hold appends it", () => {
    const a = summary("/a", [row("a1")])
    const b = summary("/b", [row("b1")])
    expect(applyFolderSessions([a], [b], true)).toEqual([a, b])
    expect(applyFolderSessions([a], [], true)).toEqual([a])
  })
})

/**
 * A visible panel in a window nobody is looking at must not count as "on screen": the controller would stamp every
 * turn that ends as seen, and the phone would drop the notice the owner still needs.
 */
describe("the chat view is looked at only while its window has focus", () => {
  /** The provider with a resolved, visible view and recording controllers; `a` is the active folder. */
  function focusHarness(visible = true) {
    const calls: Record<string, boolean[]> = { "/a": [], "/b": [] }
    const make = (path: string) => ({ ...controller(path, () => summary(path, [])), setVisible: ((visible: boolean) => void calls[path]!.push(visible)) as unknown as () => void })
    const folders = [
      { directory: "/a", controller: make("/a") },
      { directory: "/b", controller: make("/b") },
    ]
    const provider = new ChatViewProvider({ path: "/ext" } as never, registry(folders) as never, {} as never, { noteVisible() {} } as never)
    // A resolved, visible view; the focus rule is all that is under test, so the webview itself is not built.
    const view = { visible: visible, webview: { postMessage: () => Promise.resolve(true) } }
    ;(provider as unknown as { view: unknown }).view = view
    ;(provider as unknown as { syncVisible(): void }).syncVisible()
    // What the first sync told each controller, kept for the tests; `calls` then records only what follows.
    const initial = { "/a": [...calls["/a"]!], "/b": [...calls["/b"]!] }
    calls["/a"]!.length = 0
    calls["/b"]!.length = 0
    return { provider, calls, initial, view, sync: () => (provider as unknown as { syncVisible(): void }).syncVisible() }
  }
  const focusChanged = (focused: boolean) => {
    win.focused = focused
    for (const listener of [...windowListeners]) listener()
  }

  test("losing focus takes the active folder off screen; gaining it puts it back", () => {
    win.focused = true
    windowListeners = []
    const { calls, initial } = focusHarness()
    // Focused and visible: the first sync puts the active folder on screen and the other one off.
    expect(initial).toEqual({ "/a": [true], "/b": [false] })
    focusChanged(false)
    expect(calls["/a"]).toEqual([false])
    expect(calls["/b"]).toEqual([false])
    focusChanged(true)
    expect(calls["/a"]).toEqual([false, true])
    expect(calls["/b"]).toEqual([false, false])
  })

  test("a window that starts unfocused never reports a visible folder", () => {
    win.focused = false
    windowListeners = []
    const { calls, initial } = focusHarness()
    // The very first sync already says "off screen" for every folder.
    expect(initial).toEqual({ "/a": [false], "/b": [false] })
    focusChanged(false)
    expect(calls["/a"]!.every((visible) => !visible)).toBe(true)
    focusChanged(true)
    expect(calls["/a"]!.at(-1)).toBe(true)
  })

  test("the panel becoming visible while the window is unfocused is still not a look", () => {
    win.focused = false
    windowListeners = []
    const { calls, initial, view, sync } = focusHarness(false)
    expect(initial).toEqual({ "/a": [false], "/b": [false] })
    view.visible = true
    sync()
    expect(calls["/a"]).toEqual([false])
    expect(calls["/b"]).toEqual([false])
    focusChanged(true)
    expect(calls["/a"]!.at(-1)).toBe(true)
    expect(calls["/b"]!.at(-1)).toBe(false)
  })

  test("the window listener is disposed with the provider", () => {
    win.focused = true
    windowListeners = []
    windowListenersDisposed = 0
    const { provider } = focusHarness()
    expect(windowListeners).toHaveLength(1)
    provider.dispose()
    expect(windowListeners).toHaveLength(0)
    expect(windowListenersDisposed).toBeGreaterThan(0)
  })
})

describe("sessions pane refresh triggers per-folder session refresh without location.reload", () => {
  test("refreshSessions never calls location.reload, refreshes every controller with unscopedFallback, calls onRefresh, and posts updates", async () => {
    const events: string[] = []
    const lists: Record<string, FolderSession[]> = { "/a": [row("a1")], "/b": [row("b1")] }
    const makeCtl = (dir: string) => ({
      ...controller(dir, () => summary(dir, lists[dir]!)),
      refreshSessions: async (opts?: { unscopedFallback?: boolean }) => {
        events.push(`refresh:${dir}:${opts?.unscopedFallback === true}`)
        lists[dir] = [...lists[dir]!, row(`${dir.slice(1)}2`, 5)]
      },
    })
    const folders = [
      { directory: "/a", controller: makeCtl("/a") },
      { directory: "/b", controller: makeCtl("/b") },
    ]
    const reg = {
      ...registry(folders),
      connectedClient: {
        location: {
          reload: async () => {
            events.push("location.reload")
          },
        },
      },
    }
    const posted: unknown[] = []
    const provider = new ChatViewProvider({ path: "/ext" } as never, reg as never, {} as never, { noteVisible() {} } as never, async () => {
      events.push("onRefresh")
    })
    ;(provider as unknown as { view: unknown }).view = {
      visible: true,
      webview: { postMessage: (m: unknown) => (posted.push(m), Promise.resolve(true)) },
    }
    await (provider as unknown as { onMessage(m: unknown): Promise<void> }).onMessage({ type: "host", request: { type: "refreshSessions" } })
    expect(events).not.toContain("location.reload")
    expect(events).toContain("refresh:/a:true")
    expect(events).toContain("refresh:/b:true")
    expect(events.at(-1)).toBe("onRefresh")
    expect(posted.some((m: any) => m.type === "state")).toBe(true)
    expect(posted.some((m: any) => m.type === "folderSessions")).toBe(true)
  })

  test("refreshSessions coalesces rapid double-clicks into one in-flight refresh", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let refreshCount = 0
    const ctl = {
      ...controller("/a", () => summary("/a", [row("a1")])),
      refreshSessions: async () => {
        refreshCount++
        await gate
      },
    }
    const reg = {
      ...registry([{ directory: "/a", controller: ctl }]),
      connectedClient: {},
    }
    const provider = new ChatViewProvider({ path: "/ext" } as never, reg as never, {} as never, { noteVisible() {} } as never)
    ;(provider as unknown as { view: unknown }).view = {
      visible: true,
      webview: { postMessage: () => Promise.resolve(true) },
    }
    const first = (provider as unknown as { onMessage(m: unknown): Promise<void> }).onMessage({ type: "host", request: { type: "refreshSessions" } })
    const second = (provider as unknown as { onMessage(m: unknown): Promise<void> }).onMessage({ type: "host", request: { type: "refreshSessions" } })
    release()
    await Promise.all([first, second])
    expect(refreshCount).toBe(1)

    // Subsequent click after completion starts a fresh refresh.
    await (provider as unknown as { onMessage(m: unknown): Promise<void> }).onMessage({ type: "host", request: { type: "refreshSessions" } })
    expect(refreshCount).toBe(2)
  })

  test("refreshSessions still re-posts cached state when disconnected", async () => {
    let onRefreshCalls = 0
    const posted: Array<{ type: string }> = []
    const ctl = controller("/a", () => summary("/a", [row("a1")]))
    const reg = {
      ...registry([
        { directory: "/a", controller: ctl },
        { directory: "/b", controller: controller("/b", () => summary("/b", [row("b1")])) },
      ]),
      connectedClient: undefined,
    }
    const provider = new ChatViewProvider({ path: "/ext" } as never, reg as never, {} as never, { noteVisible() {} } as never, () => {
      onRefreshCalls++
    })
    ;(provider as unknown as { view: unknown }).view = {
      visible: true,
      webview: { postMessage: (m: { type: string }) => (posted.push(m), Promise.resolve(true)) },
    }
    await (provider as unknown as { onMessage(m: unknown): Promise<void> }).onMessage({ type: "host", request: { type: "refreshSessions" } })
    expect(onRefreshCalls).toBe(0)
    expect(posted.some((m) => m.type === "state")).toBe(true)
    expect(posted.some((m) => m.type === "folderSessions")).toBe(true)
  })
})

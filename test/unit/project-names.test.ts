import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import type { OpenCodeClient } from "@occ/core/api"
import { applyProjectUpdated, checkProjectName, MAX_PROJECT_NAME, normalizeProjectName, projectDisplayName, projectNameOf, type ProjectNameRecord } from "@occ/core/project-names"
import { ProjectNames } from "../../apps/vscode/src/extension/project-names"

const record = (id: string, name?: string, canonical = `/p/${id}`): ProjectNameRecord => ({ id, canonical, name })

const sink = () => {
  const names = new Map<string, string | undefined>()
  return { names, setProjectName: (directory: string, name: string | undefined) => void names.set(directory, name) }
}

/** The two calls `ProjectNames` makes, with a folder → project id map like `location.get` returns. */
function fakeClient(projects: ProjectNameRecord[], locations: Record<string, string | undefined>) {
  const calls = { list: 0, locations: [] as string[] }
  const client = {
    project: {
      list: async () => {
        calls.list++
        return projects
      },
    },
    location: {
      get: async ({ location }: { location: { directory: string } }) => {
        calls.locations.push(location.directory)
        const id = locations[location.directory]
        if (!id) throw new Error("LocationNotFound")
        return { directory: location.directory, project: { id, directory: location.directory, canonical: location.directory } }
      },
    },
  }
  return { client: client as unknown as OpenCodeClient, calls }
}

describe("project name helpers", () => {
  test("names are trimmed; an empty name means no name", () => {
    expect(normalizeProjectName("  My Project  ")).toBe("My Project")
    expect(normalizeProjectName("")).toBeUndefined()
    expect(normalizeProjectName("   ")).toBeUndefined()
    expect(normalizeProjectName(undefined)).toBeUndefined()
  })

  test("an empty input clears the name; a long one is rejected, not truncated", () => {
    expect(checkProjectName("")).toEqual({ ok: true, name: undefined })
    expect(checkProjectName("   ")).toEqual({ ok: true, name: undefined })
    expect(checkProjectName("  Renamed  ")).toEqual({ ok: true, name: "Renamed" })
    expect(checkProjectName("x".repeat(MAX_PROJECT_NAME))).toEqual({ ok: true, name: "x".repeat(MAX_PROJECT_NAME) })
    expect(checkProjectName("x".repeat(MAX_PROJECT_NAME + 1))).toMatchObject({ ok: false })
  })

  test("a name is looked up by project id, never by the canonical folder", () => {
    const projects = [record("other", "Other name", "/same/folder"), record("ours", "Our name", "/same/folder")]
    expect(projectNameOf("ours", projects)).toBe("Our name")
    expect(projectNameOf("missing", projects)).toBeUndefined()
    expect(projectNameOf(undefined, projects)).toBeUndefined()
  })

  test("a folder shows its project name, else its workspace name", () => {
    expect(projectDisplayName("OpenCode VS code Ext", "opencode-vscode")).toBe("OpenCode VS code Ext")
    expect(projectDisplayName(undefined, "opencode-vscode")).toBe("opencode-vscode")
    expect(projectDisplayName("   ", "opencode-vscode")).toBe("opencode-vscode")
  })

  test("project.updated sets or removes one id without touching the rest", () => {
    const before = new Map([
      ["a", "A"],
      ["b", "B"],
    ])
    const named = applyProjectUpdated(before, record("b", "Bee"))
    expect([...named]).toEqual([
      ["a", "A"],
      ["b", "Bee"],
    ])
    const cleared = applyProjectUpdated(named, record("b", "  "))
    expect([...cleared]).toEqual([["a", "A"]])
    expect([...before]).toEqual([
      ["a", "A"],
      ["b", "B"],
    ])
  })
})

describe("ProjectNames: the folders' names from the server", () => {
  test("the folder's project id decides which name is used when a canonical path has several records", async () => {
    const projects = [record("first", "First record", "/w/a"), record("second", "Second record", "/w/a")]
    const { client } = fakeClient(projects, { "/w/a": "second", "/w/b": "first" })
    const names = sink()
    await new ProjectNames(names).refresh(client, ["/w/a", "/w/b"])
    expect(names.names.get("/w/a")).toBe("Second record")
    expect(names.names.get("/w/b")).toBe("First record")
  })

  test("a folder without a name gets none; a missing location keeps nothing", async () => {
    const { client } = fakeClient([record("a")], { "/w/a": "a" })
    const names = sink()
    await new ProjectNames(names).refresh(client, ["/w/a", "/w/gone"])
    expect(names.names.get("/w/a")).toBeUndefined()
    expect(names.names.has("/w/gone")).toBe(true)
    expect(names.names.get("/w/gone")).toBeUndefined()
  })

  test("project.updated renames the folder that uses that project id, and an empty name clears it", async () => {
    const { client } = fakeClient([record("a", "Before")], { "/w/a": "a", "/w/b": "b" })
    const names = sink()
    const tracker = new ProjectNames(names)
    await tracker.refresh(client, ["/w/a", "/w/b"])
    tracker.apply({ type: "project.updated", data: record("a", "After") })
    expect(names.names.get("/w/a")).toBe("After")
    expect(names.names.get("/w/b")).toBeUndefined()
    tracker.apply({ type: "project.updated", data: record("a", "") })
    expect(names.names.get("/w/a")).toBeUndefined()
    // Another project's event changes nothing.
    tracker.apply({ type: "project.updated", data: record("b", "B name") })
    expect(names.names.get("/w/a")).toBeUndefined()
    expect(names.names.get("/w/b")).toBe("B name")
  })

  test("a folder added after the refresh is resolved on demand and cached", async () => {
    const { client, calls } = fakeClient([record("late", "Late name")], { "/w/late": "late" })
    const names = sink()
    const tracker = new ProjectNames(names)
    expect(await tracker.resolve(client, "/w/late")).toEqual({ projectID: "late", name: "Late name" })
    expect(names.names.get("/w/late")).toBe("Late name")
    expect(await tracker.resolve(client, "/w/late")).toEqual({ projectID: "late", name: "Late name" })
    expect(calls.locations).toEqual(["/w/late"])
  })

  test("a name this window saved is shown before the event arrives", () => {
    const names = sink()
    const tracker = new ProjectNames(names)
    tracker.set("/w/a", "a", "Typed name")
    expect(names.names.get("/w/a")).toBe("Typed name")
    tracker.set("/w/a", "a", undefined)
    expect(names.names.get("/w/a")).toBeUndefined()
  })

  test("a failing project.list keeps the names already shown", async () => {
    const lines: string[] = []
    const names = sink()
    const tracker = new ProjectNames(names, (line) => lines.push(line))
    const failing = { project: { list: async () => Promise.reject(new Error("offline")) } } as unknown as OpenCodeClient
    await tracker.refresh(failing, ["/w/a"])
    expect(lines.join("\n")).toContain("project.list failed")
    expect(names.names.has("/w/a")).toBe(false)
  })

  test("syncProjectID updates the cached projectID and clears stale names when a folder's project changes", async () => {
    const projects = [record("prj_old", "Old Name", "/w/a"), record("prj_named", "New Name", "/w/a")]
    const { client, calls } = fakeClient(projects, { "/w/a": "prj_old" })
    const names = sink()
    const tracker = new ProjectNames(names)
    await tracker.refresh(client, ["/w/a"])
    expect(names.names.get("/w/a")).toBe("Old Name")
    calls.list = 0

    // Moving to an unnamed new project (e.g. after git init) clears the stale name immediately.
    await tracker.syncProjectID(client, "/w/a", "prj_unnamed")
    expect(names.names.get("/w/a")).toBeUndefined()
    expect(calls.list).toBe(1)
    // Subsequent resolve uses the new projectID without falling back to the old cached one.
    expect(await tracker.resolve(client, "/w/a")).toEqual({ projectID: "prj_unnamed", name: undefined })

    // Moving to a project that already has a name fetches and applies the new name.
    await tracker.syncProjectID(client, "/w/a", "prj_named")
    expect(names.names.get("/w/a")).toBe("New Name")
    expect(await tracker.resolve(client, "/w/a")).toEqual({ projectID: "prj_named", name: "New Name" })
  })

  test("syncProjectID ignores stale in-flight project.list responses and matches Windows casing", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const names = sink()
    const tracker = new ProjectNames(names)
    const client = {
      project: {
        list: async () => {
          await gate
          return [record("prj_a", "Name A"), record("prj_b", "Name B")]
        },
      },
      location: {
        get: async () => ({ directory: "D:\\Work\\a", project: { id: "prj_0", directory: "D:\\Work\\a", canonical: "D:\\Work\\a" } }),
      },
    } as unknown as OpenCodeClient
    await tracker.syncProjectID(undefined, "d:\\Work\\a", "prj_0")
    const first = tracker.syncProjectID(client, "D:\\Work\\a", "prj_a")
    // Before project.list resolves, projectID changes again to prj_b.
    await tracker.syncProjectID(undefined, "d:\\Work\\a", "prj_b")
    release()
    await first
    expect(names.names.get("d:\\Work\\a")).toBeUndefined()
    expect(await tracker.resolve({ project: { list: async () => [record("prj_b", "Name B")] } } as unknown as OpenCodeClient, "d:\\Work\\a")).toEqual({
      projectID: "prj_b",
      name: "Name B",
    })
  })

  test("refresh respects live controller projectID when location.get returns stale projectID", async () => {
    const projects = [record("prj_old", "Stale Name", "/w/a"), record("prj_new", "Live Name", "/w/a")]
    const { client, calls } = fakeClient(projects, { "/w/a": "prj_old" })
    const names = sink()
    let liveProjectID: string | undefined = "prj_new"
    const tracker = new ProjectNames(names, undefined, (dir) => (dir === "/w/a" ? liveProjectID : undefined))
    await tracker.refresh(client, ["/w/a"])
    expect(names.names.get("/w/a")).toBe("Live Name")
    expect(calls.locations).toEqual([])
    expect(await tracker.resolve(client, "/w/a")).toEqual({ projectID: "prj_new", name: "Live Name" })

    // If the live projectID changes to an unnamed project, refresh clears the stale name even if location.get still returns prj_old.
    liveProjectID = "prj_unnamed"
    await tracker.refresh(client, ["/w/a"])
    expect(names.names.get("/w/a")).toBeUndefined()
  })

  test("refresh falls back to Windows casing-matched cached projectID when location.get fails", async () => {
    const projects = [record("prj_win", "Windows Project", "D:\\Work\\a")]
    const names = sink()
    const tracker = new ProjectNames(names)
    await tracker.syncProjectID(undefined, "D:\\Work\\a", "prj_win")
    const client = {
      project: { list: async () => projects },
      location: {
        get: async () => {
          throw new Error("Location not found")
        },
      },
    } as unknown as OpenCodeClient
    await tracker.refresh(client, ["d:\\Work\\a"])
    expect(names.names.get("D:\\Work\\a")).toBe("Windows Project")
  })

  test("in-flight syncProjectID does not overwrite concurrent set() or project.updated for the same projectID", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const names = sink()
    const tracker = new ProjectNames(names)
    const client = {
      project: {
        list: async () => {
          await gate
          return [record("prj_new", "Stale List Name")]
        },
      },
    } as unknown as OpenCodeClient
    const pending = tracker.syncProjectID(client, "/w/a", "prj_new")
    // User renames or SSE project.updated arrives while project.list is in flight.
    tracker.set("/w/a", "prj_new", "Saved Live Name")
    release()
    await pending
    expect(names.names.get("/w/a")).toBe("Saved Live Name")

    // Also guard against concurrent project.updated SSE event.
    let release2!: () => void
    const gate2 = new Promise<void>((r) => (release2 = r))
    const client2 = {
      project: {
        list: async () => {
          await gate2
          return [record("prj_next", "Old List Name")]
        },
      },
    } as unknown as OpenCodeClient
    const pending2 = tracker.syncProjectID(client2, "/w/a", "prj_next")
    tracker.apply({ type: "project.updated", data: record("prj_next", "SSE Live Name") })
    release2()
    await pending2
    expect(names.names.get("/w/a")).toBe("SSE Live Name")
  })
})

describe("the rename command is wired into VS Code", () => {
  const pkg = JSON.parse(readFileSync("apps/vscode/package.json", "utf8")) as { contributes: { commands: Array<{ command: string; title?: string; category?: string }> } }

  test("the command is contributed with the palette title", () => {
    expect(pkg.contributes.commands.find((command) => command.command === "opencode.renameProject")).toMatchObject({ title: "Rename Project…", category: "OpenCode" })
  })

  test("the extension registers it for the chat view's active folder, or a project group's own folder", () => {
    const src = readFileSync("apps/vscode/src/extension/extension.ts", "utf8")
    // The sessions pane's pencil passes a project group's directory; the palette passes nothing and keeps the active folder.
    expect(src).toContain(`registerCommand("opencode.renameProject", (arg?: unknown) => renameProject(directoryArg(arg)))`)
    expect(src).toContain("projectNames.refresh(conn.client, folders.directories())")
    expect(src).toContain("projectNames.syncProjectID(folders.connectedClient, directory, projectID)")
    expect(src).toContain("folders.controllerAt(directory)?.getProjectID()")
  })

  test("the Settings page has a row for it, and its command set follows the rows", () => {
    const src = readFileSync("apps/vscode/src/extension/settings-page.ts", "utf8")
    expect(src).toContain(`command: "opencode.renameProject"`)
    expect(src).toContain("...ACTIONS.map((action) => action.command)")
  })
})

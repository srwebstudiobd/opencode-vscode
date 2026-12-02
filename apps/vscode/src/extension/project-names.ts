import type { EventEnvelope, OpenCodeClient } from "@occ/core/api"
import { errorMessage } from "@occ/core/errors"
import { sameDirectory } from "@occ/core/paths"
import { applyProjectUpdated, normalizeProjectName, projectNameOf, type ProjectNameRecord } from "@occ/core/project-names"

/** Where the names go: the folder registry, which the chat view reads. */
export type ProjectNameSink = { setProjectName(directory: string, name: string | undefined): void }

type Known = { projectID: string; name?: string }

/**
 * OpenCode's project names for this window's folders.
 *
 * The authoritative project id of a folder comes from `location.get`, not from `project.list`: the server can hold
 * several project records for one canonical path, and only one of them is the folder's project. Names then come from
 * `project.list` by that id. A `project.updated` event (a rename in the browser UI) updates the name
 * live, and a reconnect refetches everything.
 *
 * No `vscode` import, so the lookup rules are unit-tested with a small fake client.
 */
export class ProjectNames {
  private readonly known = new Map<string, Known>()
  /** Project id → name, for `project.updated` payloads that arrive before a folder is known. */
  private readonly names = new Map<string, string>()
  /** Per-project version bumped on explicit `set()` or `project.updated` so stale `project.list` reads never win. */
  private readonly versions = new Map<string, number>()

  constructor(
    private readonly sink: ProjectNameSink,
    private readonly log?: (line: string) => void,
    private readonly projectIDFor?: (directory: string) => string | undefined,
  ) {}

  private bumpVersion(projectID: string): void {
    this.versions.set(projectID, (this.versions.get(projectID) ?? 0) + 1)
  }

  /** Refetch every folder's project id and name. Failures keep the names already shown. */
  async refresh(client: OpenCodeClient, directories: readonly string[]): Promise<void> {
    const before = new Map(this.versions)
    let projects: ProjectNameRecord[]
    try {
      projects = (await client.project.list({})).map((project) => ({ id: project.id, canonical: project.canonical, name: project.name }))
    } catch (e) {
      this.log?.(`project.list failed: ${errorMessage(e)}. Keeping the project names already shown.`)
      return
    }
    for (const project of projects) {
      if ((this.versions.get(project.id) ?? 0) !== (before.get(project.id) ?? 0)) continue
      const name = normalizeProjectName(project.name)
      if (name) this.names.set(project.id, name)
      else this.names.delete(project.id)
    }
    const located = await Promise.all(
      directories.map(async (directory) => {
        const key = this.resolveKey(directory)
        const liveID = this.projectIDFor?.(directory)
        if (liveID) return { directory, projectID: liveID }
        try {
          const info = await client.location.get({ location: { directory } })
          const projectID = typeof info?.project?.id === "string" && info.project.id ? info.project.id : undefined
          return { directory, projectID: this.projectIDFor?.(directory) ?? projectID }
        } catch (e) {
          this.log?.(`location.get failed for ${directory}: ${errorMessage(e)}. Using the name already shown.`)
          return { directory, projectID: this.projectIDFor?.(directory) ?? this.known.get(key)?.projectID }
        }
      }),
    )
    for (const { directory, projectID } of located) {
      const key = this.resolveKey(directory)
      const authoritativeID = this.projectIDFor?.(directory) ?? projectID
      const name = authoritativeID ? this.names.get(authoritativeID) : undefined
      if (authoritativeID) this.known.set(key, { projectID: authoritativeID, name })
      else this.known.delete(key)
      this.sink.setProjectName(key, name)
    }
  }

  /** A `project.updated` event carries the whole project; apply it to the folder that uses that project id. */
  apply(ev: EventEnvelope): void {
    if (ev.type !== "project.updated") return
    const project = ev.data as ProjectNameRecord | undefined
    if (!project || typeof project.id !== "string" || !project.id) return
    this.bumpVersion(project.id)
    const next = applyProjectUpdated(this.names, project)
    this.names.clear()
    for (const [id, name] of next) this.names.set(id, name)
    const name = normalizeProjectName(project.name)
    for (const [directory, known] of [...this.known]) {
      if (known.projectID !== project.id) continue
      this.known.set(directory, { projectID: known.projectID, name })
      this.sink.setProjectName(directory, name)
    }
  }

  /**
   * Update a folder's cached project id when the controller learns it changed (e.g. `git init`, remote change, or
   * `session.moved`), clearing any stale name from the previous project id and fetching the new project's name if
   * needed.
   */
  async syncProjectID(client: OpenCodeClient | undefined, directory: string, projectID: string): Promise<void> {
    if (!directory || !projectID) return
    const key = this.resolveKey(directory)
    const existing = this.known.get(key)
    if (existing?.projectID === projectID) return
    const cached = this.names.get(projectID)
    this.known.set(key, { projectID, name: cached })
    this.sink.setProjectName(key, cached)
    if (cached !== undefined || !client) return
    const before = new Map(this.versions)
    const targetVersion = before.get(projectID) ?? 0
    try {
      const projects = (await client.project.list({})).map((project) => ({ id: project.id, canonical: project.canonical, name: project.name }))
      for (const project of projects) {
        if ((this.versions.get(project.id) ?? 0) !== (before.get(project.id) ?? 0)) continue
        const name = normalizeProjectName(project.name)
        if (name) this.names.set(project.id, name)
        else this.names.delete(project.id)
      }
      if (this.known.get(key)?.projectID !== projectID) return
      if ((this.versions.get(projectID) ?? 0) !== targetVersion) return
      const name = this.names.get(projectID)
      this.known.set(key, { projectID, name })
      this.sink.setProjectName(key, name)
    } catch (e) {
      this.log?.(`project.list failed for ${key}: ${errorMessage(e)}`)
    }
  }

  /** The project of one folder, fetched when the folder was added after the last refresh. */
  async resolve(client: OpenCodeClient, directory: string): Promise<Known | undefined> {
    const key = this.resolveKey(directory)
    const liveID = this.projectIDFor?.(directory)
    const known = this.known.get(key)
    const currentID = liveID ?? known?.projectID
    if (known && known.projectID === currentID && known.name) return known
    if (currentID) {
      // The id is known (or updated live) but the name may not have been fetched yet: ask the list once.
      const before = this.versions.get(currentID) ?? 0
      try {
        const fetched = projectNameOf(currentID, await client.project.list({}))
        if ((this.versions.get(currentID) ?? 0) !== before) return this.known.get(key) ?? { projectID: currentID, name: this.names.get(currentID) }
        this.known.set(key, { projectID: currentID, name: fetched })
        this.sink.setProjectName(key, fetched)
        return { projectID: currentID, name: fetched }
      } catch (e) {
        this.log?.(`project.list failed for ${key}: ${errorMessage(e)}`)
        return known && known.projectID === currentID ? known : { projectID: currentID, name: this.names.get(currentID) }
      }
    }
    try {
      const info = await client.location.get({ location: { directory } })
      const projectID = this.projectIDFor?.(directory) ?? (typeof info?.project?.id === "string" && info.project.id ? info.project.id : undefined)
      if (!projectID) return undefined
      let name: string | undefined
      try {
        name = projectNameOf(projectID, await client.project.list({}))
      } catch (e) {
        this.log?.(`project.list failed for ${key}: ${errorMessage(e)}`)
      }
      this.known.set(key, { projectID, name })
      this.sink.setProjectName(key, name)
      return { projectID, name }
    } catch (e) {
      this.log?.(`location.get failed for ${key}: ${errorMessage(e)}`)
      return undefined
    }
  }

  /** Remember a name this window just saved, before the server's `project.updated` event arrives. */
  set(directory: string, projectID: string, name: string | undefined): void {
    const key = this.resolveKey(directory)
    this.bumpVersion(projectID)
    const next = normalizeProjectName(name)
    this.known.set(key, { projectID, name: next })
    if (next) this.names.set(projectID, next)
    else this.names.delete(projectID)
    this.sink.setProjectName(key, next)
  }

  private resolveKey(directory: string): string {
    if (this.known.has(directory)) return directory
    for (const candidate of this.known.keys()) {
      if (sameDirectory(candidate, directory)) return candidate
    }
    return directory
  }
}

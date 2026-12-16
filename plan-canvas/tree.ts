// The sidebar's view of a session's canvases, as a collapsible tree.
//
// Canvas paths are relative to the session directory, so `plan.md` is the root
// file and `research/notes.md` sits under a folder. The sidebar draws them the
// way the directory-tree plugin does: folders carry a marker and a depth, and a
// collapsed folder hides its children. Pure and dependency-free so the ordering
// and the visibility rule can be unit tested.

import { canvasLabel } from "./path.ts"

export type CanvasRow = {
  readonly kind: "file" | "dir"
  /** Path relative to the session directory; also the key that toggles a folder. */
  readonly path: string
  /** What the row shows: a folder's name, or a file's path with `.md` dropped. */
  readonly name: string
  /** Nesting level, 0 for the root. */
  readonly depth: number
}

type Branch = { dirs: Map<string, Branch>; files: string[] }

// Manual comparison rather than localeCompare so the order does not depend on
// the host's locale: case-insensitive first, then by code unit to break ties.
function order(a: string, b: string, pinned: string): number {
  if (pinned !== "") {
    const pa = a === pinned ? 0 : 1
    const pb = b === pinned ? 0 : 1
    if (pa !== pb) return pa - pb
  }
  const low = a.toLowerCase()
  const lowOther = b.toLowerCase()
  if (low !== lowOther) return low < lowOther ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

// The rows the sidebar renders for `paths` while `expanded` holds the open
// folders. A folder is closed until its path is in `expanded`, so an empty set
// is the collapsed start; the root itself always shows its own children.
//
// `pinned` is a path that sorts first among its siblings, used for `plan.md`.
// It applies at the root only: a nested file happens to share the name.
export function canvasTree(
  paths: readonly string[],
  expanded: ReadonlySet<string>,
  pinned = "",
): readonly CanvasRow[] {
  const root: Branch = { dirs: new Map(), files: [] }
  for (const path of paths) {
    const segments = path.split("/").filter((segment) => segment !== "")
    if (segments.length === 0) continue
    let branch = root
    for (const dir of segments.slice(0, -1)) {
      let next = branch.dirs.get(dir)
      if (!next) {
        next = { dirs: new Map(), files: [] }
        branch.dirs.set(dir, next)
      }
      branch = next
    }
    const file = segments[segments.length - 1]!
    if (!branch.files.includes(file)) branch.files.push(file)
  }

  const rows: CanvasRow[] = []
  const walk = (branch: Branch, base: string, depth: number) => {
    const names = [...new Set([...branch.dirs.keys(), ...branch.files])]
    names.sort((a, b) => {
      const pathOf = (name: string) => (base === "" ? name : `${base}/${name}`)
      return order(pathOf(a), pathOf(b), depth === 0 ? pinned : "")
    })
    for (const name of names) {
      const path = base === "" ? name : `${base}/${name}`
      const dir = branch.dirs.get(name)
      if (dir) {
        rows.push({ kind: "dir", path, name, depth })
        if (expanded.has(path)) walk(dir, path, depth + 1)
        continue
      }
      rows.push({ kind: "file", path, name: canvasLabel(name), depth })
    }
  }
  walk(root, "", 0)
  return rows
}

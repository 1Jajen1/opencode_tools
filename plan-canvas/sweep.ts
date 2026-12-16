// The startup sweep for canvas directories whose session is gone.
//
// A session deleted while the server was down leaves its canvas behind, and
// nothing else would ever visit it. This module owns the rule; index.ts calls it
// once at setup, so an orphan is seen on the next start.
//
// It is dependency-free apart from the filesystem so it can be tested with
// `node --test`; index.ts imports the plugin runtime, which a test cannot load.

import { readdir, rm } from "node:fs/promises"
import { join } from "node:path"

// Removes canvas directories under `root` whose session no longer exists,
// leaving one whose lookup failed alone: the directory names are session ids, so
// this only runs where the plugin owns the tree.
//
// A lookup that throws is treated as "unknown", never as "gone": deleting a
// live session's plan because the session API hiccuped is worse than keeping an
// orphan for another start.
export async function sweepOrphans(
  root: string,
  exists: (sessionID: string) => Promise<boolean>,
): Promise<{ removed: string[]; kept: string[] }> {
  const removed: string[] = []
  const kept: string[] = []
  let entries: string[]
  try {
    entries = await readdir(root)
  } catch {
    return { removed, kept }
  }
  for (const entry of entries) {
    // Only a plain name can be a session id; a file named otherwise was not
    // written by this plugin and is not the sweep's to remove.
    if (!/^[A-Za-z0-9_-]+$/.test(entry)) {
      kept.push(entry)
      continue
    }
    let alive: boolean
    try {
      alive = await exists(entry)
    } catch {
      kept.push(entry)
      continue
    }
    if (alive) {
      kept.push(entry)
      continue
    }
    try {
      await rm(join(root, entry), { recursive: true, force: true })
      removed.push(entry)
    } catch {
      kept.push(entry)
    }
  }
  return { removed, kept }
}

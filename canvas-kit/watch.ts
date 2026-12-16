// The canvas change poll.
//
// Shared by canvas-kit (sidebar list, panel) and by plan-canvas's own tests, so
// it moved here when the two plugins gained a common consumer. The plugin
// re-exports it from plan-canvas/watch.ts for callers that still import it
// there.
//
// A path is sampled on a short interval instead of watched with fs.watch: a
// poll picks up writes from any source (the plan_edit tool, a hand edit,
// write/edit/patch, an editor that saves through a temp file and a rename) on
// every platform, while fs.watch misses atomic-saves on some inotify setups and
// has no recursive mode on Linux. A session holds a small tree of small text
// files, so the walk is cheaper than the bookkeeping a watcher needs.

import { readdir, stat } from "node:fs/promises"
import { join } from "node:path"

// How deep the walk goes. A canvas tree is a handful of files named by a model,
// not a filesystem; this bounds the walk against a misnamed directory that
// happens to hold a checkout.
const MAX_DEPTH = 4

// Signature of a canvas tree: every file's path, mtime and size, sorted, so a
// nested write, a new file and a save that recreates a file in one tick all
// change it. Directories are walked, not listed as entries, so an empty
// directory reads the same as no directory.
const signature = async (dir: string, depth = 0): Promise<string> => {
  let entries: string[] = []
  try {
    entries = (await readdir(dir)).sort()
  } catch {
    // Missing directory: two "missing" samples compare equal.
    return "none"
  }
  const parts: string[] = []
  for (const entry of entries) {
    const full = join(dir, entry)
    let info
    try {
      info = await stat(full)
    } catch {
      // Vanished between the listing and the stat: the next sample sees it.
      continue
    }
    if (info.isDirectory()) {
      if (depth < MAX_DEPTH) {
        const nested = await signature(full, depth + 1)
        if (nested !== "none") parts.push(`${entry}/{${nested}}`)
      } else parts.push(`${entry}/`)
    } else {
      parts.push(`${entry}:${info.mtimeMs}:${info.size}`)
    }
  }
  return parts.join(",")
}

export type Poll = {
  stop: () => void
}

// Calls `onChange` whenever the tree's signature differs from the last reported
// one. The first sample is taken as the baseline without a callback, so opening
// a panel does not report the state it already rendered.
export const pollCanvas = (
  dir: string,
  onChange: () => void,
  intervalMs = 500,
): Poll => {
  let stopped = false
  let current: string | undefined
  let timer: NodeJS.Timeout | undefined

  const tick = async (): Promise<void> => {
    const next = await signature(dir)
    // A sample that lands after stop() must not schedule another round.
    if (stopped) return
    if (current !== undefined && current !== next) onChange()
    current = next
  }

  // Chained timeouts rather than setInterval: a slow filesystem delays the next
  // sample instead of queueing them, and stop() cancels a sample in flight.
  const schedule = (): void => {
    timer = setTimeout(() => {
      void tick().finally(() => {
        if (!stopped) schedule()
      })
    }, intervalMs)
    // A panel poll must not keep the process alive on its own.
    timer.unref?.()
  }

  schedule()

  return {
    stop: () => {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = undefined
    },
  }
}

// Every canvas file under `dir`, as paths relative to it and sorted. Used by
// the poll's consumers to label a list; the same walk the signature makes, so
// the list and the change detection cannot disagree about what is a canvas.
export const listCanvases = async (dir: string): Promise<string[]> => {
  const out: string[] = []
  const walk = async (current: string, prefix: string, depth: number): Promise<void> => {
    let entries: string[]
    try {
      entries = await readdir(current)
    } catch {
      return
    }
    for (const entry of entries.sort()) {
      const full = join(current, entry)
      const relative = prefix ? `${prefix}/${entry}` : entry
      let info
      try {
        info = await stat(full)
      } catch {
        continue
      }
      if (info.isDirectory()) {
        if (depth < MAX_DEPTH) await walk(full, relative, depth + 1)
      } else if (entry.endsWith(".md")) out.push(relative)
    }
  }
  await walk(dir, "", 0)
  return out.sort()
}

// The shared canvas summary store.
//
// Every slot that shows a session's canvases — the sidebar list and the panel —
// asks the same question about the same session, so they read through one
// store: the answer cannot disagree between them, and only one of them polls.
//
// A session holds a tree of canvases, so the store tracks a list: each canvas'
// relative path and its one-line summary. The sidebar draws the list, the panel
// the selected one.
//
// Refcounted per session: the first subscriber lists once and starts the poll,
// the last one to leave stops it. A TUI with neither surface visible does no
// disk work. Events are pushed in by the plugin, because the RPC object belongs
// to the plugin and this module must not know which canvas kind it is.
//
// The store is logic only, with no Solid primitives: the host gives plugins a
// single Solid copy, and a test importing `solid-js` in this directory could
// resolve a second one from the repo's node_modules. Subscribers create their
// own signals and the store calls their setters, so nothing here needs a
// reactive scheduler and the behaviour is directly testable.

import { pollCanvas } from "./watch.ts"

/** What one canvas says about itself, in the form the surfaces need. */
export type Summary = { readonly path: string; readonly line: string }
export type Summarize = (path: string, md: string | null) => string

/** A subscriber's reactive state, owned by the caller. */
export type Sink = {
  /** Every canvas the session holds that has content, in path order. */
  readonly setCanvases: (value: readonly Summary[]) => void
}

export type CanvasSummary = {
  /** Drops this subscriber; the poll ends when the last one leaves. */
  readonly release: () => void
}

type Entry = {
  /** Every live subscriber for this session. */
  readonly sinks: Set<Sink>
  /** What the last read concluded; a late subscriber starts from it. */
  value: readonly Summary[]
  users: number
  poll?: { stop: () => void }
}

// Keyed by plugin and session: two canvas kinds in one session are two
// different canvases and must not share an entry.
const entries = new Map<string, Entry>()

const key = (plugin: string, sessionID: string) => `${plugin}\u0000${sessionID}`

// Session ids arrive from the host and become paths, so an unusable one is
// rejected here rather than polled. A home screen has no session at all, which
// is not an error.
const valid = (sessionID: string | undefined): sessionID is string =>
  sessionID !== undefined && /^[A-Za-z0-9_-]+$/.test(sessionID)

export function canvasSummary(options: {
  /** Plugin id, so two canvas kinds never share an entry. */
  readonly plugin: string
  readonly sessionID: string | undefined
  /** Directory the poll samples, from the same root as the files. */
  readonly dir: string | undefined
  /** Lists the session's canvas paths over RPC. */
  readonly list: (sessionID: string) => Promise<readonly string[]>
  /** Reads one canvas over RPC; resolves to its text, or null when absent. */
  readonly read: (sessionID: string, path: string) => Promise<string | null>
  /** The one-line summary for a canvas; empty means "do not list it". */
  readonly summarize: Summarize
  /** The subscriber's signals, written on every read. */
  readonly sink: Sink
  readonly intervalMs?: number
}): CanvasSummary {
  if (!valid(options.sessionID)) return { release: () => undefined }
  const sessionID = options.sessionID
  const entryKey = key(options.plugin, sessionID)

  let entry = entries.get(entryKey)
  if (!entry) {
    entry = { sinks: new Set(), users: 0, value: [] }
    entries.set(entryKey, entry)
  }
  const owned: Entry = entry
  owned.users += 1
  owned.sinks.add(options.sink)
  const first = owned.users === 1

  const apply = (value: readonly Summary[]) => {
    owned.value = value
    for (const sink of owned.sinks) sink.setCanvases(value)
  }

  // Only the first subscriber lists and polls. Each load carries a ticket so a
  // slow answer cannot overwrite a fresher one.
  let ticket = 0
  const load = async (): Promise<void> => {
    const mine = ++ticket
    try {
      const paths = await options.list(sessionID)
      const canvases = await Promise.all(
        paths.map(async (path) => {
          const md = await options.read(sessionID, path)
          return { path, line: options.summarize(path, md) }
        }),
      )
      if (mine !== ticket) return
      // An empty line is a canvas with headings and nothing else; it is not
      // worth a row in the list.
      apply(canvases.filter((canvas) => canvas.line !== ""))
    } catch {
      // A failed read is not an absent canvas, but the sidebar has nothing
      // better to show than its last good state; the panel reports the error in
      // full.
      if (mine !== ticket) return
      apply([])
    }
  }

  if (first) {
    void load()
    if (options.dir) owned.poll = pollCanvas(options.dir, () => void load(), options.intervalMs)
  } else {
    // Joining a session already being watched: show what is known now instead
    // of an empty card until the next poll.
    apply(owned.value)
  }

  let released = false
  return {
    release: () => {
      if (released) return
      released = true
      owned.sinks.delete(options.sink)
      owned.users -= 1
      if (owned.users > 0) return
      owned.poll?.stop()
      owned.poll = undefined
      entries.delete(entryKey)
    },
  }
}

/**
 * Hands a value the caller already read (from an RPC event, say) to whoever is
 * watching that session. Creates nothing: a session nobody is showing has no
 * state to update, and the next subscriber will read afresh.
 */
export function pushSummary(plugin: string, sessionID: string, value: readonly Summary[]): void {
  const owned = entries.get(key(plugin, sessionID))
  if (!owned) return
  owned.value = value
  for (const sink of owned.sinks) sink.setCanvases(value)
}

/** The current list for a session, without subscribing. Empty when unwatched. */
export function peekSummary(plugin: string, sessionID: string): readonly Summary[] {
  return entries.get(key(plugin, sessionID))?.value ?? []
}

/** Stops every poll. For tests, and for a plugin torn down as a whole. */
export function resetSummaries(): void {
  for (const owned of entries.values()) owned.poll?.stop()
  entries.clear()
}

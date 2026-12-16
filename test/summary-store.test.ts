// The plan-canvas summary store shared by the sidebar list and the panel.
//
// The store is logic only (canvas-kit/summary.ts), so it is testable without a
// Solid runtime: a test passes a plain sink and asserts what the store writes
// into it. What matters is that one poll serves every subscriber, that the last
// release ends it, that a session's canvases all reach the list, and that an
// event push reaches the sidebar.

import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { canvasSummary, pushSummary, resetSummaries } from "../canvas-kit/summary.ts"
import { listCanvases } from "../canvas-kit/watch.ts"
import type { Summary } from "../canvas-kit/summary.ts"

const PLAN = "plan.md"

let reads = 0
const list = async (): Promise<readonly string[]> => [PLAN]

// Reads echo the path, so a test can tell which canvas a line came from.
const read = async (_sessionID: string, path: string): Promise<string | null> => {
  reads += 1
  return `# Plan canvas\n\n## Goal\n\n${path}\n`
}

// A canvas with headings and no body is not worth a row, so an empty line is
// the store's "hide it" signal.
const summarize = (_path: string, md: string | null): string => (md === null ? "" : `${md.length}`)

const sink = () => {
  let value: readonly Summary[] = []
  return {
    sink: { setCanvases: (next: readonly Summary[]) => (value = next) },
    value: () => value,
  }
}

// A settled value: the first read is async, so give it a turn of the loop.
const settled = async (check: () => boolean, timeoutMs = 2000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

test("every canvas a session holds reaches the subscriber", async () => {
  resetSummaries()
  const target = sink()
  const summary = canvasSummary({
    plugin: "p",
    sessionID: "ses_a",
    dir: undefined,
    list: async () => [PLAN, "research/notes.md"],
    read,
    summarize,
    sink: target.sink,
  })
  try {
    await settled(() => target.value().length === 2)
    assert.deepEqual(
      target.value().map((canvas) => canvas.path),
      [PLAN, "research/notes.md"],
      "the list keeps the RPC's path order",
    )
  } finally {
    summary.release()
  }
})

test("a canvas with no body is not listed", async () => {
  resetSummaries()
  const target = sink()
  const summary = canvasSummary({
    plugin: "p",
    sessionID: "ses_hide",
    dir: undefined,
    list: async () => [PLAN, "empty.md"],
    read: async (_sessionID, path) => (path === PLAN ? "body\n" : "## Goal\n"),
    summarize: (path, md) => (path === PLAN ? (md ?? "") : ""),
    sink: target.sink,
  })
  try {
    await settled(() => target.value().length > 0)
    assert.deepEqual(
      target.value().map((canvas) => canvas.path),
      [PLAN],
      "a canvas the summarizer renders empty must not earn a row",
    )
  } finally {
    summary.release()
  }
})

test("a malformed session id is never read", async () => {
  resetSummaries()
  const before = reads
  const summary = canvasSummary({
    plugin: "p",
    sessionID: "../escape",
    dir: undefined,
    list,
    read,
    summarize,
    sink: sink().sink,
  })
  try {
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(reads, before, "an unusable session id must not reach the reader")
  } finally {
    summary.release()
  }
})

test("two subscribers share one read and one poll, and both see a push", async () => {
  resetSummaries()
  const before = reads
  const sidebar = sink()
  const panel = sink()
  const first = canvasSummary({ plugin: "p", sessionID: "ses_c", dir: undefined, list, read, summarize, sink: sidebar.sink })
  try {
    await settled(() => sidebar.value().length > 0)
    const second = canvasSummary({
      plugin: "p",
      sessionID: "ses_c",
      dir: undefined,
      list,
      read,
      summarize,
      sink: panel.sink,
    })
    // Joining shows what is already known without a second read.
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(reads - before, 1, "the second subscriber must not read again")
    assert.deepEqual(panel.value(), sidebar.value())

    pushSummary("p", "ses_c", [{ path: PLAN, line: "changed" }])
    assert.equal(sidebar.value()[0]?.line, "changed")
    assert.equal(panel.value()[0]?.line, "changed")
    second.release()
  } finally {
    first.release()
  }
})

test("another plugin's canvas in the same session is a different entry", async () => {
  resetSummaries()
  const plan = sink()
  const analysis = sink()
  const a = canvasSummary({ plugin: "plan-canvas", sessionID: "ses_d", dir: undefined, list, read, summarize, sink: plan.sink })
  const b = canvasSummary({ plugin: "analysis", sessionID: "ses_d", dir: undefined, list, read, summarize, sink: analysis.sink })
  try {
    await settled(() => plan.value().length > 0 && analysis.value().length > 0)
    pushSummary("plan-canvas", "ses_d", [{ path: "plan.md", line: "plan" }])
    pushSummary("analysis", "ses_d", [{ path: "analysis.md", line: "analysis" }])
    assert.equal(plan.value()[0]?.path, "plan.md")
    assert.equal(analysis.value()[0]?.path, "analysis.md")
  } finally {
    a.release()
    b.release()
  }
})

test("the poll stops when the last subscriber leaves", async () => {
  resetSummaries()
  const dir = await mkdtemp(join(tmpdir(), "canvas-summary-"))
  let seen: readonly Summary[] = []
  const summary = canvasSummary({
    plugin: "p",
    sessionID: "ses_e",
    dir,
    list: () => listCanvases(dir),
    read: async (_sessionID, path) => `${path}\n`,
    summarize: (path) => path,
    sink: {
      setCanvases: (next) => {
        seen = next
      },
    },
    intervalMs: 20,
  })
  try {
    // Start with no canvas, then create one. The poll, not the first read, is
    // what must notice.
    await new Promise((resolve) => setTimeout(resolve, 60))
    await writeFile(join(dir, PLAN), "plan\n")
    await settled(() => seen.length === 1)
    // A nested canvas appearing is a change the walk must report.
    await mkdir(join(dir, "sub"), { recursive: true })
    await writeFile(join(dir, "sub", "notes.md"), "nested\n")
    await settled(() => seen.length === 2)
    summary.release()
    // After release the poll must not keep a timer alive: removing the nested
    // canvas and waiting well past the interval must not reach the old sink.
    seen = []
    await rm(join(dir, "sub"), { recursive: true, force: true })
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.deepEqual(seen, [], "a released store must not write to its sink")
  } finally {
    summary.release()
    await rm(dir, { recursive: true, force: true })
  }
})

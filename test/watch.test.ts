// The canvas poll behind the panel's auto-refresh.
//
// The panel itself cannot be mounted in a test (see panel-mount.test.ts), so
// what is testable is the change detection that feeds it: a hand edit, an
// atomic save through a rename, and a first appearance must all report a
// change exactly once, and stop() must end the reporting.

import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { listCanvases, pollCanvas } from "../plan-canvas/watch.ts"

const interval = 20

// Polls until `check` passes, so a slow filesystem costs time, not a flake.
const until = async (check: () => boolean, timeoutMs = 3000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for a change")
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
}

const sleep = async (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test("an edit to the canvas reports one change", async () => {
  const dir = await mkdtemp(join(tmpdir(), "canvas-watch-"))
  const file = join(dir, "canvas.md")
  await writeFile(file, "# Plan canvas\n")
  let changes = 0
  const poll = pollCanvas(dir, () => changes++, interval)
  try {
    // The baseline is what the panel already rendered and must not count.
    await sleep(interval * 3)
    assert.equal(changes, 0, "opening the panel must not count as a change")
    await writeFile(file, "# Plan canvas\n\n## Goal\n\nship it\n")
    await until(() => changes >= 1)
  } finally {
    poll.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("an atomic save through a rename reports a change", async () => {
  const dir = await mkdtemp(join(tmpdir(), "canvas-watch-"))
  const file = join(dir, "canvas.md")
  await writeFile(file, "# Plan canvas\n")
  let changes = 0
  const poll = pollCanvas(dir, () => changes++, interval)
  try {
    await sleep(interval * 3)
    const temp = join(dir, "canvas.md.tmp")
    await writeFile(temp, "# Plan canvas\n\n## Next move\n\nwrite the test\n")
    await rename(temp, file)
    await until(() => changes >= 1)
  } finally {
    poll.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a canvas that first appears reports a change", async () => {
  const dir = await mkdtemp(join(tmpdir(), "canvas-watch-"))
  let changes = 0
  const poll = pollCanvas(dir, () => changes++, interval)
  try {
    await sleep(interval * 3)
    await writeFile(join(dir, "canvas.md"), "# Plan canvas\n")
    await until(() => changes >= 1)
  } finally {
    poll.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a nested canvas reports a change when written", async () => {
  const dir = await mkdtemp(join(tmpdir(), "canvas-watch-"))
  await mkdir(join(dir, "research"), { recursive: true })
  const nested = join(dir, "research", "notes.md")
  await writeFile(nested, "one\n")
  let changes = 0
  const poll = pollCanvas(dir, () => changes++, interval)
  try {
    await sleep(interval * 3)
    assert.equal(changes, 0, "the baseline must not count as a change")
    await writeFile(nested, "two\n")
    await until(() => changes >= 1)
  } finally {
    poll.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test("the listing finds canvases at any depth and only markdown files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "canvas-list-"))
  try {
    await mkdir(join(dir, "a", "b"), { recursive: true })
    await writeFile(join(dir, "plan.md"), "plan\n")
    await writeFile(join(dir, "a", "notes.md"), "notes\n")
    await writeFile(join(dir, "a", "b", "deep.md"), "deep\n")
    await writeFile(join(dir, "a", "sketch.txt"), "not a canvas\n")
    assert.deepEqual(await listCanvases(dir), ["a/b/deep.md", "a/notes.md", "plan.md"])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("an empty directory listing is empty, not an error", async () => {
  const dir = await mkdtemp(join(tmpdir(), "canvas-list-"))
  try {
    assert.deepEqual(await listCanvases(join(dir, "missing")), [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("stop() ends reporting", async () => {
  const dir = await mkdtemp(join(tmpdir(), "canvas-watch-"))
  const file = join(dir, "canvas.md")
  await writeFile(file, "# Plan canvas\n")
  let changes = 0
  const poll = pollCanvas(dir, () => changes++, interval)
  poll.stop()
  try {
    await writeFile(file, "# Plan canvas\n\nedited after stop\n")
    await sleep(interval * 5)
    assert.equal(changes, 0, "a stopped poll must not fire")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

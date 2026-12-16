// The startup sweep for canvas directories whose session is gone.
//
// The sweep is pure enough to test without a plugin runtime: it lists a real
// temporary directory and asks a fake session lookup which ids still exist.
// What matters is that it removes only a directory it confirmed gone, leaves the
// tree alone when the lookup fails, and never touches a name it does not own.
//
// The sweep lives in its own module rather than index.ts: index.ts imports
// OpenCode's runtime packages without file extensions, which `node --test`
// cannot resolve, so a test that imported it could not load.

import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { sweepOrphans } from "../plan-canvas/sweep.ts"

const root = async (dirs: string[]): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "canvas-sweep-"))
  for (const dir of dirs) {
    await mkdir(join(root, dir), { recursive: true })
    await writeFile(join(root, dir, "plan.md"), "# Plan canvas\n")
  }
  return root
}

test("a canvas whose session is gone is removed, and a live one is kept", async () => {
  const dir = await root(["ses_alive", "ses_dead"])
  try {
    const result = await sweepOrphans(dir, async (sessionID) => sessionID === "ses_alive")
    assert.deepEqual(result.removed, ["ses_dead"])
    assert.deepEqual((await readdir(dir)).sort(), ["ses_alive"])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("a lookup that fails keeps the directory", async () => {
  const dir = await root(["ses_a", "ses_b"])
  try {
    await sweepOrphans(dir, async () => {
      throw new Error("server unreachable")
    })
    assert.deepEqual((await readdir(dir)).sort(), ["ses_a", "ses_b"], "an unconfirmed orphan must not be deleted")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("a name that is not a session id is never removed", async () => {
  const dir = await root(["ses_a"])
  try {
    await writeFile(join(dir, "notes.txt"), "not a canvas directory\n")
    const result = await sweepOrphans(dir, async () => false)
    assert.deepEqual(result.removed, ["ses_a"])
    assert.ok(result.kept.includes("notes.txt"), "a file the plugin did not write is left alone")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("a missing root is not an error", async () => {
  const result = await sweepOrphans(join(tmpdir(), "canvas-sweep-missing"), async () => false)
  assert.deepEqual(result, { removed: [], kept: [] })
})

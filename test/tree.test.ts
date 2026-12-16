// The sidebar's canvas tree: order and the collapsed start.
//
// Nothing here renders; these are the rules the sidebar relies on. The plan is
// pinned first, every other entry sorts lexicographically per level, and a
// folder hides its children until its path is expanded.

import { test } from "node:test"
import assert from "node:assert/strict"

import { canvasTree } from "../plan-canvas/tree.ts"

const plan = "plan.md"

test("the plan is pinned above everything else", () => {
  const rows = canvasTree(["research/notes.md", "ahead.md", plan], new Set(), plan)
  assert.deepEqual(
    rows.map((row) => [row.name, row.kind, row.depth]),
    [
      ["plan", "file", 0],
      ["ahead", "file", 0],
      ["research", "dir", 0],
    ],
  )
})

test("everything else sorts lexicographically, case-insensitively", () => {
  const rows = canvasTree(["zeta.md", "Beta.md", "alpha.md"], new Set())
  assert.deepEqual(
    rows.map((row) => row.name),
    ["alpha", "Beta", "zeta"],
  )
})

test("folders and files interleave by name, not folders first", () => {
  const rows = canvasTree(["research/notes.md", "alpha.md", "zeta.md"], new Set())
  assert.deepEqual(
    rows.map((row) => [row.name, row.kind]),
    [
      ["alpha", "file"],
      ["research", "dir"],
      ["zeta", "file"],
    ],
  )
})

test("a nested canvas starts hidden behind its folder", () => {
  const rows = canvasTree(["research/notes.md"], new Set())
  assert.deepEqual(
    rows.map((row) => row.name),
    ["research"],
    "a collapsed folder shows its own row but none of its contents",
  )
})

test("expanding a folder reveals its canvases one level deeper", () => {
  const rows = canvasTree(["research/notes.md", "research/more.md"], new Set(["research"]))
  assert.deepEqual(
    rows.map((row) => [row.name, row.kind, row.depth]),
    [
      ["research", "dir", 0],
      ["more", "file", 1],
      ["notes", "file", 1],
    ],
  )
})

test("only the expanded chain is walked", () => {
  const paths = ["a/b/c.md", "a/d.md"]
  assert.deepEqual(
    canvasTree(paths, new Set(["a"])).map((row) => [row.name, row.depth]),
    [
      ["a", 0],
      ["b", 1],
      ["d", 1],
    ],
  )
  assert.deepEqual(
    canvasTree(paths, new Set(["a", "a/b"])).map((row) => [row.name, row.depth]),
    [
      ["a", 0],
      ["b", 1],
      ["c", 2],
      ["d", 1],
    ],
  )
})

test("a nested plan.md is not pinned", () => {
  const rows = canvasTree(["sub/aaa.md", "sub/plan.md"], new Set(["sub"]))
  assert.deepEqual(
    rows.map((row) => row.path),
    ["sub", "sub/aaa.md", "sub/plan.md"],
    "pinning is for the root plan only",
  )
})

test("a canvas path appears once even if listed twice", () => {
  const rows = canvasTree([plan, plan], new Set(), plan)
  assert.deepEqual(
    rows.map((row) => row.path),
    [plan],
  )
})

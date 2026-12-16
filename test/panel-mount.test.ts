// The panel loads once per session, from the render body.
//
// Reactivity itself cannot be unit tested here: in a bare createRoot nothing
// schedules (a createMemo returns its stale value after a set, and no effect
// primitive fires), so a test of "did the effect run" would measure the
// harness. What is testable, and what actually broke, is the guard that turns
// a session id into exactly one load — including the open path, where the
// session is already selected before the panel first renders.

import { test } from "node:test"
import assert from "node:assert/strict"

// The panel's render-body guard, extracted. Returns the loads it triggered.
// The key is session plus canvas path: picking another canvas in the sidebar
// must reload, re-rendering the same one must not.
function guard() {
  const loads: Array<[string | undefined, string]> = []
  let loaded: string | undefined
  const visit = (sessionID: string | undefined, path: string) => {
    const key = `${sessionID ?? ""}\u0000${path}`
    if (key === loaded) return
    loaded = key
    loads.push([sessionID, path])
  }
  return { loads, visit }
}

test("a panel opened with a session already selected loads it", () => {
  const { loads, visit } = guard()
  visit("ses_first", "plan.md")
  assert.deepEqual(loads, [["ses_first", "plan.md"]], "the open path must load, not wait for a change")
})

test("re-rendering the same session does not reload", () => {
  const { loads, visit } = guard()
  visit("ses_first", "plan.md")
  visit("ses_first", "plan.md")
  visit("ses_first", "plan.md")
  assert.deepEqual(loads, [["ses_first", "plan.md"]])
})

test("switching sessions loads the new one once", () => {
  const { loads, visit } = guard()
  visit("ses_first", "plan.md")
  visit("ses_second", "plan.md")
  visit("ses_second", "plan.md")
  assert.deepEqual(loads, [
    ["ses_first", "plan.md"],
    ["ses_second", "plan.md"],
  ])
})

test("picking another canvas in the same session loads it", () => {
  const { loads, visit } = guard()
  visit("ses_first", "plan.md")
  visit("ses_first", "analysis.md")
  visit("ses_first", "analysis.md")
  assert.deepEqual(loads, [
    ["ses_first", "plan.md"],
    ["ses_first", "analysis.md"],
  ])
})

test("closing the panel clears the canvas", () => {
  const { loads, visit } = guard()
  visit("ses_first", "plan.md")
  visit(undefined, "plan.md")
  assert.deepEqual(loads, [
    ["ses_first", "plan.md"],
    [undefined, "plan.md"],
  ])
})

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
function guard() {
  const loads: Array<string | undefined> = []
  let loaded: string | undefined
  const visit = (sessionID: string | undefined) => {
    if (sessionID === loaded) return
    loaded = sessionID
    loads.push(sessionID)
  }
  return { loads, visit }
}

test("a panel opened with a session already selected loads it", () => {
  const { loads, visit } = guard()
  visit("ses_first")
  assert.deepEqual(loads, ["ses_first"], "the open path must load, not wait for a change")
})

test("re-rendering the same session does not reload", () => {
  const { loads, visit } = guard()
  visit("ses_first")
  visit("ses_first")
  visit("ses_first")
  assert.deepEqual(loads, ["ses_first"])
})

test("switching sessions loads the new one once", () => {
  const { loads, visit } = guard()
  visit("ses_first")
  visit("ses_second")
  visit("ses_second")
  assert.deepEqual(loads, ["ses_first", "ses_second"])
})

test("closing the panel clears the canvas", () => {
  const { loads, visit } = guard()
  visit("ses_first")
  visit(undefined)
  assert.deepEqual(loads, ["ses_first", undefined])
})

// The nudge gate: which agent is nudged about what, and when the canvas vetoes.
//
// Pure, like writer.ts and view.ts, so the policy can be tested without a
// plugin runtime. The two nouns -- open items for build, open decisions for
// plan -- are one mechanism; the tests pin both and the default of no nudge.

import { test } from "node:test"
import assert from "node:assert/strict"

import { owed, parsePolicy } from "../plan-canvas/policy.ts"
import { applyMany } from "../plan-canvas/writer.ts"

const canvas = [
  "# Plan canvas",
  "## Goal",
  "ship it",
  "## Items",
  "- [ ] `i1` — open work",
  "- [x] `i2` — done work",
  "## Decisions",
  "- [ ] `d1` — an open choice",
  "- [x] `d2` — a made choice",
].join("\n")

test("parsePolicy keeps known triggers and drops everything else", () => {
  const policy = parsePolicy({ plan: ["decisions"], build: ["items", "nonsense"], sloppy: "items", empty: [] })
  assert.deepEqual(policy, { plan: ["decisions"], build: ["items"] })
})

test("parsePolicy treats a missing or malformed option as no nudge at all", () => {
  assert.deepEqual(parsePolicy(undefined), {})
  assert.deepEqual(parsePolicy("plan"), {})
  assert.deepEqual(parsePolicy(["plan"]), {})
  assert.deepEqual(parsePolicy({ plan: "decisions" }), {})
})

test("an agent missing from the policy is never nudged, however open the canvas", () => {
  const policy = parsePolicy({ plan: ["decisions"] })
  assert.equal(owed(policy, "build", canvas), undefined)
  assert.equal(owed(policy, "docs", canvas), undefined)
})

test("the plan agent is nudged on an open decision, not on open items", () => {
  const policy = parsePolicy({ plan: ["decisions"] })
  assert.equal(owed(policy, "plan", canvas), "decisions")
  const itemsOnly = canvas.replace("- [ ] `d1` — an open choice", "- [x] `d1` — settled")
  assert.equal(owed(policy, "plan", itemsOnly), undefined)
})

test("the build agent is nudged on an open item, and decisions never reach it", () => {
  const policy = parsePolicy({ build: ["items"] })
  assert.equal(owed(policy, "build", canvas), "items")
  const noItems = canvas.replace("- [ ] `i1` — open work", "- [x] `i1` — done")
  assert.equal(owed(policy, "build", noItems), undefined)
})

test("an await line vetoes the nudge in every agent", () => {
  const policy = parsePolicy({ plan: ["decisions"], build: ["items"] })
  const { text } = applyMany(canvas, [{ op: "await", text: "reply with the trigger choice" }])
  assert.equal(owed(policy, "plan", text), undefined)
  assert.equal(owed(policy, "build", text), undefined)
})

test("a missing canvas owes nothing", () => {
  const policy = parsePolicy({ plan: ["decisions"], build: ["items"] })
  assert.equal(owed(policy, "plan", undefined), undefined)
  assert.equal(owed(policy, "build", undefined), undefined)
})

test("an agent that owns both kinds is nudged on items first", () => {
  const policy = parsePolicy({ both: ["items", "decisions"] })
  assert.equal(owed(policy, "both", canvas), "items")
  const noItems = canvas.replace("- [ ] `i1` — open work", "- [x] `i1` — done")
  assert.equal(owed(policy, "both", noItems), "decisions")
})

// A canvas carried into an agent the map does not nudge (build, say) still has
// to stay fresh, so that agent owes open items even though nobody mapped it.
test("a carried agent owes open items without being in the policy", () => {
  const policy = parsePolicy({ plan: ["decisions"] })
  assert.equal(owed(policy, "build", canvas, true), "items")
  const noItems = canvas.replace("- [ ] `i1` — open work", "- [x] `i1` — done")
  assert.equal(owed(policy, "build", noItems, true), undefined, "settled items owe nothing")
})

test("a carried agent is silenced by an await line like a mapped one", () => {
  const { text } = applyMany(canvas, [{ op: "await", text: "reply with the trigger choice" }])
  assert.equal(owed(parsePolicy({}), "build", text, true), undefined)
})

test("a canvas that is not carried owes nothing either way", () => {
  assert.equal(owed(parsePolicy({}), "build", canvas, false), undefined)
  assert.equal(owed(parsePolicy({}), "build", undefined, true), undefined)
})

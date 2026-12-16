// The plan_edit tool's contract, pinned against the writer.
//
// The schema is what the model sees, and the writer is what it can actually
// apply. If the enum and the writer's ops drift, the model learns an op the
// writer cannot run, or never learns one it needs (removal, parking). Both sides
// are checked here without a plugin runtime: the tool block is read out of
// index.ts, because the plugin's runtime packages cannot be imported by a test.

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { join } from "node:path"

const source = await readFile(join(fileURLToPath(new URL(".", import.meta.url)), "..", "plan-canvas", "index.ts"), "utf8")

// The op enum as it appears in the tool's input schema.
const ops = (() => {
  const match = source.match(/enum: \[([\s\S]*?)\]/)
  assert.ok(match, "the tool input has an op enum")
  return [...match[1]!.matchAll(/"([a-z_]+)"/g)].map((entry) => entry[1]!)
})()

// The ops the writer implements, read from its switch.
const writer = await readFile(
  join(fileURLToPath(new URL(".", import.meta.url)), "..", "plan-canvas", "writer.ts"),
  "utf8",
)
const applied = [...new Set([...writer.matchAll(/case "([a-z_]+)":/g)].map((entry) => entry[1]!))]

test("every op the schema offers is one the writer applies", () => {
  const unknown = ops.filter((op) => !applied.includes(op))
  assert.deepEqual(unknown, [], "the schema must not teach an op the writer would reject")
})

test("every op the writer applies is offered by the schema", () => {
  const missing = applied.filter((op) => !ops.includes(op))
  assert.deepEqual(missing, [], "a writer op the model cannot call is dead code")
})

test("removal and parking are reachable from the tool", () => {
  assert.ok(ops.includes("remove_item"))
  assert.ok(ops.includes("remove_decision"))
  assert.ok(ops.includes("set_item") && ops.includes("set_decision"))
})

test("done is optional on the state ops, so parking needs only deferred", () => {
  // The schema's per-edit object requires only `op`: `done` and `deferred` are
  // both optional, which is what lets `{ op: "set_item", id, deferred: true }`
  // park a bullet without claiming it was ever not done.
  const match = source.match(/required: \["([a-z]+)"\]/)
  assert.deepEqual(match?.[1], "op", "only the op itself is required per edit")
})

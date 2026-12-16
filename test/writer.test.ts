import { test } from "node:test"
import assert from "node:assert/strict"

import { TEMPLATE, apply, applyMany } from "../plan-canvas/writer.ts"
import { canvasBlock, missingBlock } from "../plan-canvas/view.ts"

const canvas = [
  "# Plan canvas",
  "## Goal",
  "ship it",
  "## Next move",
  "start",
  "## Items",
  "- [ ] `i1` — one",
  "- [x] `i2` — two",
  "## Decisions",
  "- `d1` — first",
].join("\n")

// The writer and the view share one invariant: what the writer emits, the view
// must count the same way. Every round-trip test goes through both.
const openCount = (md: string) => {
  const block = canvasBlock("/x/canvas.md", md, 8000)
  const match = block.match(/## Open items \((\d+) open/)
  return match ? Number(match[1]) : 0
}

test("an empty canvas starts from the template", () => {
  const { text } = applyMany(undefined, [])
  assert.equal(text, TEMPLATE)
})

test("add_item assigns the next free id and the view counts it", () => {
  const { text, ids } = applyMany(canvas, [{ op: "add_item", text: "three" }])
  assert.deepEqual(ids, ["i3"])
  assert.match(text, /- \[ \] `i3` — three/)
  assert.equal(openCount(text), 2)
})

test("an explicit add_item id is honoured", () => {
  const { text } = applyMany(canvas, [{ op: "add_item", text: "seven", id: "i7" }])
  assert.match(text, /- \[ \] `i7` — seven/)
})

test("set_item flips a box and the view stops counting it", () => {
  const before = openCount(canvas)
  const { text } = applyMany(canvas, [{ op: "set_item", id: "i1", done: true }])
  assert.match(text, /- \[x\] `i1` — one/)
  assert.equal(openCount(text), before - 1)
})

test("set_item reopens a finished item", () => {
  const { text } = applyMany(canvas, [{ op: "set_item", id: "i2", done: false }])
  assert.match(text, /- \[ \] `i2` — two/)
})

test("set_item does not match a longer id by prefix", () => {
  const withTen = canvas.replace("- [ ] `i1` — one", "- [ ] `i1` — one\n- [ ] `i10` — ten")
  const { text } = applyMany(withTen, [{ op: "set_item", id: "i1", done: true }])
  assert.match(text, /- \[x\] `i1` — one/)
  assert.match(text, /- \[ \] `i10` — ten/)
})

test("set_item on an unknown id fails loudly", () => {
  assert.throws(() => applyMany(canvas, [{ op: "set_item", id: "i99", done: true }]), /no item with id i99/)
})

test("decide assigns the next id and shows up in the view", () => {
  const { text, ids } = applyMany(canvas, [{ op: "decide", text: "use the tool" }])
  assert.deepEqual(ids, ["d2"])
  assert.match(canvasBlock("/x/canvas.md", text, 8000), /`d2` — use the tool/)
})

test("set_goal and set_next replace their section wholesale", () => {
  const { text } = applyMany(canvas, [
    { op: "set_goal", text: "new goal" },
    { op: "set_next", text: "new step" },
  ])
  assert.match(text, /## Goal\n\nnew goal/)
  assert.match(text, /## Next move\n\nnew step/)
  assert.doesNotMatch(text, /ship it|^start$/m)
})

test("multi-line item text is collapsed so the bullet shape survives", () => {
  const { text } = applyMany(canvas, [{ op: "add_item", text: "line one\nline two" }])
  assert.match(text, /- \[ \] `i3` — line one line two/)
  assert.equal(openCount(text), 2)
})

test("a canvas without headings gains them on first write", () => {
  const { text } = applyMany("just prose\n", [{ op: "add_item", text: "task" }])
  assert.match(text, /## Items/)
  assert.match(text, /- \[ \] `i1` — task/)
})

test("edits apply in order", () => {
  const { text, ids } = applyMany(canvas, [
    { op: "add_item", text: "a" },
    { op: "set_item", id: "i3", done: true },
    { op: "add_item", text: "b" },
  ])
  assert.deepEqual(ids, ["i3", "i4"])
  assert.match(text, /- \[x\] `i3` — a/)
})

test("written text keeps its section order and stays view-parseable", () => {
  const { text } = applyMany(undefined, [
    { op: "set_goal", text: "g" },
    { op: "set_next", text: "n" },
    { op: "add_item", text: "an item" },
    { op: "decide", text: "a decision" },
  ])
  const order = ["## Goal", "## Next move", "## Items", "## Decisions"].map((h) => text.indexOf(h))
  assert.deepEqual([...order].sort((a, b) => a - b), order)
  const block = canvasBlock("/x/canvas.md", text, 8000)
  assert.match(block, /## Goal\ng/)
  assert.match(block, /1 open/)
  assert.match(block, /`d1` — a decision/)
})

test("the missing-canvas prompt still matches what the writer produces", () => {
  // missingBlock teaches ids the writer must be able to reuse.
  assert.match(missingBlock("/x/canvas.md", 8000), /`i1`/)
  const { text } = applyMany(undefined, [{ op: "add_item", text: "t" }])
  assert.match(text, /`i1`/)
})

test("apply on one op is the building block applyMany uses", () => {
  const { text, id } = apply(canvas, { op: "add_item", text: "x" })
  assert.equal(id, "i3")
  assert.equal(text, applyMany(canvas, [{ op: "add_item", text: "x" }]).text)
})

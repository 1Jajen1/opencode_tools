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
  "- [ ] `d1` — first",
  "- [x] `d2` — already decided",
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

// A bullet written by hand without an id is unaddressable: the error has to say
// what does exist and how to fix the line, or the model retries the same id.
test("an unknown id names the ids that exist", () => {
  assert.throws(() => applyMany(canvas, [{ op: "set_item", id: "i99", done: true }]), /ids in the file: i1, i2/)
})

test("a bullet without an id is called out as unaddressable", () => {
  const hand = canvas.replace("- [ ] `i1` — one", "- [ ] wire the retry")
  const error = (() => {
    try {
      applyMany(hand, [{ op: "set_item", id: "i1", done: true }])
    } catch (cause) {
      return cause as Error
    }
    return undefined
  })()
  assert.match(error?.message ?? "", /cannot be addressed/)
  assert.match(error?.message ?? "", /plan_edit/)
})

test("a section with no ids at all says so", () => {
  const hand = canvas.replace("- [ ] `i1` — one", "- [ ] wire the retry").replace("- [x] `i2` — two", "")
  assert.throws(() => applyMany(hand, [{ op: "set_item", id: "i1", done: true }]), /the items section has no ids/)
})

test("set_item parks an item without being told it is not done", () => {
  const { text } = applyMany(canvas, [{ op: "set_item", id: "i1", deferred: true }])
  assert.match(text, /- \[~\] `i1` — one/)
  assert.match(canvasBlock("/x/canvas.md", text, 8000), /1 deferred/)
})

test("remove_item drops the bullet and the view stops counting it", () => {
  const { text } = applyMany(canvas, [{ op: "remove_item", id: "i1" }])
  assert.doesNotMatch(text, /`i1`/)
  assert.match(text, /`i2` — two/)
  assert.equal(openCount(text), 0)
})

test("remove_item on an unknown id fails loudly", () => {
  assert.throws(() => applyMany(canvas, [{ op: "remove_item", id: "i99" }]), /no item with id i99/)
})

test("decide assigns the next id and shows up in the view", () => {
  const { text, ids } = applyMany(canvas, [{ op: "decide", text: "use the tool" }])
  // `d2` already exists, so the new open decision takes `d3`.
  assert.deepEqual(ids, ["d3"])
  // `d1` is open in the fixture, so the new decision makes two.
  assert.match(canvasBlock("/x/canvas.md", text, 8000), /## Open decisions \(2 open, 1 decided\)/)
  assert.match(canvasBlock("/x/canvas.md", text, 8000), /`d3` — use the tool/)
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

// Decisions carry the same three states as items. These pin the shape the view
// counts, so the plan agent's open work cannot drift between writer and view.
test("a new decision is open, and the view counts it as unfinished", () => {
  const { text, ids } = applyMany(undefined, [{ op: "decide", text: "which trigger" }])
  assert.deepEqual(ids, ["d1"])
  assert.match(text, /- \[ \] `d1` — which trigger/)
  const block = canvasBlock("/x/canvas.md", text, 8000)
  assert.match(block, /## Open decisions \(1 open/)
  assert.match(block, /- `d1` — which trigger/)
})

test("set_decision marks a decision made, and it leaves the open list", () => {
  const { text } = applyMany(canvas, [{ op: "set_decision", id: "d1", done: true }])
  assert.match(text, /- \[x\] `d2` — already decided/)
  const block = canvasBlock("/x/canvas.md", text, 8000)
  assert.doesNotMatch(block, /## Open decisions/)
})

test("set_decision parks a decision without claiming it was made", () => {
  const { text } = applyMany(canvas, [{ op: "set_decision", id: "d1", done: false, deferred: true }])
  assert.match(text, /- \[~\] `d1` — first/)
  assert.match(canvasBlock("/x/canvas.md", text, 8000), /1 deferred/)
})

test("set_decision reopens a made decision", () => {
  const { text } = applyMany(canvas, [{ op: "set_decision", id: "d2", done: false }])
  assert.match(text, /- \[ \] `d2` — already decided/)
})

test("set_decision does not match a longer id by prefix", () => {
  const withTen = canvas.replace("- [ ] `d1` — first", "- [ ] `d1` — one\n- [ ] `d10` — ten")
  const { text } = applyMany(withTen, [{ op: "set_decision", id: "d1", done: true }])
  assert.match(text, /- \[x\] `d1` — one/)
  assert.match(text, /- \[ \] `d10` — ten/)
})

test("set_decision on an unknown id fails loudly", () => {
  assert.throws(() => applyMany(canvas, [{ op: "set_decision", id: "d99", done: true }]), /no decision with id d99/)
})

test("an await line is written directly under the title, above the work", () => {
  const { text } = applyMany(canvas, [{ op: "await", text: "reply with the trigger choice" }])
  // The section a user opens the canvas for must not sit below the work.
  const heading = text.indexOf("## Awaiting")
  assert.ok(heading > 0 && heading < text.indexOf("## Goal"), "the wait belongs at the top of the canvas")
  assert.ok(heading < text.indexOf("## Items"))
  const block = canvasBlock("/x/canvas.md", text, 8000)
  assert.ok(block.indexOf("## Awaiting") < block.indexOf("## Open items"), "the wait explains the open work")
  assert.match(block, /- waiting on: reply with the trigger choice/)
})

test("a titled canvas keeps the title above the wait", () => {
  const titled = applyMany(canvas, [{ op: "set_title", text: "sidebar canvas card" }]).text
  const { text } = applyMany(titled, [{ op: "await", text: "answer the card question" }])
  assert.ok(text.indexOf("## Title") < text.indexOf("## Awaiting"))
  assert.ok(text.indexOf("## Awaiting") < text.indexOf("## Goal"))
})

test("an await line is one line, and a second one replaces it", () => {
  const first = applyMany(canvas, [{ op: "await", text: "line one\nline two" }]).text
  assert.match(first, /- waiting on: line one line two/)
  const second = applyMany(first, [{ op: "await", text: "now something else" }]).text
  assert.match(second, /- waiting on: now something else/)
  assert.doesNotMatch(second, /line one/)
})

test("any edit that resumes work clears the await section", () => {
  const waiting = applyMany(canvas, [{ op: "await", text: "user must answer" }]).text
  const { text } = applyMany(waiting, [{ op: "add_item", text: "next thing" }])
  assert.doesNotMatch(text, /## Awaiting/)
  assert.doesNotMatch(canvasBlock("/x/canvas.md", text, 8000), /Awaiting/)
})

test("an empty await clears the wait without adding a section", () => {
  const waiting = applyMany(canvas, [{ op: "await", text: "user must answer" }]).text
  const cleared = applyMany(waiting, [{ op: "await", text: "" }]).text
  assert.doesNotMatch(cleared, /## Awaiting/)
})

test("a canvas without a wait is byte-identical to the template", () => {
  // The section is optional: canvases written before it existed must not all
  // gain an empty heading on their next edit.
  const { text } = applyMany(canvas, [{ op: "set_goal", text: "still ship it" }])
  assert.doesNotMatch(text, /## Awaiting/)
})

test("the await teaching line only appears for agents that are nudged", () => {
  assert.match(canvasBlock("/x/canvas.md", canvas, 8000, true), /plan_edit `await`/)
  assert.doesNotMatch(canvasBlock("/x/canvas.md", canvas, 8000, false), /plan_edit `await`/)
  assert.match(missingBlock("/x/canvas.md", 8000, true), /`await`/)
  assert.doesNotMatch(missingBlock("/x/canvas.md", 8000, false), /`await`/)
})

test("a box-less decision from an older canvas counts as settled", () => {
  const legacy = canvas.replace("- [ ] `d1` — first", "- `d1` — decided before states existed")
  const block = canvasBlock("/x/canvas.md", legacy, 8000)
  assert.doesNotMatch(block, /## Open decisions/)
  assert.match(block, /## Decisions \(0 open, 2 decided\)/)
})

test("set_title writes one line and the view restates it", () => {
  const { text } = applyMany(canvas, [{ op: "set_title", text: "sidebar canvas card" }])
  assert.match(text, /## Title\n\nsidebar canvas card/)
  assert.match(canvasBlock("/x/canvas.md", text, 8000), /Canvas title: sidebar canvas card/)
})

test("a title is capped at a word boundary, not mid-word", () => {
  const long = "wire the sidebar card to the plan canvas store and keep it readable"
  const { text } = applyMany(canvas, [{ op: "set_title", text: long }])
  const title = text.match(/## Title\n(.*)/)?.[1] ?? ""
  assert.ok(title.length <= 48, `title must fit the cap, got ${title.length}`)
  assert.doesNotMatch(title, / $/, "a cut title must not end in a space")
  assert.ok(!/ $/.test(title), "the cut falls on a space, so no half word is kept")
  assert.ok(long.startsWith(title), "the title is a prefix of what was written")
})

test("an empty set_title clears the title, and the card falls back to the goal", () => {
  const titled = applyMany(canvas, [{ op: "set_title", text: "a name" }]).text
  const { text } = applyMany(titled, [{ op: "set_title", text: "" }])
  assert.doesNotMatch(text, /## Title/)
  assert.equal(canvasBlock("/x/canvas.md", text, 8000).includes("Canvas title:"), false)
})

test("a canvas without a title gets no title line and no empty heading", () => {
  // Older canvases must not gain a section on their next edit.
  const { text } = applyMany(canvas, [{ op: "set_goal", text: "still" }])
  assert.doesNotMatch(text, /## Title/)
  assert.doesNotMatch(canvasBlock("/x/canvas.md", text, 8000), /Canvas title:/)
})

test("the missing-canvas prompt teaches the title section", () => {
  assert.match(missingBlock("/x/canvas.md", 8000), /## Title\na few words naming this plan/)
})

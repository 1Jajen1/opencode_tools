import { test } from "node:test"
import assert from "node:assert/strict"

import {
  MAX_OPEN_ITEMS,
  MAX_SETTLED_RECAP,
  canvasBlock,
  clamp,
  missingBlock,
} from "../plan-canvas/view.ts"

const item = (n: number) => `- [ ] task ${n}`
const decision = (n: number) => `- d${n} decision ${n}`

// A canvas with every section, sized by how many items and decisions it holds.
function canvas(items = 2, decisions = 1, goal = "do the thing") {
  return [
    "# Plan canvas",
    "## Goal",
    goal,
    "## Next move",
    "start",
    "## Items",
    ...Array.from({ length: items }, (_, i) => item(i + 1)),
    "## Decisions",
    ...Array.from({ length: decisions }, (_, i) => decision(i + 1)),
  ].join("\n")
}

const partial = (block: string) => block.split("\n").find((line) => line.startsWith("Partial view"))

test("a deferred item is neither open nor done, and is shown apart", () => {
  const md = canvas().replace("- [ ] task 1", "- [~] task 1")
  const block = canvasBlock("/x/canvas.md", md, 8000)
  assert.match(block, /## Open items \(1 open, 1 deferred\)/)
  assert.match(block, /Deferred — not open, not done/)
  assert.match(block, /- task 1/)
})

test("an all-deferred canvas reads as zero open", () => {
  const md = canvas(1).replace("- [ ] task 1", "- [~] task 1")
  const block = canvasBlock("/x/canvas.md", md, 8000)
  assert.match(block, /## Open items \(0 open, 1 deferred\)/)
})

test("a canvas with no deferred items gets no deferred section", () => {
  assert.doesNotMatch(canvasBlock("/x/canvas.md", canvas(), 8000), /Deferred —/)
})

test("the block tells the model not to talk in ids", () => {
  const block = canvasBlock("/x/canvas.md", canvas(), 8000)
  assert.match(block, /Never use the ids in a reply to the user/)
})

test("the block states the id format as a requirement", () => {
  const block = canvasBlock("/x/canvas.md", canvas(), 8000)
  assert.match(block, /Every bullet starts with its `iN` \/ `dN` id/)
  assert.match(block, /only addresses plan_edit accepts/)
})

test("a canvas that fits gets no partial-view line", () => {
  const block = canvasBlock("/x/canvas.md", canvas(), 8000)
  assert.equal(partial(block), undefined)
  assert.match(block, /^<system-reminder>/)
  assert.match(block, /<\/system-reminder>$/)
  assert.match(block, /## Goal\ndo the thing/)
})

test("open items past the cap are counted, not silently dropped", () => {
  const block = canvasBlock("/x/canvas.md", canvas(MAX_OPEN_ITEMS + 5), 8000)
  assert.equal(block.split("\n").filter((line) => line.startsWith("- task")).length, MAX_OPEN_ITEMS)
  assert.match(partial(block) ?? "", /5 of 25 open items not shown/)
})

test("decisions past the cap are counted, and the newest are kept", () => {
  // Only settled decisions are listed in the recap, so the fixture needs more
  // than the recap cap of settled ones.
  const settled = canvas(1, MAX_SETTLED_RECAP + 2).replace(/- d(\d+) decision/g, "- [x] d$1 decision")
  const block = canvasBlock("/x/canvas.md", settled, 8000)
  const total = MAX_SETTLED_RECAP + 2
  assert.match(block, new RegExp(`- d${total} decision ${total}`))
  assert.match(partial(block) ?? "", new RegExp(`2 of ${total} decided decisions not shown`))
})

test("a deferred decision still counts toward the decided total", () => {
  // Deferred is not open and not done, so it must not be counted as decided; the
  // recap only reports what the view actually shows.
  const settled = canvas(1, MAX_SETTLED_RECAP).replace(/- d(\d+) decision/g, "- [x] d$1 decision")
  const parked = settled.replace(/## Decisions[\s\S]*$/, "## Decisions\n- [x] `d1` — made\n- [~] `d2` — parked\n")
  assert.doesNotMatch(partial(canvasBlock("/x/canvas.md", parked, 8000)) ?? "", /decided decisions not shown/)
  assert.match(canvasBlock("/x/canvas.md", parked, 8000), /1 decided, 1 deferred/)
})

test("an open decision is listed in its own section, not in the recap", () => {
  const md = canvas(1, 1).replace("- d1 decision 1", "- [ ] d1 decision 1")
  const block = canvasBlock("/x/canvas.md", md, 8000)
  assert.match(block, /## Open decisions/)
  assert.doesNotMatch(block, /## Recent decisions/)
  // Exactly one occurrence of the open decision, so it is never injected twice.
  assert.equal(block.split("\n").filter((line) => line.includes("decision 1")).length, 1)
})

test("the recap holds every settled decision, not just the newest", () => {
  // The recap cap is high on purpose: a realistic canvas injects all of its
  // rationale. With the cap raised, a history larger than the old limit (10)
  // must come through whole.
  const total = MAX_SETTLED_RECAP - 1
  assert.ok(total > 10, "the fixture must exceed the old one-line trigger to prove the cap moved")
  const settled = canvas(1, total).replace(/- d(\d+) decision/g, "- [x] d$1 decision")
  const block = canvasBlock("/x/canvas.md", settled, 8000)
  assert.match(block, new RegExp(`- d${total} decision ${total}`))
  assert.match(block, new RegExp(`- d1 decision 1`), "the oldest decision is injected too")
  assert.equal(partial(block), undefined, "nothing was cut, so no partial-view line")
})

test("a shortened goal says so", () => {
  const block = canvasBlock("/x/canvas.md", canvas(1, 1, "g".repeat(900)), 8000)
  assert.match(partial(block) ?? "", /goal shortened/)
})

test("the partial-view line sits above the sections", () => {
  const block = canvasBlock("/x/canvas.md", canvas(MAX_OPEN_ITEMS + 1), 8000)
  const lines = block.split("\n")
  const coverageAt = lines.findIndex((line) => line.startsWith("Partial view"))
  const goalAt = lines.indexOf("## Goal")
  assert.ok(coverageAt > 0 && coverageAt < goalAt, "coverage must precede the first section")
})

test("a block over maxBytes still explains itself and keeps its wrapper", () => {
  const block = canvasBlock("/x/canvas.md", canvas(1, 1, "g".repeat(20000)), 8000)
  assert.ok(Buffer.byteLength(block, "utf8") <= 8000, "must respect the byte cap")
  assert.match(block, /read the file for the rest/)
  assert.match(block, /<\/system-reminder>$/)
})

test("a free-form canvas without the known headings is shown whole", () => {
  const block = canvasBlock("/x/canvas.md", "# Plan canvas\njust some prose\n", 8000)
  assert.match(block, /just some prose/)
  assert.equal(partial(block), undefined)
})

test("a tiny maxBytes still leaves a valid wrapped block", () => {
  const block = canvasBlock("/x/canvas.md", canvas(), 300)
  assert.ok(Buffer.byteLength(block, "utf8") <= 300)
  assert.match(block, /^<system-reminder>/)
  assert.match(block, /<\/system-reminder>$/)
})

test("clamp returns undefined when the text fits", () => {
  assert.equal(clamp("short", 100), undefined)
  assert.match(clamp("x".repeat(200), 100) ?? "", /view cut at 100 bytes/)
})

test("missingBlock's template uses code-span IDs and an em dash", () => {
  const block = missingBlock("/x/canvas.md", 8000)
  assert.match(block, /- \[ \] `i1` — concrete task/)
  // Decisions carry boxes too, so a canvas created from the template has the
  // same shape as one the writer maintains.
  assert.match(block, /- \[x\] `d1` — /)
  assert.match(block, /- \[ \] `d2` — /)
  // The old middle-dot form read as prose and must not come back.
  assert.doesNotMatch(block, /i1 · |d1 · /)
})

test("missingBlock names the file and stays wrapped", () => {
  const block = missingBlock("/x/canvas.md", 8000)
  assert.match(block, /File: \/x\/canvas\.md/)
  assert.match(block, /^<system-reminder>/)
  assert.match(block, /<\/system-reminder>$/)
})

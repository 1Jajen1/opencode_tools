import { test } from "node:test"
import assert from "node:assert/strict"

import { MAX_DECISIONS, MAX_OPEN_ITEMS, canvasBlock, clamp, missingBlock } from "../plan-canvas/view.ts"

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
  assert.match(block, /Never use them in a reply to the user/)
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
  const total = MAX_DECISIONS + 6
  const block = canvasBlock("/x/canvas.md", canvas(1, total), 8000)
  assert.match(block, new RegExp(`- d${total} decision ${total}`))
  assert.match(partial(block) ?? "", new RegExp(`6 of ${total} decisions not shown`))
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
  assert.match(block, /- `d1` — decision/)
  // The old middle-dot form read as prose and must not come back.
  assert.doesNotMatch(block, /i1 · |d1 · /)
})

test("missingBlock names the file and stays wrapped", () => {
  const block = missingBlock("/x/canvas.md", 8000)
  assert.match(block, /File: \/x\/canvas\.md/)
  assert.match(block, /^<system-reminder>/)
  assert.match(block, /<\/system-reminder>$/)
})

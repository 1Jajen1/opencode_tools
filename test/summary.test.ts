// Whether a canvas is worth showing, and what one line of it says.
//
// `hasContent` is the sidebar card's visibility rule. The writer seeds a new
// canvas from TEMPLATE and applies at least one edit, so an agent-created canvas
// always has content; this only filters a hand-written file that holds headings
// and nothing else, and a canvas whose remaining sections were emptied by hand.

import { test } from "node:test"
import assert from "node:assert/strict"

import { awaitingLine, hasContent, statusLine, statusLines, summaryLine } from "../plan-canvas/view.ts"

test("a written canvas has content", () => {
  assert.equal(hasContent("# Plan canvas\n\n## Goal\n\nship the retry\n"), true)
})

test("a canvas of headings and blank lines has no content", () => {
  assert.equal(hasContent("# Plan canvas\n\n## Goal\n\n## Items\n"), false)
})

test("a missing canvas has no content", () => {
  assert.equal(hasContent(undefined), false)
  assert.equal(hasContent(null), false)
  assert.equal(hasContent(""), false)
})

test("a body line outside the known headings still counts", () => {
  assert.equal(hasContent("# Plan canvas\n\njust prose\n"), true)
})

test("the card line is the goal, collapsed to one line", () => {
  const md = "# Plan canvas\n\n## Goal\n\nWalk the\nretry path.\n\n## Items\n- [ ] task\n"
  assert.equal(summaryLine(md), "Walk the retry path.")
})

test("without a goal the card line is the first body line", () => {
  assert.equal(summaryLine("# Plan canvas\n\njust prose\n"), "just prose")
  assert.equal(summaryLine("# Plan canvas\n\n- a bullet\n"), "a bullet")
})

test("an empty canvas has an empty card line", () => {
  assert.equal(summaryLine("# Plan canvas\n\n## Goal\n"), "")
  assert.equal(summaryLine(undefined), "")
})

test("an explicit title is the card line, not the goal", () => {
  const md = "# Plan canvas\n\n## Title\nsidebar canvas card\n\n## Goal\n\nAnswer how complex TUI rendering can get.\n"
  assert.equal(summaryLine(md), "sidebar canvas card")
})

test("a canvas without a title falls back to its goal", () => {
  const md = "# Plan canvas\n\n## Goal\n\nwalk the retry path\n\n## Items\n- [ ] task\n"
  assert.equal(summaryLine(md), "walk the retry path")
})

// The second line of a row: what is left, at a glance, without opening the
// canvas. Every box counts, so a hand-written canvas reads the same as one the
// writer maintained. Items and decisions are separate lines: a combined one
// clips in a ~28-column sidebar.
test("the status line counts open and done items", () => {
  const md = "# Plan canvas\n\n## Items\n- [ ] a\n- [ ] b\n- [x] c\n"
  assert.deepEqual(statusLines(md), { items: "1/3 items", decisions: "" })
})

test("the status line puts deferred work on the item line and decisions below", () => {
  const md = "# Plan canvas\n\n## Items\n- [ ] a\n- [~] b\n\n## Decisions\n- [ ] d1\n- [ ] d2\n- [x] d3\n"
  assert.deepEqual(statusLines(md), { items: "0/1 · 1 deferred items", decisions: "1/3 decisions" })
})

test("a canvas with no boxed work has no status line", () => {
  assert.deepEqual(statusLines("# Plan canvas\n\n## Goal\n\nprose only\n"), { items: "", decisions: "" })
  assert.deepEqual(statusLines(undefined), { items: "", decisions: "" })
  // 0/0 never shows: a section with no boxed bullet says nothing at all.
  assert.deepEqual(statusLines("# Plan canvas\n\n## Items\n- a plain bullet\n"), { items: "", decisions: "" })
})

test("the status line counts a bullet without an id", () => {
  const md = "# Plan canvas\n\n## Items\n- [ ] wire the retry\n"
  assert.deepEqual(statusLines(md), { items: "0/1 items", decisions: "" })
})

test("the panel's one-line status joins the sidebar's lines", () => {
  const md = "# Plan canvas\n\n## Items\n- [ ] a\n\n## Decisions\n- [x] d1\n"
  assert.equal(statusLine(md), "0/1 items · 1/1 decisions")
})

// A canvas handed back to the user says so on its card: the wait replaces the
// counts, because "what are you waiting for" is the only question that matters
// while the turn is the user's.
test("a waiting canvas says what it waits for", () => {
  const md = "# Plan canvas\n\n## Awaiting\n- waiting on: reply with the trigger choice\n\n## Items\n- [ ] a\n"
  assert.equal(awaitingLine(md), "waiting on you: reply with the trigger choice")
})

test("a canvas without a wait has no awaiting line", () => {
  assert.equal(awaitingLine("# Plan canvas\n\n## Awaiting\n\n## Items\n- [ ] a\n"), "")
  assert.equal(awaitingLine("# Plan canvas\n\n## Items\n- [ ] a\n"), "")
  assert.equal(awaitingLine(undefined), "")
})

// A wait and the counts are two facts, not one: the card draws the wait above
// the counts rather than trading one for the other.
test("a waiting canvas keeps its status line as well", () => {
  const md = "# Plan canvas\n\n## Awaiting\n- waiting on: reply\n\n## Items\n- [ ] a\n- [x] b\n"
  assert.equal(awaitingLine(md), "waiting on you: reply")
  assert.equal(statusLine(md), "1/2 items")
})

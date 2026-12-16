// The three diagram types the engine has no renderer for: gantt, git graph and
// timeline. These tests use the gallery's own examples, since those are the
// diagrams a person is most likely to try first, and pin the failures that must
// stay failures: a fence the canvas cannot read falls back to its source rather
// than being drawn wrongly.

import { test } from "node:test"
import assert from "node:assert/strict"

import { render, sizeOf, split } from "../canvas-kit/mermaid.ts"

const draw = (fence: string) => {
  // Split first, as the panel does: frontmatter is a fence's options, not part
  // of the diagram source the renderers read.
  const { source, options } = split(fence)
  const runs = render(source, options)
  assert.ok(runs, `the canvas must draw:\n${fence}`)
  const text = runs.map((run) => run.text).join("")
  return { runs, text, rows: text.split("\n").map((row) => row.trimEnd()), size: sizeOf(runs) }
}

const gantt1 = `gantt
  title Release plan
  dateFormat YYYY-MM-DD
  section Build
  implement :a1, 2026-01-05, 7d
  review :a2, after a1, 3d
  section Ship
  release :milestone, 2026-01-20, 1d`

const gantt2 = `gantt
  dateFormat YYYY-MM-DD
  axisFormat %m-%d
  section Backend
  API done :b1, 2026-02-01, 5d
  Tests active :b2, 2026-02-06, 4d
  section Frontend
  UI crit :f1, 2026-02-03, 6d`

const git1 = `gitGraph
  commit id: "init"
  branch feature
  commit id: "feat-1"
  checkout main
  commit id: "fix"
  merge feature`

const git2 = `gitGraph TB
  commit
  branch develop order: 2
  branch hotfix order: 1
  checkout develop
  commit id: "dev-1" tag: "v0.2" type: HIGHLIGHT
  checkout main
  merge develop id: "merge-1"`

const timeline1 = `timeline
  title OpenCode setup
  section Install
    mermaid plugin : ASCII diagrams
    plan canvas : durable plans
  section Next
    memory server : register`

const timeline2 = `timeline TD
  2026 Q1 : tokenscope
  2026 Q2 : searxng : open-editor
  2026 Q3 : reviewer agent`

test("a gantt chart draws its sections, bars, milestone and axis", () => {
  const { text, rows } = draw(gantt1)
  assert.match(text, /Release plan/, "the title is drawn")
  for (const label of ["Build", "implement", "review", "Ship", "release"]) {
    assert.ok(text.includes(label), `"${label}" is drawn`)
  }
  assert.match(text, /█/, "a task is a bar")
  assert.match(text, /◆/, "a milestone is a diamond")
  assert.match(text, /01-05/, "the axis is labelled from the chart's own dates")
  assert.match(text, /01-20/, "the axis runs to the end of the chart")
  // The gallery example is small; anything near this bound means the layout
  // has lost its rows to padding again.
  assert.ok(rows.length <= 15, `the chart must stay compact, it is ${rows.length} rows`)
})

test("a gantt task can start after another, and bars start where their dates do", () => {
  const { rows } = draw(gantt1)
  const implement = rows.findIndex((row) => row.includes("implement"))
  const review = rows.findIndex((row) => row.includes("review"))
  assert.equal(review, implement + 1, "tasks keep the order they were written in")
  const bar = (row: number) => rows[row]!.indexOf("█")
  assert.ok(bar(review) > bar(implement), "a task written with `after` starts where the other ends")
})

test("a gantt chart is drawn with frontmatter in the fence", () => {
  // The extra renderers take no engine options, but a fence may still carry
  // frontmatter; it is stripped before the source reaches them.
  const { text } = draw(`---
padding-x: 2
---
${gantt2}`)
  assert.match(text, /Backend/, "the section is drawn")
  assert.match(text, /02-01/, "the axis follows axisFormat")
})

test("a gantt chart with nothing to draw falls back to its source", () => {
  assert.equal(render("gantt", split("gantt").options), undefined, "a header alone is not a chart")
  assert.equal(
    render("gantt\n  section Build\n  task without a colon", split("gantt").options),
    undefined,
    "a task line that does not parse is not drawn as something else",
  )
})

test("a git graph puts a new branch's commits on a lane of their own", () => {
  // `branch feature` checks the feature branch out, as mermaid does. Reading it
  // as "create only" drew every commit on main's lane, which is what this pins.
  const { rows } = draw(git1)
  const init = rows.findIndex((row) => row.includes("init"))
  const feature = rows.findIndex((row) => row.includes("feat-1"))
  const dot = (row: number) => rows[row]!.indexOf("●")
  assert.ok(init >= 0 && feature >= 0, "both commits are drawn")
  assert.ok(dot(feature) > dot(init), "the feature commit sits to the right of main's")
  assert.match(rows[feature]!, /│\s+●/, "main's lane continues beside the feature commit")
  assert.match(rows.join("\n"), /╯/, "the merge joins the lanes")
})

test("a git graph names its tags and its merges", () => {
  const { text } = draw(git2)
  assert.match(text, /dev-1/, "the commit id is drawn")
  assert.match(text, /#v0\.2/, "a tag is drawn")
  assert.match(text, /merge develop/, "the merge names the branch it brings in")
  assert.match(text, /main/, "the first commit names its branch")
  // `hotfix` has no commits and is never merged, so it keeps no empty lane.
  assert.doesNotMatch(text, /hotfix/)
})

test("a timeline draws sections, periods and their events", () => {
  const { text, rows } = draw(timeline1)
  assert.match(text, /OpenCode setup/, "the title is drawn")
  for (const part of ["Install", "mermaid plugin", "ASCII diagrams", "Next", "memory server"]) {
    assert.ok(text.includes(part), `"${part}" is drawn`)
  }
  assert.ok(rows.some((row) => /●/.test(row)), "a period is marked on the spine")
})

test("a timeline continues a period's events on following rows", () => {
  const { rows } = draw(timeline2)
  const period = rows.findIndex((row) => row.includes("2026 Q2"))
  assert.match(rows[period]!, /searxng/, "the period's first event shares its row")
  assert.match(rows[period + 1]!, /open-editor/, "a second event goes on the row below")
})

test("the canvas's own diagrams use the palette's roles", () => {
  const used = new Set(draw(gantt1).runs.map((run) => run.role))
  assert.ok(used.has("text"), "labels take the text colour")
  assert.ok(used.has("accent"), "sections and bars take the accent colour")
  assert.ok(used.has("border"), "the axis takes the border colour")
  assert.ok(used.has("arrow"), "the milestone takes the arrow colour")
})

test("a type the canvas cannot draw is left as source", () => {
  for (const source of ['pie\n  "a": 1', "mindmap\n  root((x))", "journey\n  title a"]) {
    const header = source.split("\n")[0]
    assert.equal(render(source, split(source).options), undefined, `${header} must fall back to its source`)
  }
})

test("the engine's own types still draw through the same call", () => {
  const { text } = draw("graph TD\n  A[start] --> B[end]")
  assert.match(text, /start/, "the label is drawn")
  assert.match(text, /[─│┌┐└┘]/, "the diagram is drawn as box-drawing text")
})

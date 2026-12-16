// Structured edits to the plan canvas (plan.md).
//
// Pure and dependency-free, like view.ts: every function here takes the file's
// text and returns new text, so the tool can be tested without a plugin runtime
// and without a filesystem.
//
// The view parses these sections by heading prefix and reads items and decisions
// as `- [ ] text` / `- [x] text` / `- [~] text`. A writer that emitted a
// different shape would make the open counts drift from what the model wrote, so
// the formatting lives here, once, and is tested against view.canvasBlock.

// `done` is optional on the state ops: parking a bullet is a change of state on
// its own, so `{ deferred: true }` means "park it" without restating that it is
// not done. Deferral wins over `done`, so the two cannot contradict each other.
export type Edit =
  | { op: "set_title"; text: string }
  | { op: "set_goal"; text: string }
  | { op: "set_next"; text: string }
  | { op: "add_item"; text: string; id?: string }
  | { op: "set_item"; id: string; done?: boolean; deferred?: boolean }
  | { op: "remove_item"; id: string }
  | { op: "decide"; text: string; id?: string }
  | { op: "set_decision"; id: string; done?: boolean; deferred?: boolean }
  | { op: "remove_decision"; id: string }
  | { op: "await"; text: string }

// File order the writer emits. `awaiting` sits directly under the title: a user
// who opens the canvas to see why the turn stopped should not scroll past the
// work to find it. Parsing is unaffected (split() keys blocks by name), so an
// older canvas is simply reordered on its next edit.
const SECTIONS = ["title", "awaiting", "goal", "next move", "items", "decisions"] as const
type Section = (typeof SECTIONS)[number]

// Canonical heading per section. The writer always emits these names, so a
// canvas it authored never depends on the prefix tolerance in view.section().
const HEADING: Record<Section, string> = {
  title: "## Title",
  goal: "## Goal",
  "next move": "## Next move",
  items: "## Items",
  decisions: "## Decisions",
  awaiting: "## Awaiting",
}

// The sidebar shows the title in a ~28-column card, so the cap has to leave
// room for the marker and the sidebar's padding. Longer titles are cut at a
// word boundary where one is close enough, so the card never ends mid-word
// when a whole word fits the budget.
export const MAX_TITLE = 48

// A title is a label, not prose: one line, no trailing period, no markdown.
export function clampTitle(text: string): string {
  const one = text
    .replace(/[`*_#>[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.\s]+$/, "")
  if (one.length <= MAX_TITLE) return one
  const cut = one.slice(0, MAX_TITLE)
  const space = cut.lastIndexOf(" ")
  return (space > MAX_TITLE * 0.6 ? cut.slice(0, space) : cut).trimEnd()
}

// `awaiting` is deliberately not in the template: a canvas without a wait is
// byte-identical to one written before the section existed, and the section is
// created by the first `await` and dropped again when work resumes. The same
// holds for `title`: an older canvas without one falls back to its goal in the
// sidebar, and the first `set_title` adds the section.
const TEMPLATE = ["# Plan canvas", "", "## Goal", "", "## Next move", "", "## Items", "", "## Decisions", ""].join("\n")

function sectionOf(line: string): Section | undefined {
  const heading = line.match(/^#{1,6}\s+(.*\S)\s*$/)
  if (!heading) return undefined
  const name = heading[1].trim().toLowerCase()
  return SECTIONS.find((candidate) => name.startsWith(candidate))
}

// Splits a canvas into its preamble and one line block per section. Every
// section is present after this, so an edit never has to invent structure twice.
function split(md: string): { preamble: string[]; blocks: Record<Section, string[]> } {
  const lines = md.length > 0 ? md.split(/\r?\n/) : TEMPLATE.split("\n")
  const preamble: string[] = []
  const blocks: Record<Section, string[]> = { title: [], goal: [], "next move": [], items: [], decisions: [], awaiting: [] }
  let current: Section | undefined
  for (const line of lines) {
    const next = sectionOf(line)
    if (next !== undefined) {
      current = next
      continue
    }
    if (current === undefined) preamble.push(line)
    else blocks[current].push(line)
  }
  return { preamble, blocks }
}

function join(preamble: string[], blocks: Record<Section, string[]>): string {
  const out = [...preamble]
  // Trim trailing blanks from the preamble so headings are spaced consistently.
  while (out.length > 0 && out[out.length - 1].trim() === "") out.pop()
  for (const section of SECTIONS) {
    const body = blocks[section]
    while (body.length > 0 && body[body.length - 1].trim() === "") body.pop()
    while (body.length > 0 && body[0].trim() === "") body.shift()
    // Optional sections disappear when empty: a canvas written before they
    // existed must not gain a bare heading on its next edit.
    if ((section === "awaiting" || section === "title") && body.length === 0) continue
    out.push("", HEADING[section], "")
    out.push(...body)
  }
  return `${out.join("\n").trimEnd()}\n`
}

// A single paragraph section (goal, next move) is replaced wholesale.
function setParagraph(md: string, section: Section, text: string): string {
  const { preamble, blocks } = split(md)
  blocks[section] = text.trim() === "" ? [] : text.trim().split(/\r?\n/)
  return join(preamble, blocks)
}

function appendBullet(md: string, section: Section, bullet: string): string {
  const { preamble, blocks } = split(md)
  blocks[section] = [...blocks[section].filter((line) => line.trim() !== ""), bullet]
  return join(preamble, blocks)
}

// `i1`, `d2`: the next unused id for a prefix. Numbers may have gaps (bullets
// get removed), so the highest existing id wins, not the count.
function nextID(existing: string[], prefix: string): string {
  let highest = 0
  for (const text of existing) {
    const id = leadingID(text)
    const match = id?.match(new RegExp(`^${prefix}(\\d+)$`))
    if (match) highest = Math.max(highest, Number(match[1]))
  }
  return `${prefix}${highest + 1}`
}

// Collapses newlines so a multi-line argument cannot break the bullet shape the
// view parses. Bullet text is one line by construction.
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim()

const CHECKBOX = /^\s*[-*]\s+\[([ xX~])\]\s+(.*\S)\s*$/

function bulletTexts(block: string[]): string[] {
  return block.map((line) => line.match(CHECKBOX)?.[2]).filter((value): value is string => value !== undefined)
}

// The id a bullet carries, whether the writer wrote it (`\`i1\``) or the model
// hand-wrote it (`i1` or `\`i1\` — task`). Bullets in this file always start with
// their id, so only the leading token is considered.
function leadingID(text: string): string | undefined {
  return text.match(/^`?([a-z]\d+)`?/)?.[1]
}

// Flips one checkbox by id. Shared by items and decisions so the two cannot
// drift in how a tick, a park and a reopen are written.
function setState(md: string, section: Section, id: string, done: boolean | undefined, deferred: boolean): string {
  const { preamble, blocks } = split(md)
  let found = false
  // Deferral wins, so `{ deferred: true }` alone parks and `done` never has to
  // be restated; an omitted `done` on a reopen means "leave it open".
  const box = deferred ? "~" : done === true ? "x" : " "
  blocks[section] = blocks[section].map((line) => {
    const match = line.match(CHECKBOX)
    if (!match) return line
    // The leading id token, so `d1` never matches `d10`.
    if (leadingID(match[2]) !== id) return line
    found = true
    return `- [${box}] ${match[2]}`
  })
  if (!found) throw unknownId(section, id, blocks[section])
  return join(preamble, blocks)
}

// The ids a section holds, in file order, for an error or a summary line.
const idsIn = (block: string[]): string[] =>
  block
    .map((line) => line.match(CHECKBOX)?.[2])
    .map((text) => (text === undefined ? undefined : leadingID(text)))
    .filter((value): value is string => value !== undefined)

// The ids a canvas holds in one section, in file order. The tool result reports
// them, so the model can address a bullet the view only showed as a count, and
// a caller can tell how many bullets a section has.
export function idsOf(md: string, section: "items" | "decisions"): string[] {
  const out: string[] = []
  let inside = false
  for (const line of md.split(/\r?\n/)) {
    const heading = line.match(/^#{1,6}\s+(.*\S)\s*$/)
    if (heading) {
      inside = heading[1].trim().toLowerCase().startsWith(section)
      continue
    }
    const match = inside ? line.match(CHECKBOX) : null
    const id = match ? leadingID(match[2]!) : undefined
    if (id !== undefined) out.push(id)
  }
  return out
}

// A missing id is the one error a model can cause by writing a canvas by hand:
// a bullet without a leading iN/dN cannot be addressed. Say so, and say how to
// fix it, instead of only that the lookup failed.
function unknownId(section: Section, id: string, block: string[]): Error {
  const kind = section === "items" ? "item" : "decision"
  const known = idsIn(block)
  const listed = known.length > 0 ? `ids in the file: ${known.join(", ")}` : `the ${kind}s section has no ids`
  const idless = block.some((line) => {
    const match = line.match(CHECKBOX)
    return match !== null && leadingID(match[2]!) === undefined
  })
  const hint =
    idless
      ? ` A bullet without a leading ${section === "items" ? "iN" : "dN"} id cannot be addressed: re-add that task with plan_edit, or put the id in by hand.`
      : ""
  return new Error(`no ${kind} with id ${id} (${listed}).${hint}`)
}

// Drops one bullet by id. Removal is for work that turned out to be wrong, which
// has no state: deferring it would keep it parked in the view forever.
//
// The id list is taken before the filter, so a failed removal reports the
// bullets that are actually there rather than the empty list it just made.
function removeBullet(md: string, section: Section, id: string): string {
  const { preamble, blocks } = split(md)
  const before = blocks[section]
  const kept = before.filter((line) => {
    const match = line.match(CHECKBOX)
    return !match || leadingID(match[2]!) !== id
  })
  if (kept.length === before.length) throw unknownId(section, id, before)
  blocks[section] = kept
  return join(preamble, blocks)
}

// The awaiting section is a condition, not a log: the newest wait replaces the
// last one, and any edit that resumes work drops the section entirely.
function setAwait(md: string, text: string): string {
  const body = oneLine(text)
  const { preamble, blocks } = split(md)
  blocks.awaiting = body === "" ? [] : [`- waiting on: ${body}`]
  return join(preamble, blocks)
}

// A title is one capped line. An empty one clears the section so the sidebar
// falls back to the goal, which is what a mis-titled canvas needs.
function setTitle(md: string, text: string): string {
  const title = clampTitle(text)
  const { preamble, blocks } = split(md)
  blocks.title = title === "" ? [] : [title]
  return join(preamble, blocks)
}

export function apply(md: string, edit: Edit): { text: string; id?: string } {
  const resumes = edit.op !== "await" && split(md).blocks.awaiting.length > 0
  const working = resumes ? apply(md, { op: "await", text: "" }).text : md
  switch (edit.op) {
    case "set_title":
      return { text: setTitle(working, edit.text) }
    case "set_goal":
      return { text: setParagraph(working, "goal", edit.text) }
    case "set_next":
      return { text: setParagraph(working, "next move", edit.text) }
    case "add_item": {
      const id = edit.id?.trim() || nextID(bulletTexts(split(working).blocks.items), "i")
      const body = oneLine(edit.text)
      return { text: appendBullet(working, "items", `- [ ] \`${id}\` — ${body}`), id }
    }
    case "set_item":
      return { text: setState(working, "items", edit.id, edit.done, edit.deferred === true) }
    case "remove_item":
      return { text: removeBullet(working, "items", edit.id) }
    case "decide": {
      const id = edit.id?.trim() || nextID(bulletTexts(split(working).blocks.decisions), "d")
      return { text: appendBullet(working, "decisions", `- [ ] \`${id}\` — ${oneLine(edit.text)}`), id }
    }
    case "set_decision":
      return { text: setState(working, "decisions", edit.id, edit.done, edit.deferred === true) }
    case "remove_decision":
      return { text: removeBullet(working, "decisions", edit.id) }
    case "await":
      return { text: setAwait(working, edit.text) }
  }
}

// An empty or missing canvas starts from the template, so the first edit does
// not have to teach the model the structure.
export function applyMany(md: string | undefined, edits: Edit[]): { text: string; ids: string[] } {
  let text = md ?? TEMPLATE
  const ids: string[] = []
  for (const edit of edits) {
    const result = apply(text, edit)
    text = result.text
    if (result.id !== undefined) ids.push(result.id)
  }
  return { text, ids }
}

export { TEMPLATE }

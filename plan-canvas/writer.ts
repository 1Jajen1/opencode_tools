// Structured edits to canvas.md.
//
// Pure and dependency-free, like view.ts: every function here takes the file's
// text and returns new text, so the tool can be tested without a plugin runtime
// and without a filesystem.
//
// The view parses these sections by heading prefix and reads items as
// `- [ ] text` / `- [x] text`. A writer that emitted a different shape would
// make the idle nudge's open-item count drift from what the model wrote, so the
// formatting lives here, once, and is tested against view.openItems.

export type Edit =
  | { op: "set_goal"; text: string }
  | { op: "set_next"; text: string }
  | { op: "add_item"; text: string; id?: string }
  | { op: "set_item"; id: string; done: boolean; deferred?: boolean }
  | { op: "decide"; text: string; id?: string }

const SECTIONS = ["goal", "next move", "items", "decisions"] as const
type Section = (typeof SECTIONS)[number]

// Canonical heading per section. The writer always emits these names, so a
// canvas it authored never depends on the prefix tolerance in view.section().
const HEADING: Record<Section, string> = {
  goal: "## Goal",
  "next move": "## Next move",
  items: "## Items",
  decisions: "## Decisions",
}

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
  const blocks: Record<Section, string[]> = { goal: [], "next move": [], items: [], decisions: [] }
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

function bullets(md: string, section: Section): string[] {
  return split(md).blocks[section].filter((line) => line.trim() !== "")
}

function appendBullet(md: string, section: Section, bullet: string): string {
  const { preamble, blocks } = split(md)
  blocks[section] = [...blocks[section].filter((line) => line.trim() !== ""), bullet]
  return join(preamble, blocks)
}

// `i1`, `d2`: the next unused id for a prefix. Numbers may have gaps (items get
// deleted), so the highest existing id wins, not the count.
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
// view parses. Item and decision text is one line by construction.
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim()

const ITEM = /^\s*[-*]\s+\[([ xX~])\]\s+(.*\S)\s*$/

function itemTexts(md: string): string[] {
  return split(md)
    .blocks.items.map((line) => line.match(ITEM)?.[2])
    .filter((value): value is string => value !== undefined)
}

// The id a bullet carries, whether the writer wrote it (`\`i1\``) or the model
// hand-wrote it (`i1` or `\`i1\` — task`). Bullets in this file always start with
// their id, so only the leading token is considered.
function leadingID(text: string): string | undefined {
  return text.match(/^`?([a-z]\d+)`?/)?.[1]
}

export function apply(md: string, edit: Edit): { text: string; id?: string } {
  switch (edit.op) {
    case "set_goal":
      return { text: setParagraph(md, "goal", edit.text) }
    case "set_next":
      return { text: setParagraph(md, "next move", edit.text) }
    case "add_item": {
      const id = edit.id?.trim() || nextID(itemTexts(md), "i")
      const body = oneLine(edit.text)
      return { text: appendBullet(md, "items", `- [ ] \`${id}\` — ${body}`), id }
    }
    case "set_item": {
      const { preamble, blocks } = split(md)
      let found = false
      const box = edit.deferred === true ? "~" : edit.done ? "x" : " "
      blocks.items = blocks.items.map((line) => {
        const match = line.match(ITEM)
        if (!match) return line
        const text = match[2]
        // The leading id token, so `i1` never matches `i10`.
        if (leadingID(text) !== edit.id) return line
        found = true
        return `- [${box}] ${text}`
      })
      if (!found) throw new Error(`no item with id ${edit.id}`)
      return { text: join(preamble, blocks) }
    }
    case "decide": {
      const existing = bullets(md, "decisions")
        .map((line) => line.match(/^\s*[-*]\s+`?([a-z]\d+)`?/)?.[1])
        .filter((value): value is string => value !== undefined)
      const id = edit.id?.trim() || nextID(existing, "d")
      return { text: appendBullet(md, "decisions", `- \`${id}\` — ${oneLine(edit.text)}`), id }
    }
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

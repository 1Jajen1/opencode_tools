// Diagram types the engine does not draw.
//
// beautiful-mermaid covers flowcharts, sequence, state, class, ER and xychart.
// OpenCode's built-in renderer covers three more (gantt, git graph, timeline),
// but a plugin cannot reach it (see canvas-kit/README.md), so the canvas draws
// those itself. All three are lane-and-time diagrams: a row per task, commit or
// period, which lays out as a character grid and needs none of the edge routing
// a flowchart does.
//
// Each parser takes the part of the grammar that diagrams people write actually
// use, and returns undefined for anything else, which makes the caller fall back
// to showing the fence as source rather than drawing something wrong.

import { Cells } from "./diagram.ts"
import type { Run } from "./diagram.ts"

// Lines that carry nothing to draw.
function skippable(line: string): boolean {
  return line === "" || line.startsWith("%%") || /^acc(?:Title|Descr)\b/i.test(line)
}

// The diagram's lines without blank or comment lines, and without an `accDescr`
// block (which is prose, not structure).
function body(source: string): string[] {
  const out: string[] = []
  let accBlock = false
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim()
    if (accBlock) {
      if (line === "}") accBlock = false
      continue
    }
    if (/^accDescr\s*\{$/i.test(line)) {
      accBlock = true
      continue
    }
    if (skippable(line)) continue
    out.push(line)
  }
  return out
}

// Splits on whitespace, keeping a quoted value together and dropping the quotes.
function fields(line: string): string[] {
  const out: string[] = []
  let current = ""
  let quote: string | undefined
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = undefined
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (/\s/.test(char)) {
      if (current) out.push(current)
      current = ""
      continue
    }
    current += char
  }
  if (current) out.push(current)
  return out
}

// `key: value` or `key value` pairs, with repeated keys kept in order.
function attributes(words: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (let at = 0; at < words.length; at += 1) {
    let word = words[at]!
    let value: string | undefined
    const colon = word.indexOf(":")
    if (colon >= 0) {
      value = word.slice(colon + 1) || undefined
      word = word.slice(0, colon)
    }
    if (value === undefined) {
      at += 1
      value = words[at]
    }
    if (value === undefined) return out
    const key = word.toLowerCase()
    out.set(key, [...(out.get(key) ?? []), value])
  }
  return out
}

// ---------------------------------------------------------------------------
// Gantt
// ---------------------------------------------------------------------------

const DURATION = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)$/i
const UNIT_MS: Record<string, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }
const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/
const GANTT_TAGS = new Set(["done", "active", "crit", "milestone", "vert"])

type GanttState = "task" | "done" | "active" | "critical" | "milestone"
type GanttTask = { label: string; section?: string; start: number; end: number; state: GanttState }

function parseTime(value: string, format: string): number | undefined {
  if (format === "x") {
    const number = Number(value)
    return Number.isFinite(number) ? number : undefined
  }
  if (format === "X") {
    const number = Number(value)
    return Number.isFinite(number) ? number * 1_000 : undefined
  }
  const match = DATE.exec(value)
  if (!match) return undefined
  return Date.UTC(+match[1]!, +match[2]! - 1, +match[3]!, +(match[4] ?? 0), +(match[5] ?? 0), +(match[6] ?? 0))
}

function formatTime(time: number, format: string): string {
  const date = new Date(time)
  const two = (value: number) => String(value).padStart(2, "0")
  return format
    .replace(/%Y/g, String(date.getUTCFullYear()))
    .replace(/%m/g, two(date.getUTCMonth() + 1))
    .replace(/%d/g, two(date.getUTCDate()))
    .replace(/%H/g, two(date.getUTCHours()))
    .replace(/%M/g, two(date.getUTCMinutes()))
}

function gantt(source: string): Run[] | undefined {
  let title: string | undefined
  let dateFormat = "YYYY-MM-DD"
  let axisFormat = "%m-%d"
  let section: string | undefined
  const tasks: GanttTask[] = []
  const ends = new Map<string, number>()

  for (const line of body(source)) {
    if (/^gantt$/i.test(line)) continue
    const meta = /^(title|dateFormat|axisFormat)\s+(.+)$/i.exec(line)
    if (meta) {
      const key = meta[1]!.toLowerCase()
      const value = meta[2]!.replace(/^["']|["']$/g, "")
      if (key === "title") title = value
      if (key === "dateformat") dateFormat = value
      if (key === "axisformat") axisFormat = value
      continue
    }
    const heading = /^section\s+(.+)$/i.exec(line)
    if (heading) {
      section = heading[1]!.trim()
      continue
    }
    const colon = line.indexOf(":")
    if (colon < 1) return undefined
    const label = line.slice(0, colon).trim()
    const parts = line
      .slice(colon + 1)
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)

    let state: GanttState = "task"
    while (parts.length > 0 && GANTT_TAGS.has(parts[0]!.toLowerCase())) {
      const tag = parts.shift()!.toLowerCase()
      if (tag === "done") state = "done"
      if (tag === "active") state = "active"
      if (tag === "crit") state = "critical"
      if (tag === "milestone") state = "milestone"
    }
    // An id is only there when all three of id, start and end were written.
    const id = parts.length >= 3 ? parts.shift() : undefined
    if (parts.length !== 2) return undefined
    const [startToken, endToken] = parts as [string, string]

    const after = /^after\s+(.+)$/i.exec(startToken)
    let start: number | undefined
    if (after) {
      const times = after[1]!.split(/\s+/).map((name) => ends.get(name))
      if (times.length === 0 || times.some((time) => time === undefined)) return undefined
      start = Math.max(...times.map((time) => time!))
    } else {
      start = parseTime(startToken, dateFormat)
    }
    if (start === undefined) return undefined

    const duration = DURATION.exec(endToken)
    let end = duration
      ? start + Number(duration[1]) * UNIT_MS[duration[2]!.toLowerCase()]!
      : parseTime(endToken, dateFormat)
    if (end === undefined || end < start) return undefined
    if (state === "milestone") end = start

    tasks.push({ label, section, start, end, state })
    if (id) ends.set(id, end)
  }

  if (tasks.length === 0) return undefined

  const cells = new Cells()
  const columns = 46
  const ticks = 4
  const first = Math.min(...tasks.map((task) => task.start))
  const last = Math.max(...tasks.map((task) => task.end))
  const span = Math.max(1, last - first)
  const labelWidth = Math.max(...tasks.map((task) => task.label.length))
  const axis = labelWidth + 2
  const column = (time: number) => axis + Math.round(((time - first) / span) * (columns - 1))

  let y = 0
  if (title) {
    cells.write(0, y, title, "text")
    y += 1
  }
  for (let tick = 0; tick < ticks; tick += 1) {
    const time = first + Math.round((span * tick) / (ticks - 1))
    cells.write(column(time), y, formatTime(time, axisFormat), "border")
  }
  y += 2

  let current: string | undefined
  let drawn = 0
  for (const task of tasks) {
    if (task.section !== current) {
      current = task.section
      if (current) {
        if (drawn > 0) y += 1
        cells.write(0, y, current, "accent")
        y += 1
      }
    }
    cells.write(0, y, task.label, "text")
    const from = column(task.start)
    if (task.state === "milestone") {
      cells.set(from, y, "◆", "arrow")
    } else {
      const to = Math.max(from + 1, column(task.end))
      const glyph = task.state === "done" ? "▒" : "█"
      const role = task.state === "done" ? "border" : task.state === "critical" ? "arrow" : "accent"
      for (let x = from; x < to; x += 1) cells.set(x, y, glyph, role)
    }
    drawn += 1
    y += 1
  }
  return cells.runs()
}

// ---------------------------------------------------------------------------
// Git graph
// ---------------------------------------------------------------------------

type GitCommit = {
  id: string
  message: string
  tags: string[]
  branch: string
  // The branch a merge brings in; absent for an ordinary commit.
  merge?: string
}

type GitBranch = { name: string; order?: number; created: number }

// Lanes in the order the built-in uses: `main`, then the branches without an
// order in the order they were made, then the ordered ones by that order.
function laneOrder(branches: GitBranch[], used: Set<string>): GitBranch[] {
  const kept = branches.filter((branch) => used.has(branch.name))
  return [
    ...kept.filter((branch) => branch.name === "main"),
    ...kept.filter((branch) => branch.name !== "main" && branch.order === undefined).sort((a, b) => a.created - b.created),
    ...kept
      .filter((branch) => branch.name !== "main" && branch.order !== undefined)
      .sort((a, b) => a.order! - b.order! || a.created - b.created),
  ]
}

function gitGraph(source: string): Run[] | undefined {
  const branches: GitBranch[] = [{ name: "main", created: 0 }]
  const heads = new Map<string, string>()
  const ids = new Set<string>()
  const commits: GitCommit[] = []
  let current = "main"

  const commit = (merge: string | undefined, attrs: Map<string, string[]>, message: string) => {
    const id = attrs.get("id")?.[0] ?? `commit-${commits.length + 1}`
    if (ids.has(id)) return false
    if (merge !== undefined) {
      const ours = heads.get(current)
      const theirs = heads.get(merge)
      if (ours === undefined || theirs === undefined) return false
    }
    commits.push({ id, message, tags: attrs.get("tag") ?? [], branch: current, merge })
    ids.add(id)
    heads.set(current, id)
    return true
  }

  for (const line of body(source)) {
    if (/^gitgraph(?:\s+(?:lr|tb|bt|rl))?\s*:?$/i.test(line)) continue
    const words = fields(line)
    const verb = words.shift()?.toLowerCase()
    if (verb === "commit") {
      // `commit "message"` is shorthand for `commit msg: "message"`.
      const shorthand = words.length === 1 && !words[0]!.includes(":") ? words[0]! : ""
      if (!commit(undefined, attributes(shorthand ? [] : words), shorthand)) return undefined
      continue
    }
    if (verb === "branch") {
      const name = words.shift()
      if (!name || branches.some((branch) => branch.name === name)) return undefined
      const order = attributes(words).get("order")?.[0]
      branches.push({ name, order: order === undefined ? undefined : Number(order), created: branches.length })
      const head = heads.get(current)
      if (head !== undefined) heads.set(name, head)
      // `branch` makes the branch and switches to it, as mermaid does; a
      // following `checkout` returns to the old one.
      current = name
      continue
    }
    if (verb === "checkout" || verb === "switch") {
      const name = words[0]
      if (!name || !branches.some((branch) => branch.name === name)) return undefined
      current = name
      continue
    }
    if (verb === "merge") {
      const target = words.shift()
      if (!target || target === current) return undefined
      if (!branches.some((branch) => branch.name === target)) return undefined
      const attrs = attributes(words)
      if (!commit(target, attrs, attrs.get("msg")?.[0] ?? "")) return undefined
      continue
    }
    // Anything else (cherry-pick, an annotation) is not drawn.
    return undefined
  }

  if (commits.length === 0) return undefined

  const used = new Set(commits.map((entry) => entry.branch))
  for (const entry of commits) if (entry.merge) used.add(entry.merge)
  const lanes = laneOrder(branches, used)
  const laneOf = new Map(lanes.map((branch, index) => [branch.name, index]))
  const laneX = (lane: number) => lane * 3

  const cells = new Cells()
  const top = new Map<number, number>()
  const bottom = new Map<number, number>()
  commits.forEach((entry, index) => {
    const lane = laneOf.get(entry.branch)!
    if (!top.has(lane)) top.set(lane, index)
    bottom.set(lane, index)
    if (entry.merge) {
      const other = laneOf.get(entry.merge)!
      if (!top.has(other)) top.set(other, index)
      bottom.set(other, index)
    }
  })
  // One blank row between commits, so a lane's line is continuous.
  for (const [lane, from] of top) {
    for (let index = from; index <= bottom.get(lane)!; index += 1) {
      cells.set(laneX(lane), index * 2, "│", "line")
    }
  }

  const annotation = laneX(lanes.length - 1) + 3
  const seen = new Set<string>()
  commits.forEach((entry, index) => {
    const lane = laneOf.get(entry.branch)!
    const y = index * 2
    cells.set(laneX(lane), y, "●", "accent")

    if (entry.merge) {
      const other = laneOf.get(entry.merge)!
      cells.horizontal(laneX(lane) + 1, laneX(other) - 1, y, "─", "corner")
      const continues = (bottom.get(other) ?? index) > index
      const glyph = other > lane ? (continues ? "┤" : "╯") : continues ? "├" : "╰"
      cells.set(laneX(other), y, glyph, "corner")
    }

    const parts = [entry.message || entry.id]
    if (entry.message) parts.push(entry.id)
    if (entry.tags.length > 0) parts.push(entry.tags.map((tag) => `#${tag}`).join(" "))
    if (!seen.has(entry.branch)) {
      seen.add(entry.branch)
      parts.push(entry.branch)
    }
    if (entry.merge) parts.push(`merge ${entry.merge}`)
    cells.write(annotation, y, parts.join(" · "), "text")
  })

  return cells.runs()
}

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

type TimelinePeriod = { period: string; events: string[]; section?: string }

// Splits on a colon that is followed by a space, which is how the grammar tells
// a period from its events; a colon inside a word stays put.
function periods(line: string): string[] {
  const parts: string[] = []
  let current = ""
  let quote: string | undefined
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at]!
    if (quote) {
      if (char === quote) quote = undefined
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === ":" && (at === line.length - 1 || /\s/.test(line[at + 1]!))) {
      parts.push(current)
      current = ""
      continue
    }
    current += char
  }
  parts.push(current)
  return parts.map((part) => part.trim())
}

function timeline(source: string): Run[] | undefined {
  let title: string | undefined
  let section: string | undefined
  const list: TimelinePeriod[] = []

  for (const line of body(source)) {
    if (/^timeline(?:\s+(?:td|lr))?$/i.test(line)) continue
    const heading = /^title(?:\s+(.+))?$/i.exec(line)
    if (heading) {
      title = heading[1]?.replace(/^["']|["']$/g, "")
      continue
    }
    const sectionLine = /^section(?:\s+(.+))?$/i.exec(line)
    if (sectionLine) {
      section = sectionLine[1]?.trim()
      continue
    }
    if (line.startsWith(":")) {
      const last = list.at(-1)
      if (!last) return undefined
      last.events.push(...periods(line.slice(1)).filter((event) => event !== ""))
      continue
    }
    const [period, ...events] = periods(line)
    if (!period) return undefined
    list.push({ period, events: events.filter((event) => event !== ""), section })
  }

  if (list.length === 0) return undefined

  const width = Math.max(...list.map((entry) => entry.period.length))
  const spine = width + 2
  const cells = new Cells()
  let y = 0
  if (title) {
    cells.write(0, y, title, "text")
    y += 1
    cells.horizontal(0, Math.max(0, title.length - 1), y, "─", "border")
    y += 2
  }

  let current: string | undefined
  let drawn = 0
  for (const [index, entry] of list.entries()) {
    if (entry.section !== current) {
      current = entry.section
      if (current) {
        if (drawn > 0) y += 1
        cells.write(0, y, current, "accent")
        y += 1
      }
    }
    cells.write(spine - 2 - entry.period.length, y, entry.period, "text")
    cells.set(spine, y, "●", "accent")
    if (entry.events.length > 0) cells.write(spine + 2, y, entry.events[0]!, "text")
    y += 1
    for (const event of entry.events.slice(1)) {
      cells.set(spine, y, "│", "line")
      cells.write(spine + 2, y, event, "text")
      y += 1
    }
    drawn += 1
    // The spine only continues into the next period when it stays in the same
    // section; a section break is a break in the line too.
    if (list[index + 1]?.section === entry.section) {
      cells.set(spine, y, "│", "line")
      y += 1
    }
  }
  return cells.runs()
}

// ---------------------------------------------------------------------------

// Draws a diagram the engine has no renderer for, or returns undefined when the
// type is unknown or the source is one this cannot read.
export function renderExtra(source: string): Run[] | undefined {
  const header = body(source)[0]?.toLowerCase().split(/\s+/)[0]
  if (header === "gantt") return gantt(source)
  if (header === "gitgraph") return gitGraph(source)
  if (header === "timeline") return timeline(source)
  return undefined
}

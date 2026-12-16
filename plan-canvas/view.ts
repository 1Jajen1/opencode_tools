// The canvas view injected into the prompt: a bounded summary of plan.md.
//
// Pure and dependency-free so it can be unit tested without the plugin runtime.
// Nothing here reads the filesystem; index.ts owns that.

export const DEFAULT_MAX_BYTES = 8000
export const MAX_OPEN_ITEMS = 20
// The per-decision length cap: one huge bullet must not crowd out the rest of
// the view. The count is capped separately, by MAX_SETTLED_RECAP below.
export const MAX_DECISION_CHARS = 300
export const READ_MORE = "read the file for the rest"

// Whether a canvas has anything worth showing. The writer seeds a new canvas
// from TEMPLATE and applies at least one edit, so an agent-created canvas always
// has content; this only filters a hand-written file that holds headings and
// nothing else. It is the sidebar's visibility rule, so it counts a section
// body, not just a non-empty file.
export function hasContent(md: string | null | undefined): boolean {
  if (!md) return false
  return md.split(/\r?\n/).some((line) => line.trim() !== "" && !/^\s*#{1,6}\s/.test(line))
}

// The one-line summary a canvas row shows: the explicit title when the model
// wrote one, else the goal, else the first body line. Collapsed to one line so
// a wrapped goal cannot push the row taller than the sessions around it; a
// canvas without a title needs no migration, it just shows its goal instead.
export function summaryLine(md: string | null | undefined): string {
  if (!md) return ""
  const title = section(md, "title").join(" ").replace(/\s+/g, " ").trim()
  if (title) return title
  const goal = section(md, "goal").join(" ").replace(/\s+/g, " ").trim()
  const first = md
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "" && !/^#{1,6}\s/.test(line))
  return goal || (first ? first.replace(/^\s*[-*]\s+/, "").replace(/\s+/g, " ").trim() : "")
}

// What a canvas row says about its work: one short line for items ("2/2 items",
// "1 deferred"), one for decisions ("25/25 decisions"). Every box counts,
// addressed or not, so a hand-written canvas reads the same as one the writer
// maintained. A section with no boxed bullet gets no line: "0/0" says nothing.
//
// The row draws these on separate lines, items above decisions, because a
// sidebar is ~28 columns wide and one combined line would clip mid-count.
export function statusLines(md: string | null | undefined): { items: string; decisions: string } {
  if (!md) return { items: "", decisions: "" }
  const of = (open: number, done: number) => `${done}/${open + done}`
  const items = countBoxes(md, "items")
  const decisions = countBoxes(md, "decisions")
  const words: string[] = []
  if (items.open + items.done > 0) words.push(of(items.open, items.done))
  if (items.deferred > 0) words.push(`${items.deferred} deferred`)
  // "N/M" counts items: an item line keeps the noun, so it never reads as a
  // score. A line that is only a deferred count is a bare phrase and gets none.
  const itemLine = words.length > 0 ? `${words.join(" · ")}${items.open + items.done > 0 ? " items" : ""}` : ""
  return {
    items: itemLine,
    decisions: decisions.open + decisions.done > 0 ? `${of(decisions.open, decisions.done)} decisions` : "",
  }
}

// The two lines of `statusLines` joined on one line, for the reader with room
// for it: the panel header. Empty when the canvas has no boxed work at all.
export function statusLine(md: string | null | undefined): string {
  const lines = statusLines(md)
  return [lines.items, lines.decisions].filter((line) => line !== "").join(" · ")
}

// What a canvas is waiting on, in one line, or "" when it is not waiting. The
// plan_edit `await` section is the model's own declaration that the turn is the
// user's, so the sidebar shows it where the counts would otherwise be.
export function awaitingLine(md: string | null | undefined): string {
  if (!md) return ""
  if (!section(md, "awaiting").some((line) => line.trim() !== "")) return ""
  const lines = section(md, "awaiting")
    .map((line) => line.replace(/^\s*[-*]\s+/, "").replace(/^waiting on:\s*/i, "").trim())
    .filter((line) => line !== "")
  const text = lines.join(" ").replace(/\s+/g, " ").trim()
  return text === "" ? "" : `waiting on you: ${text}`
}
// Mermaid fences are drawn as diagrams in the TUI, but to the model they are
// bytes it wrote. The injected view replaces each fence with a one-line stub so
// the block keeps the list of diagrams without paying for their source.
const FENCE = /^```mermaid[ \t]*$/i
const END_FENCE = /^```[ \t]*$/

// The diagram's name: a `%%` title when the author wrote one, else the first
// content line (the `graph TD` direction), so the stub says more than "diagram".
// Frontmatter lines are skipped: they are renderer options, not the diagram.
function diagramName(body: string[]): string {
  const title = body.find((line) => line.startsWith("%%"))
  if (title) return title.replace(/^%%\s*/, "").trim() || "mermaid"
  const kind = body.find((line) => !line.startsWith("---") && !/^[:\w-]+[:=]\s/.test(line))
  return kind?.trim() || "mermaid"
}

// Drops mermaid fence bodies, leaving a one-line stub per diagram where the
// section it sat in was kept. The count is the caller's to report in the
// coverage line, so a view with diagrams never reads as one without them.
export function stripDiagrams(md: string): { text: string; count: number } {
  const lines = md.split(/\r?\n/)
  const out: string[] = []
  let count = 0
  for (let at = 0; at < lines.length; at++) {
    if (!FENCE.test(lines[at]!)) {
      out.push(lines[at]!)
      continue
    }
    let end = at + 1
    while (end < lines.length && !END_FENCE.test(lines[end]!)) end++
    const body = lines
      .slice(at + 1, end)
      .map((line) => line.trim())
      .filter((line) => line !== "")
    out.push(`- diagram: ${diagramName(body)}`)
    count += 1
    at = end
  }
  return { text: out.join("\n"), count }
}

// Lines under a "## <name>" heading, stopping at the next heading. Matching by
// prefix tolerates headings the model decorates, such as "## Items (3 open)".
function section(md: string, name: string): string[] {
  const out: string[] = []
  let inside = false
  for (const line of md.split(/\r?\n/)) {
    const heading = line.match(/^#{1,6}\s+(.*\S)\s*$/)
    if (heading) {
      inside = heading[1].trim().toLowerCase().startsWith(name)
      continue
    }
    if (inside) out.push(line)
  }
  return out
}

// Every cut says where to find the rest, so a short view never reads as a
// complete one. The coverage line above the sections counts them.
function paragraph(lines: string[], max: number): { text: string; cut: boolean } {
  const text = lines.join("\n").replace(/\n{2,}/g, "\n").trim()
  if (text.length <= max) return { text, cut: false }
  return { text: `${text.slice(0, max).trimEnd()}… (${READ_MORE})`, cut: true }
}

// Three states, not two. `[~]` is deferred: work that is deliberately not being
// done now. It must not count as open, or a parked item nags the session
// forever, and it must not count as done, or the canvas claims work that never
// happened. It stays visible so the decision to park it is reviewable.
//
// Items and decisions share this: a decision is open until it is made, so the
// plan agent has unfinished work to look at just as build has open items.
//
// Only a bullet that starts with its id is listed, because only that one can be
// changed by the writer; the view is what the model reads before editing. The
// sidebar uses countBoxes below, which counts every box, so an unaddressable
// canvas still shows its work rather than reading as empty.
function boxes(md: string, name: string): { open: string[]; done: number; deferred: string[] } {
  const open: string[] = []
  const deferred: string[] = []
  let done = 0
  for (const line of section(md, name)) {
    const match = line.match(/^\s*[-*]\s+\[([ xX~])\]\s+(.*\S)\s*$/)
    if (!match) continue
    if (match[1] === " ") open.push(match[2])
    else if (match[1] === "~") deferred.push(match[2])
    else done += 1
  }
  return { open, done, deferred }
}

// Every boxed bullet in a section, addressed or not. This is what the sidebar's
// open count reads, so a hand-written canvas and one the writer maintained count
// the same.
export function countBoxes(md: string, name: "items" | "decisions"): { open: number; done: number; deferred: number } {
  const all = { open: 0, done: 0, deferred: 0 }
  for (const line of section(md, name)) {
    const match = line.match(/^\s*[-*]\s+\[([ xX~])\]\s+(.*\S)\s*$/)
    if (!match) continue
    if (match[1] === " ") all.open += 1
    else if (match[1] === "~") all.deferred += 1
    else all.done += 1
  }
  return all
}

// Decisions written before decisions had states were plain bullets
// (`- \`d1\` — choice`). They carry no box, so they are settled: the model only
// wrote them once it had made the choice. They are folded into "decided" rather
// than counted as pending, or an older canvas reads as a pile of open decisions.
function legacyDecisions(md: string): string[] {
  const out: string[] = []
  for (const line of section(md, "decisions")) {
    if (/^\s*[-*]\s+\[[ xX~]\]/.test(line)) continue
    const bullet = line.match(/^\s*[-*]\s+(.*\S)\s*$/)
    if (bullet) out.push(bullet[1])
  }
  return out
}

// What the nudge policy reads. `awaiting` is the model's own declaration that it
// has handed the turn back to the user, so a non-empty list suppresses any
// continuation regardless of how much work looks open.
export function planState(md: string | undefined): { openItems: number; openDecisions: number; awaiting: boolean } {
  if (md === undefined) return { openItems: 0, openDecisions: 0, awaiting: false }
  return {
    openItems: boxes(md, "items").open.length,
    openDecisions: boxes(md, "decisions").open.length,
    awaiting: section(md, "awaiting").some((line) => line.trim() !== ""),
  }
}

// Every matching decision, newest last, with only the per-bullet length cap
// applied. The count is the caller's to bound: the recap uses MAX_SETTLED_RECAP,
// and the byte clamp is the final guard.
//
// A decision can wrap across lines (the file is hand-edited and the model's
// writer indents continuations). A bullet joins with the indented lines after
// it, so a wrapped decision is injected whole instead of ending mid-sentence.
//
// `only` narrows the list to settled bullets (or to everything). The view lists
// open decisions in full in their own section and shows settled ones as a
// recap, so the same decision is never injected twice.
type Mark = "open" | "settled"

function decisions(md: string, only: Mark[] = ["settled", "open"]): { kept: string[]; total: number; clipped: boolean } {
  const all: string[] = []
  let current: { text: string; mark: Mark } | undefined
  const flush = () => {
    if (current !== undefined && only.includes(current.mark)) all.push(current.text.replace(/\s+/g, " ").trim())
    current = undefined
  }
  const settle = (box: string): Mark => (box === " " ? "open" : "settled")
  for (const line of section(md, "decisions")) {
    const bullet = line.match(/^\s*[-*]\s+(?:\[([ xX~])\]\s+)?(.*\S)\s*$/)
    if (bullet) {
      flush()
      // A box-less decision predates decision states and was written once it was
      // made, so it counts as settled.
      current = { text: bullet[2]!, mark: bullet[1] === undefined ? "settled" : settle(bullet[1]) }
      continue
    }
    // A blank line ends the bullet; an indented line continues it.
    if (current !== undefined && /^\s+\S/.test(line)) current.text += ` ${line.trim()}`
    else if (line.trim() === "") flush()
  }
  flush()
  let clipped = false
  const kept = all.map((value) => {
    if (value.length <= MAX_DECISION_CHARS) return value
    clipped = true
    return `${value.slice(0, MAX_DECISION_CHARS).trimEnd()}… (${READ_MORE})`
  })
  return { kept, total: all.length, clipped }
}

// Settled decisions kept as a recap. The count cap is high on purpose: a
// realistic canvas should inject every decision it has, because the rationale is
// what a long build session needs from the plan. The per-decision length cap
// below keeps one huge bullet from crowding out the rest, and `maxBytes` is the
// limit of last resort (see clamp).
export const MAX_SETTLED_RECAP = 50

// The settled decisions the recap shows: the newest few, in file order.
export function recap(md: string): { kept: string[]; total: number; clipped: boolean } {
  const settled = decisions(md, ["settled"])
  return { ...settled, kept: settled.kept.slice(-MAX_SETTLED_RECAP) }
}

// Byte cap, cut on a line boundary when possible so the model never reads half
// a markdown construct. Returns undefined when the block fits, so the caller
// knows whether the coverage line has to say so.
export function clamp(text: string, max: number): string | undefined {
  if (Buffer.byteLength(text, "utf8") <= max) return undefined
  const mark = `\n… (view cut at ${max} bytes; ${READ_MORE})\n</system-reminder>`
  const room = Math.max(0, max - Buffer.byteLength(mark, "utf8"))
  let cut = Buffer.from(text, "utf8").subarray(0, room).toString("utf8")
  const lastNewline = cut.lastIndexOf("\n")
  if (lastNewline > cut.length * 0.6) cut = cut.slice(0, lastNewline)
  return `${cut}${mark}`
}

// One statement, above the sections, of what this view leaves out. Empty when
// nothing was dropped, which is the common case for a small canvas.
//
// `file` is named here, not only at the top of the block: a note scrolls out of
// the model's attention with the rest of the history, so the sentence that says
// "there is more" also says where. Every note above already ends in the same
// READ_MORE phrase, so this one carries the path they point at.
export function coverage(notes: string[], file?: string): string {
  if (notes.length === 0) return ""
  const where = file ? `read ${file} before acting on anything not shown here` : "read the file for the rest"
  return `Partial view — ${notes.join("; ")}. The file is authoritative: ${where}.`
}

export function canvasBlock(file: string, raw: string, maxBytes: number, teachAwait = true): string {
  // Diagram bodies are never injected: the model wrote them, and a fence is
  // larger than the view it sits in. The stub left behind keeps the fact that a
  // diagram exists, which the notes below count.
  const stripped = stripDiagrams(raw)
  const md = stripped.text
  const title = paragraph(section(md, "title"), 80)
  const goal = paragraph(section(md, "goal"), 400)
  const next = paragraph(section(md, "next move"), 300)
  const awaiting = section(md, "awaiting")
    .filter((line) => line.trim() !== "")
    .map((line) => line.replace(/^\s*[-*]\s+/, "").trim())
  const items = boxes(md, "items")
  const decided = boxes(md, "decisions")
  const recent = recap(md)
  const notes: string[] = []

  const open = items.open
  const deferred = items.deferred
  const done = items.done

  // Open decisions are what the plan agent still owes, so they are shown in
  // full; settled and parked ones only as counts, and settled ones again as a
  // short recap below (see `recent`). The open list is never repeated there.
  const pending = decided.open
  const settled = decided.done + legacyDecisions(md).length

  if (goal.cut) notes.push("goal shortened, full text in the file")
  if (next.cut) notes.push("next move shortened, full text in the file")
  if (open.length > MAX_OPEN_ITEMS) notes.push(`${open.length - MAX_OPEN_ITEMS} of ${open.length} open items not shown`)
  if (pending.length > MAX_OPEN_ITEMS) notes.push(`${pending.length - MAX_OPEN_ITEMS} of ${pending.length} open decisions not shown`)
  if (settled > recent.kept.length) {
    notes.push(`${settled - recent.kept.length} of ${settled} decided decisions not shown`)
  }
  if (recent.clipped) notes.push("older decisions shortened, full text in the file")
  if (stripped.count > 0) {
    const plural = stripped.count === 1 ? "" : "s"
    notes.push(`${stripped.count} mermaid diagram${plural} left out (source in the file)`)
  }
  if (title.cut) notes.push("title shortened, full text in the file")

  const lines = [
    "<system-reminder>",
    "Plan canvas — durable plan state for this session, kept outside the conversation.",
    `File: ${file}`,
    "",
    "This session has an always-on plan canvas. Reading and updating it is a standing request from the user, so it overrides any earlier instruction that plan files are only written when asked. Treat the file as authoritative over this conversation, and update it when a decision changes rather than only at the end. If you delegate, give subagents this path.",
    "",
  ]
  // The await line is the only thing that silences the continuation nudge, so it
  // is stated wherever a nudge can happen. Phrased as a condition rather than a
  // permission: a model that can keep going should, or every pause parks the
  // plan. Agents the policy does not nudge get the canvas without the extra ask.
  if (teachAwait) {
    lines.push(
      "When you end a turn with something the user must answer or do before the plan can continue, say what you are waiting for with plan_edit `await`. If the plan can continue without them, keep working instead.",
      "",
    )
  }
  // The ids exist so the model can address a bullet in a tool call, not so it
  // can talk in them. Without this line a reply reads "i6 is deferred, see d14",
  // which costs the user a lookup for something they never asked to track.
  //
  // The format is a requirement, not a convention: the writer addresses a bullet
  // by the id parsed from its leading token, so a hand-written bullet without one
  // cannot be changed and its update fails. Saying so here is the only place the
  // model learns it before it hits the error.
  lines.push(
    "Every bullet starts with its `iN` / `dN` id. Those ids are the only addresses plan_edit accepts, so a bullet without one cannot be updated: re-add it with plan_edit, or put the id in by hand. Never use the ids in a reply to the user — when you report progress, say what the item actually is and what changed, in the user's own terms: \"subagent handoff is parked for later\", not \"i6 is deferred\".",
    "",
  )
  // The title is what the user sees in the sidebar before opening anything, so
  // it has to name the plan rather than the file. Stated as a rule about the
  // plan, because "## Title" alone reads as a place to write "Plan canvas".
  lines.push(
    "The title is the plan's name, shown to the user in the sidebar. Keep it a few words about this plan's work (\"sidebar canvas card\"), not the file's name and not a sentence. Update it with plan_edit `set_title` when the goal changes enough that the old name would mislead.",
    "",
  )
  const headerEnd = lines.length

  if (title.text) lines.push(`Canvas title: ${title.text}`, "")
  if (goal.text) lines.push("## Goal", goal.text, "")
  if (next.text) lines.push("## Next move", next.text, "")
  if (awaiting.length > 0) {
    // Above the work sections: a wait explains why the work is where it is, and
    // a reader who sees it last has already wondered why nothing moved.
    lines.push("## Awaiting — handed back to the user", ...awaiting.map((line) => `- ${line}`), "")
  }
  if (open.length > 0 || deferred.length > 0) {
    // Deferred counts are shown only when they exist, so a normal canvas stays
    // uncluttered; this line is the record of what was parked.
    const parts = [`${open.length} open`]
    if (done > 0) parts.push(`${done} done`)
    if (deferred.length > 0) parts.push(`${deferred.length} deferred`)
    if (open.length > 0) {
      lines.push(`## Open items (${parts.join(", ")})`)
      for (const item of open.slice(0, MAX_OPEN_ITEMS)) lines.push(`- ${item}`)
      if (open.length > MAX_OPEN_ITEMS) lines.push(`- … ${open.length - MAX_OPEN_ITEMS} more; ${READ_MORE}`)
    }
    if (deferred.length > 0) {
      if (open.length === 0) lines.push(`## Open items (${parts.join(", ")})`)
      lines.push("", "Deferred — not open, not done, excluded from completion checks:")
      for (const item of deferred) lines.push(`- ${item}`)
    }
    lines.push("")
  }
  if (pending.length > 0 || decided.deferred.length > 0 || settled > 0) {
    const parts = [`${pending.length} open`]
    if (settled > 0) parts.push(`${settled} decided`)
    if (decided.deferred.length > 0) parts.push(`${decided.deferred.length} deferred`)
    // An open decision is the plan agent's unfinished work, so it is listed in
    // full; the choice it waits for is what the next reply is about. A canvas
    // whose decisions are all settled still gets the count line, so the reader
    // can tell "no decisions yet" from "everything was decided".
    if (pending.length > 0) {
      lines.push(`## Open decisions (${parts.join(", ")})`)
      for (const decision of pending.slice(0, MAX_OPEN_ITEMS)) lines.push(`- ${decision}`)
      if (pending.length > MAX_OPEN_ITEMS) lines.push(`- … ${pending.length - MAX_OPEN_ITEMS} more; ${READ_MORE}`)
    } else {
      lines.push(`## Decisions (${parts.join(", ")})`)
    }
    lines.push("")
  }
  if (recent.kept.length > 0) {
    lines.push("## Recent decisions")
    for (const decision of recent.kept) lines.push(`- ${decision}`)
    lines.push("")
  }

  // Free-form canvas without the expected headings: show it whole rather than
  // injecting a block that says nothing. Nothing added past the header means
  // the canvas had no section this view understands.
  if (lines.length === headerEnd) lines.push(md.trim(), "")

  lines.push("</system-reminder>")

  // The byte clamp runs last, so it can shorten the block further. The coverage
  // line goes in first, above the sections: a clamped tail would cut it off.
  const block = lines.join("\n")
  const clamped = clamp(block, maxBytes)
  if (clamped !== undefined && notes.length === 0) notes.push("the view is too large to show whole")
  if (notes.length > 0) lines.splice(headerEnd, 0, coverage(notes), "")
  return clamp(lines.join("\n"), maxBytes) ?? lines.join("\n")
}

export function missingBlock(file: string, maxBytes: number, teachAwait = true): string {
  const block = [
    "<system-reminder>",
    "Plan canvas — this session has an always-on planning canvas.",
    `File: ${file}`,
    "",
    "The file does not exist yet. Create it before presenting a plan, using these sections:",
    "# Plan canvas",
    "## Title",
    "a few words naming this plan (shown in the sidebar)",
    "## Goal",
    "one or two sentences",
    "## Next move",
    "the single next step",
    "## Items",
    "- [ ] `i1` — concrete task",
    "- [~] `i2` — deferred task (parked: not open, not done)",
    "## Decisions",
    "- [x] `d1` — a decision already made, and why",
    "- [ ] `d2` — a decision still waiting on the user or on evidence",
    "",
    "Keep it current as decisions change. This is the user's standing request to use the plan directory.",
    "The title names the plan for the user, not the file: a few words, no sentence. `plan_edit` `set_title` updates it.",
    "Use `[~]` for work the user parks: it stays visible but no longer counts as open.",
    ...(teachAwait
      ? [
          "When you end a turn with something the user must answer or do before the plan can continue, record it with `plan_edit` `await`; the next edit that resumes work clears it.",
        ]
      : []),
    "</system-reminder>",
  ].join("\n")
  return clamp(block, maxBytes) ?? block
}

// The canvas view injected into the prompt: a bounded summary of canvas.md.
//
// Pure and dependency-free so it can be unit tested without the plugin runtime.
// Nothing here reads the filesystem; index.ts owns that.

export const DEFAULT_MAX_BYTES = 8000
export const MAX_OPEN_ITEMS = 20
// A canvas accumulates decisions as work progresses; the injected view only
// needs enough of them to explain current choices. Ten covers a normal plan's
// active reasoning before the coverage line starts withholding.
export const MAX_DECISIONS = 10
export const READ_MORE = "read the file for the rest"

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

// Three states, not two. `[~]` is deferred: real work that is deliberately not
// being done now. It must not count as open, or a parked item nags the session
// forever, and it must not count as done, or the canvas claims work that never
// happened. It stays visible so the decision to park it is reviewable.
function openItems(md: string): { open: string[]; done: number; deferred: string[] } {
  const open: string[] = []
  const deferred: string[] = []
  let done = 0
  for (const line of section(md, "items")) {
    const match = line.match(/^\s*[-*]\s+\[([ xX~])\]\s+(.*\S)\s*$/)
    if (!match) continue
    if (match[1] === " ") open.push(match[2])
    else if (match[1] === "~") deferred.push(match[2])
    else done += 1
  }
  return { open, done, deferred }
}

// Newest last in the file, so the newest MAX_DECISIONS are kept; the count of
// what was dropped drives the coverage line.
//
// A decision can wrap across lines (the file is hand-edited and the model's
// writer indents continuations). A bullet joins with the indented lines after
// it, so a wrapped decision is injected whole instead of ending mid-sentence.
function decisions(md: string): { kept: string[]; total: number; clipped: boolean } {
  const all: string[] = []
  let current: string | undefined
  const flush = () => {
    if (current !== undefined) all.push(current.replace(/\s+/g, " ").trim())
    current = undefined
  }
  for (const line of section(md, "decisions")) {
    const bullet = line.match(/^\s*[-*]\s+(.*\S)\s*$/)
    if (bullet) {
      flush()
      current = bullet[1]
      continue
    }
    // A blank line ends the bullet; an indented line continues it.
    if (current !== undefined && /^\s+\S/.test(line)) current += ` ${line.trim()}`
    else if (line.trim() === "") flush()
  }
  flush()
  let clipped = false
  const kept = all.slice(-MAX_DECISIONS).map((value) => {
    if (value.length <= 300) return value
    clipped = true
    return `${value.slice(0, 300).trimEnd()}… (${READ_MORE})`
  })
  return { kept, total: all.length, clipped }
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
export function coverage(notes: string[]): string {
  if (notes.length === 0) return ""
  return `Partial view — ${notes.join("; ")}. The file is authoritative; read it before acting on anything not shown here.`
}

export function canvasBlock(file: string, md: string, maxBytes: number): string {
  const goal = paragraph(section(md, "goal"), 400)
  const next = paragraph(section(md, "next move"), 300)
  const { open, done, deferred } = openItems(md)
  const recent = decisions(md)
  const notes: string[] = []

  if (goal.cut) notes.push("goal shortened, full text in the file")
  if (next.cut) notes.push("next move shortened, full text in the file")
  if (open.length > MAX_OPEN_ITEMS) notes.push(`${open.length - MAX_OPEN_ITEMS} of ${open.length} open items not shown`)
  if (recent.total > recent.kept.length) {
    notes.push(`${recent.total - recent.kept.length} of ${recent.total} decisions not shown`)
  }
  if (recent.clipped) notes.push("older decisions shortened, full text in the file")

  const lines = [
    "<system-reminder>",
    "Plan canvas — durable plan state for this session, kept outside the conversation.",
    `File: ${file}`,
    "",
    "This session has an always-on plan canvas. Reading and updating it is a standing request from the user, so it overrides any earlier instruction that plan files are only written when asked. Treat the file as authoritative over this conversation, and update it when a decision changes rather than only at the end. If you delegate, give subagents this path.",
    "",
    // The ids exist so the model can address an item in a tool call, not so it
    // can talk in them. Without this line a reply reads "i6 is deferred, see
    // d14", which costs the user a lookup for something they never asked to
    // track.
    "The `iN` / `dN` ids below are addresses for plan_edit calls and for this file. Never use them in a reply to the user. When you report progress, say what the item actually is and what changed, in the user's own terms: \"subagent handoff is parked for later\", not \"i6 is deferred\".",
    "",
  ]
  const headerEnd = lines.length

  if (goal.text) lines.push("## Goal", goal.text, "")
  if (next.text) lines.push("## Next move", next.text, "")
  if (open.length > 0 || deferred.length > 0) {
    // Deferred counts are shown only when they exist, so a normal canvas stays
    // uncluttered. The nudge ignores them; this line is the human-facing record.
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

export function missingBlock(file: string, maxBytes: number): string {
  const block = [
    "<system-reminder>",
    "Plan canvas — this session has an always-on planning canvas.",
    `File: ${file}`,
    "",
    "The file does not exist yet. Create it before presenting a plan, using these sections:",
    "# Plan canvas",
    "## Goal",
    "one or two sentences",
    "## Next move",
    "the single next step",
    "## Items",
    "- [ ] `i1` — concrete task",
    "- [~] `i2` — deferred task (parked: not open, not done)",
    "## Decisions",
    "- `d1` — decision and why",
    "",
    "Keep it current as decisions change. This is the user's standing request to use the plan directory.",
    "Use `[~]` for work the user parks: it stays visible but no longer counts as open.",
    "</system-reminder>",
  ].join("\n")
  return clamp(block, maxBytes) ?? block
}

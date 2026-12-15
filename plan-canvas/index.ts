// Plan canvas for OpenCode V2.
//
// The built-in `opencode.plan` plugin lets the Plan agent edit only
// ~/.opencode/plan, and its reminder tells the model not to create plan files
// unless the user asks. That leaves a plan living only in the conversation,
// where compaction drops it. This plugin keeps a canvas.md per session and
// re-reads it before every model call, so the plan survives compaction instead
// of depending on what the model still remembers.
//
// The canvas is injected as a user message right before the latest user
// message. Everything earlier stays in the provider prompt cache, and nothing
// is persisted into history, so the canvas cannot go stale or duplicate.
//
// Source lives in its own repo (github.com/1Jajen1/opencode_tools) and is linked
// into ~/.config/opencode/plugins/plan-canvas.
//
// The default root must stay in step with the built-in plan agent, which only
// allows edits under <home>/.opencode/plan. `homedir()` resolves to the Windows
// profile directory too, so the same path works there.
//
// Options (all optional):
//   root      canvas directory, default <home>/.opencode/plan
//   maxBytes  size cap for the injected block, default 8000
//   carry     also inject for non-plan agents when a canvas exists, default true

import { Plugin } from "@opencode/plugin"
import { readFile, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { PlanCanvasRpc } from "./rpc"

const PLAN_AGENT = "plan"
const DEFAULT_ROOT = join(homedir(), ".opencode", "plan")
const DEFAULT_MAX_BYTES = 8000
const MAX_OPEN_ITEMS = 20
const MAX_DECISIONS = 3

type Options = { root: string; maxBytes: number; carry: boolean }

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

function paragraph(lines: string[], max: number): string {
  const text = lines.join("\n").replace(/\n{2,}/g, "\n").trim()
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text
}

function openItems(md: string): { open: string[]; done: number } {
  const open: string[] = []
  let done = 0
  for (const line of section(md, "items")) {
    const match = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*\S)\s*$/)
    if (!match) continue
    if (match[1] === " ") open.push(match[2])
    else done += 1
  }
  return { open, done }
}

function decisions(md: string): string[] {
  return section(md, "decisions")
    .map((line) => line.match(/^\s*[-*]\s+(.*\S)\s*$/)?.[1])
    .filter((value): value is string => value !== undefined)
    .slice(-MAX_DECISIONS)
    .map((value) => (value.length > 300 ? `${value.slice(0, 300).trimEnd()}…` : value))
}

// Byte cap, cut on a line boundary when possible so the model never reads half
// a markdown construct.
function clamp(text: string, max: number): string {
  if (Buffer.byteLength(text, "utf8") <= max) return text
  const mark = "\n… (canvas truncated; read the file for the rest)\n</system-reminder>"
  const room = Math.max(0, max - Buffer.byteLength(mark, "utf8"))
  let cut = Buffer.from(text, "utf8").subarray(0, room).toString("utf8")
  const lastNewline = cut.lastIndexOf("\n")
  if (lastNewline > cut.length * 0.6) cut = cut.slice(0, lastNewline)
  return `${cut}${mark}`
}

function canvasBlock(file: string, md: string, maxBytes: number): string {
  const goal = paragraph(section(md, "goal"), 400)
  const next = paragraph(section(md, "next move"), 300)
  const { open, done } = openItems(md)
  const recent = decisions(md)

  const lines = [
    "<system-reminder>",
    "Plan canvas — durable plan state for this session, kept outside the conversation.",
    `File: ${file}`,
    "",
    "This session has an always-on plan canvas. Reading and updating it is a standing request from the user, so it overrides any earlier instruction that plan files are only written when asked. Treat the file as authoritative over this conversation, and update it when a decision changes rather than only at the end. If you delegate, give subagents this path.",
    "",
  ]

  if (goal) lines.push("## Goal", goal, "")
  if (next) lines.push("## Next move", next, "")
  if (open.length > 0) {
    const counts = done > 0 ? `${open.length} open, ${done} done` : `${open.length} open`
    lines.push(`## Open items (${counts})`)
    for (const item of open.slice(0, MAX_OPEN_ITEMS)) lines.push(`- ${item}`)
    if (open.length > MAX_OPEN_ITEMS) lines.push(`- … ${open.length - MAX_OPEN_ITEMS} more; read the file`)
    lines.push("")
  }
  if (recent.length > 0) {
    lines.push("## Recent decisions")
    for (const decision of recent) lines.push(`- ${decision}`)
    lines.push("")
  }

  // Free-form canvas without the expected headings: show it whole rather than
  // injecting a block that says nothing. Six elements means only the header.
  if (lines.length === 6) lines.push(md.trim(), "")

  lines.push("</system-reminder>")
  return clamp(lines.join("\n"), maxBytes)
}

function missingBlock(file: string, maxBytes: number): string {
  return clamp(
    [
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
      "- [ ] i1 · concrete task",
      "## Decisions",
      "- d1 · decision and why",
      "",
      "Keep it current as decisions change. This is the user's standing request to use the plan directory.",
      "</system-reminder>",
    ].join("\n"),
    maxBytes,
  )
}

export default Plugin.define({
  id: "plan-canvas",
  async setup(ctx) {
    const rawRoot = typeof ctx.options.root === "string" && ctx.options.root.length > 0 ? ctx.options.root : DEFAULT_ROOT
    const options: Options = {
      root: rawRoot.startsWith("~/") ? join(homedir(), rawRoot.slice(2)) : rawRoot,
      maxBytes: Number(ctx.options.maxBytes ?? DEFAULT_MAX_BYTES),
      carry: ctx.options.carry !== false,
    }

    // One place computes paths and reads, so the hook, the RPC and cleanup
    // cannot drift apart.
    const canvasPath = (sessionID: string): string => join(options.root, sessionID, "canvas.md")

    const readCanvas = async (sessionID: string): Promise<string | undefined> => {
      const file = canvasPath(sessionID)
      try {
        return await readFile(file, "utf8")
      } catch (error) {
        const code = (error as { code?: string })?.code
        if (code !== "ENOENT") console.error(`[plan-canvas] cannot read ${file}`, error)
        return undefined
      }
    }

    const rpc = await ctx.rpc.register(PlanCanvasRpc, {
      read: async (input) => {
        const { sessionID } = input as { sessionID: string }
        const content = await readCanvas(sessionID)
        return { sessionID, path: canvasPath(sessionID), content: content ?? null }
      },
    })

    // Canvases outlive their session otherwise. Archived sessions keep theirs
    // because they can be reopened; only a delete removes the directory.
    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: ["session.deleted"], signal: controller.signal })) {
          const sessionID = (event as { data?: { sessionID?: string } }).data?.sessionID
          if (!sessionID) continue
          await rm(join(options.root, sessionID), { recursive: true, force: true }).catch((error: unknown) => {
            console.error(`[plan-canvas] cannot remove canvas for ${sessionID}`, error)
          })
          await rpc.events.emit("changed", { sessionID }).catch(() => undefined)
        }
      } catch (error) {
        if (!controller.signal.aborted) console.error("[plan-canvas] session event stream ended", error)
      }
    })()
    ctx.onDispose?.(() => controller.abort())

    await ctx.session.hook("context", async (event) => {
      try {
        const isPlan = event.agent === PLAN_AGENT
        const file = canvasPath(event.sessionID)
        const md = await readCanvas(event.sessionID)

        // No canvas yet: only Plan sessions get the create-it instruction.
        if (md === undefined && !isPlan) return
        if (md !== undefined && !isPlan && !options.carry) return

        const text = md === undefined ? missingBlock(file, options.maxBytes) : canvasBlock(file, md, options.maxBytes)
        const index = event.messages.at(-1)?.role === "user" ? event.messages.length - 1 : event.messages.length
        // Same shape the built-in Plan plugin injects with; the hook's Message
        // type is internal, so the cast is intentional.
        event.messages.splice(index, 0, {
          role: "user",
          content: [{ type: "text", text }],
        } as never)
      } catch (error) {
        // A plugin failure must never break the model call.
        console.error("[plan-canvas] skipped", error)
      }
    })

    // Tell an open panel when the model rewrites the canvas. The tool hook is
    // the only cheap signal available: no file watching.
    await ctx.tool.hook("execute.after", async (event) => {
      if (event.status !== "completed") return
      if (event.tool !== "write" && event.tool !== "edit" && event.tool !== "patch") return
      const sessionID = (event as { sessionID?: string }).sessionID
      if (!sessionID) return
      try {
        if ((await readCanvas(sessionID)) === undefined) return
        await rpc.events.emit("changed", { sessionID })
      } catch {
        // Refresh is best effort; a stale panel is not worth an error.
      }
    })
  },
})

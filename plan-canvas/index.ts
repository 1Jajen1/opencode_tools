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
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { PlanCanvasRpc } from "./rpc"
import { DEFAULT_MAX_BYTES, canvasBlock, missingBlock } from "./view"
import { applyMany } from "./writer"
import type { Edit } from "./writer"

const PLAN_AGENT = "plan"
const DEFAULT_ROOT = join(homedir(), ".opencode", "plan")

type Options = { root: string; maxBytes: number; carry: boolean }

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

    // Serialized per session (d9): one read-modify-write at a time, so two tool
    // calls in the same turn cannot interleave into a lost update.
    const locks = new Map<string, Promise<unknown>>()
    const serialized = <T>(sessionID: string, work: () => Promise<T>): Promise<T> => {
      const previous = locks.get(sessionID) ?? Promise.resolve()
      const next = previous.then(work, work)
      // Keep the chain alive after a rejection so one failed edit does not wedge
      // every later edit for this session.
      locks.set(
        sessionID,
        next.catch(() => undefined),
      )
      return next
    }

    const writeCanvas = async (sessionID: string, text: string): Promise<void> => {
      const file = canvasPath(sessionID)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, text, "utf8")
      touched.set(sessionID, Date.now())
    }

    // "Written this turn" for the idle nudge (d8). Set by every canvas write,
    // whether it came from the tool or from write/edit/patch.
    const touched = new Map<string, number>()

    // The open-item set as of the last nudge (d12). The nudge's question is
    // "did the plan change since I last asked?", not "was the file written?".
    // A decision-only edit rewrites the file but leaves this set identical, so
    // comparing content stops a canvas from re-arming itself by being touched.
    const lastOpenSet = new Map<string, string>()

    // When the nudge last fired per session (d7). Compared against `touched` so
    // a second idle with no intervening write stays silent.
    const nudged = new Map<string, number>()

    const rpc = await ctx.rpc.register(PlanCanvasRpc, {
      read: async (input) => {
        const { sessionID } = input as { sessionID: string }
        const content = await readCanvas(sessionID)
        return { sessionID, path: canvasPath(sessionID), content: content ?? null }
      },
    })

    // The writer tool (d3): no read op, because the injected block is already
    // the read path. Ops are structured so the model cannot drift the headings
    // or the bullet shape the view parses.
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "plan_edit",
        description:
          "Update this session's plan canvas. Use it instead of write/edit: it keeps the file's sections and item ids consistent. " +
          "Ops: set_goal, set_next, add_item, set_item (mark an item done/undone by id), decide.",
        input: {
          type: "object",
          properties: {
            edits: {
              type: "array",
              minItems: 1,
              items: {
                type: "object",
                properties: {
                  op: { type: "string", enum: ["set_goal", "set_next", "add_item", "set_item", "decide"] },
                  text: { type: "string", description: "Goal/next-move prose, item text, or the decision" },
                  id: { type: "string", description: "Item id for set_item (e.g. i2); optional explicit id for add_item/decide" },
                  done: { type: "boolean", description: "set_item: true marks done, false reopens" },
                  deferred: { type: "boolean", description: "set_item: true parks the item — visible, but not open and not done" },
                },
                required: ["op"],
                additionalProperties: false,
              },
            },
          },
          required: ["edits"],
          additionalProperties: false,
        },
        execute: async (input, context) => {
          const edits = (input as { edits: Edit[] }).edits
          return serialized(context.sessionID as string, async () => {
            const sessionID = context.sessionID as string
            const current = await readCanvas(sessionID)
            const { text, ids } = applyMany(current, edits)
            await writeCanvas(sessionID, text)
            await rpc.events.emit("changed", { sessionID }).catch(() => undefined)
            const open = (text.match(/^\s*[-*]\s+\[ \]/gm) ?? []).length
            const deferred = (text.match(/^\s*[-*]\s+\[~\]/gm) ?? []).length
            const suffix = deferred > 0 ? ` (${deferred} deferred)` : ""
            return {
              content: `Plan canvas updated (${canvasPath(sessionID)}).\nIDs: ${ids.join(", ") || "none"}\nOpen items: ${open}${suffix}`,
            }
          })
        },
      })
    })

    // The idle nudge (d7): when the model stops with open items and the canvas
    // was touched this turn, ask once for a reason instead of blocking. A stale
    // canvas (untouched since the last idle) is not the plugin's business, and
    // zero open items costs nothing. Never refuses: the model may always stop.
    await ctx.session.hook("experimental.idle", async (event) => {
      try {
        const sessionID = event.sessionID
        const md = await readCanvas(sessionID)
        if (md === undefined) return

        const open = (md.match(/^\s*[-*]\s+\[ \]/gm) ?? []).length
        if (open === 0) return

        // d12: the nudge asks "did the open set change since I last asked?".
        // A decision-only edit rewrites the file but leaves the open set alone,
        // so it must not re-arm the nudge.
        const openSet = (md.match(/^\s*[-*]\s+\[ \]\s+.*$/gm) ?? []).join("\n")
        if (lastOpenSet.get(sessionID) === openSet) return

        // Work still running is not a stop; the idle hook runs again when it
        // finishes, and nudging now would talk over it. Nothing is recorded,
        // so the next idle still sees the unchanged open set and fires.
        if (event.background.length > 0) return

        // Record the state the nudge was about, once it is actually sent.
        lastOpenSet.set(sessionID, openSet)
        nudged.set(sessionID, Date.now())

        const file = canvasPath(sessionID)
        const text = [
          `Plan canvas: ${open} item${open === 1 ? "" : "s"} still open in ${file}.`,
          "If you are done with them, mark them done with plan_edit. If you cannot continue, stop and say why (blocked, needs a user decision, abandoned). Otherwise keep going.",
        ].join("\n")

        await ctx.session.synthetic({
          sessionID,
          text,
          description: "plan canvas: open items",
          delivery: "queue",
        })
      } catch (error) {
        // A nudge that fails must not break the session.
        console.error("[plan-canvas] idle nudge skipped", error)
      }
    })

    // Canvases outlive their session otherwise. Archived sessions keep theirs
    // because they can be reopened; only a delete removes the directory.
    // The stream is the plugin's only long-lived subscription, so its health is
    // logged: if it ends, canvases stop being cleaned up for the rest of the
    // process lifetime, and nothing else would say so.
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
        if (!controller.signal.aborted) console.error("[plan-canvas] session.deleted stream closed; canvases will not be cleaned up")
      } catch (error) {
        if (!controller.signal.aborted) console.error("[plan-canvas] session event stream ended", error)
      }
    })()

    // A fork continues the same work, so it starts from the parent's canvas
    // instead of an empty one. Without this a fork silently loses the plan the
    // user just had, which reads as data loss.
    await ctx.session.hook("fork", async (event) => {
      try {
        const session = await ctx.session.get({ sessionID: event.sessionID })
        const source = session?.fork?.sessionID
        if (!source) return
        const md = await readCanvas(source)
        if (md === undefined) return
        const target = canvasPath(event.sessionID)
        if ((await readCanvas(event.sessionID)) !== undefined) return
        await mkdir(join(options.root, event.sessionID), { recursive: true })
        await copyFile(canvasPath(source), target)
        await rpc.events.emit("changed", { sessionID: event.sessionID }).catch(() => undefined)
      } catch (error) {
        // A fork without a canvas still works; the plan hook will ask for one.
        console.error("[plan-canvas] could not inherit canvas for fork", error)
      }
    })

    await ctx.session.hook("context", async (event) => {
      try {
        const isPlan = event.agent === PLAN_AGENT
        const file = canvasPath(event.sessionID)
        const md = await readCanvas(event.sessionID)

        // No canvas yet: only Plan sessions get the create-it instruction.
        if (md === undefined && !isPlan) return
        if (md !== undefined && !isPlan && !options.carry) return

        const text = md === undefined ? missingBlock(file, options.maxBytes) : canvasBlock(file, md, options.maxBytes)
        // A model reporting a cut-down view is easier to diagnose from the log
        // than from its prose.
        if (text.includes("Partial view") || text.includes("view cut at")) {
          console.error(`[plan-canvas] ${file} exceeds maxBytes ${options.maxBytes}; injected a partial view`)
        }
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
        // d8: a hand edit is a canvas write for the nudge's purposes too.
        touched.set(sessionID, Date.now())
        await rpc.events.emit("changed", { sessionID })
      } catch {
        // Refresh is best effort; a stale panel is not worth an error.
      }
    })

    // setup returns its cleanup; there is no ctx.onDispose in the 2.x API.
    // Without this the event stream keeps running after the plugin unloads.
    return () => controller.abort()
  },
})

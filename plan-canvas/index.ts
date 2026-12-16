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
import { copyFile, mkdir, readFile, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { PlanCanvasRpc } from "./rpc"
import { DEFAULT_MAX_BYTES, canvasBlock, missingBlock } from "./view"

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

    const rpc = await ctx.rpc.register(PlanCanvasRpc, {
      read: async (input) => {
        const { sessionID } = input as { sessionID: string }
        const content = await readCanvas(sessionID)
        return { sessionID, path: canvasPath(sessionID), content: content ?? null }
      },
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

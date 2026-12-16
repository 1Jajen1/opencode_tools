// Plan canvas for OpenCode V2.
//
// The built-in `opencode.plan` plugin lets the Plan agent edit only
// ~/.opencode/plan, and its reminder tells the model not to create plan files
// unless the user asks. That leaves a plan living only in the conversation,
// where compaction drops it. This plugin keeps a plan.md per session and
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
//   nudge     agent id -> work that agent owns ("items", "decisions"), default
//             nothing: an agent missing from the map is never nudged. See policy.ts

import { Plugin } from "@opencode/plugin"
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { parsePolicy, owed } from "./policy"
import type { Policy, Trigger } from "./policy"
import { PlanCanvasRpc } from "./rpc"
import { canvasFile } from "./path"
import { sweepOrphans } from "./sweep"
import { DEFAULT_MAX_BYTES, MAX_OPEN_ITEMS, canvasBlock, missingBlock, planState } from "./view"
import { listCanvases } from "../canvas-kit/watch.ts"
import { applyMany, idsOf } from "./writer"
import type { Edit } from "./writer"

const PLAN_AGENT = "plan"
const DEFAULT_ROOT = join(homedir(), ".opencode", "plan")

// The Goal plugin's rails, scaled down: a nudge is a queued message, so firing
// it twice on the same canvas state is the "too aggressive" failure this
// plugin already had once.
const MIN_INTERVAL_MS = 45_000
const MAX_UNCHANGED_NUDGES = 2

export type Options = { root: string; maxBytes: number; carry: boolean; nudge: Policy }

export default Plugin.define({
  id: "plan-canvas",
  async setup(ctx) {
    const rawRoot = typeof ctx.options.root === "string" && ctx.options.root.length > 0 ? ctx.options.root : DEFAULT_ROOT
    const options: Options = {
      root: rawRoot.startsWith("~/") ? join(homedir(), rawRoot.slice(2)) : rawRoot,
      maxBytes: Number(ctx.options.maxBytes ?? DEFAULT_MAX_BYTES),
      carry: ctx.options.carry !== false,
      nudge: parsePolicy(ctx.options.nudge),
    }

    // The plan's fixed name. The store accepts any relative path and a session
    // holds any number of canvases; this plugin only ever reads and writes its
    // one, and the naming rule lives here rather than in the shared store.
    const PLAN = "plan.md"

    // One place computes paths and reads, so the hook, the RPC and cleanup
    // cannot drift apart.
    const sessionDir = (sessionID: string): string => join(options.root, sessionID)

    // A relative path is a canvas address from the host or the model, so it is
    // checked rather than joined blindly (see path.ts): absolute paths, `..`
    // segments and backslashes are rejected, which keeps every read inside the
    // session.
    const resolve = (sessionID: string, path: string): string | undefined =>
      canvasFile(sessionDir(sessionID), path)

    const canvasPath = (sessionID: string): string => join(sessionDir(sessionID), PLAN)

    const readAt = async (sessionID: string, path: string): Promise<string | undefined> => {
      const file = resolve(sessionID, path)
      if (file === undefined) return undefined
      try {
        return await readFile(file, "utf8")
      } catch (error) {
        const code = (error as { code?: string })?.code
        if (code !== "ENOENT") console.error(`[plan-canvas] cannot read ${file}`, error)
        return undefined
      }
    }

    const readCanvas = (sessionID: string): Promise<string | undefined> => readAt(sessionID, PLAN)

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
    }
    const rpc = await ctx.rpc.register(PlanCanvasRpc, {
      config: async () => ({
        root: options.root,
        maxBytes: options.maxBytes,
        nudge: [...Object.keys(options.nudge), ...(options.carry ? ["*"] : [])],
      }),
      read: async (input) => {
        const { sessionID, path } = input as { sessionID: string; path: string }
        const content = await readAt(sessionID, path)
        return { sessionID, path, absolute: resolve(sessionID, path) ?? "", content: content ?? null }
      },
      list: async (input) => {
        const { sessionID } = input as { sessionID: string }
        return { sessionID, paths: await listCanvases(sessionDir(sessionID)) }
      },
    })

    // The writer tool (d3): no read op, because the injected block is already
    // the read path. Ops are structured so the model cannot drift the headings
    // or the bullet shape the view parses.
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "plan_edit",
        description:
          "Update this session's plan canvas. Use it instead of write/edit: it keeps the file's sections and ids consistent. " +
          "Ops: set_title (a few words naming the plan for the sidebar), set_goal, set_next, add_item, set_item (mark an item done/deferred/undone by id), " +
          "remove_item (drop an item that turned out to be wrong), decide (add an open decision), " +
          "set_decision (mark a decision made/deferred/open by id), remove_decision, await (say what you are waiting on from the user; the next " +
          "edit that is not an await clears it, so use it only when the plan cannot continue without them).",
        input: {
          type: "object",
          properties: {
            edits: {
              type: "array",
              minItems: 1,
              items: {
                type: "object",
                properties: {
                  op: {
                    type: "string",
                    enum: [
                      "set_title",
                      "set_goal",
                      "set_next",
                      "add_item",
                      "set_item",
                      "remove_item",
                      "decide",
                      "set_decision",
                      "remove_decision",
                      "await",
                    ],
                  },
                  text: {
                    type: "string",
                    description:
                      "Title/Goal/next-move prose, item or decision text, or what you are waiting on (empty clears the title or the wait)",
                  },
                  id: { type: "string", description: "Bullet id for set_item/set_decision/remove_item/remove_decision (e.g. i2, d1); optional explicit id for add_item/decide" },
                  done: {
                    type: "boolean",
                    description: "set_item/set_decision: true marks done, false reopens. Omit it when parking: deferred alone is enough",
                  },
                  deferred: { type: "boolean", description: "set_item/set_decision: true parks the bullet — visible, but not open and not done" },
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
            await rpc.events.emit("changed", { sessionID, path: PLAN }).catch(() => undefined)
            // A write the plugin made means the canvas is in step with the turn
            // again, which is what the stale counter below reads.
            resetTurns(sessionID)
            // Two nouns over one shape: the counts below are what the nudge
            // policy reads, so the tool result says them plainly.
            const state = planState(text)
            const deferred = (text.match(/^\s*[-*]\s+\[~\]/gm) ?? []).length
            const suffix = deferred > 0 ? ` (${deferred} deferred)` : ""
            const waiting = state.awaiting ? "\nWaiting on the user." : ""
            // The view lists at most MAX_OPEN_ITEMS of each, so a canvas with
            // more open work than that would otherwise leave its extra ids
            // invisible until the model reads the file.
            const lines = [`Plan canvas updated (${canvasPath(sessionID)}).`, `IDs: ${ids.join(", ") || "none"}`]
            if (state.openItems > MAX_OPEN_ITEMS) lines.push(`Open item ids: ${idsOf(text, "items").join(", ")}`)
            if (state.openDecisions > MAX_OPEN_ITEMS) lines.push(`Decision ids: ${idsOf(text, "decisions").join(", ")}`)
            lines.push(`Open items: ${state.openItems}, open decisions: ${state.openDecisions}${suffix}${waiting}`)
            return { content: lines.join("\n") }
          })
        },
      })
    })

    // There is deliberately no text inference behind the nudge. An earlier
    // version queued a message whenever a turn ended with open items, and could
    // not tell "the model stopped mid-plan" from "the model asked the user a
    // question", so it reopened turns the user still had to answer. A model that
    // wants the quiet declares it in the canvas with plan_edit `await`; nothing
    // is guessed from the shape of its reply.
    //
    // Which agents are nudged is per-agent policy (options.nudge), empty by
    // default: an agent missing from the map owns nothing and is never nudged.
    //
    // Rails: one nudge per MIN_INTERVAL_MS, and at most MAX_UNCHANGED_NUDGES for
    // one canvas state, so a model that ignores a nudge is not talked over. A
    // user interrupt, a new user turn or an `await` line all re-arm it.
    //
    // Which agent a session is on. The context hook sees it per request, but the
    // idle hook does not, so the last request's agent is remembered here.
    const agentBySession = new Map<string, string>()

    // Session ids the user has interrupted: no continuation until the next turn.
    const interruptedUntilTurn = new Map<string, true>()

    type Sent = { at: number; key: string; unchanged: number }
    const sent = new Map<string, Sent>()
    // When the current silence began. Set when a turn starts, so a long turn
    // does not make its own end look premature.
    const armed = new Map<string, number>()

    // Turns this agent has ended, per session, and the canvas text the count
    // started from. A turn that ends with work still open but leaves the canvas
    // byte-identical is the signal: the conversation moved and the canvas did
    // not. The counter resets on any write to the canvas, so it measures turns
    // since the last update rather than since the session began.
    const turns = new Map<string, { since: number; at: string }>()

    // A write from the plugin (or the model via write/edit) puts the canvas back
    // in step, so the count starts over.
    const resetTurns = (sessionID: string) => turns.delete(sessionID)

    // How many turns of silence a nudge reports. Below this a turn that ended
    // without touching the canvas is just a turn that read it and got on with
    // something else; the user hears about it once it is a pattern.
    const STALE_TURNS = 2

    // Records a turn that ended with work still open. Returns the number of
    // turns the canvas has gone unchanged, counting this one. A session with no
    // canvas counts nothing.
    const countTurn = (sessionID: string, md: string | undefined): number => {
      if (md === undefined) return 0
      const before = turns.get(sessionID)
      const since = before?.at === md ? before.since + 1 : 1
      turns.set(sessionID, { since, at: md })
      return since
    }

    const markTurnStart = (sessionID: string) => {
      const now = Date.now()
      interruptedUntilTurn.delete(sessionID)
      const last = sent.get(sessionID)
      // A new turn is a new chance: an unchanged canvas may be nudged again.
      if (last && now - last.at >= MIN_INTERVAL_MS) sent.delete(sessionID)
      armed.set(sessionID, now)
    }

    const ownedKey = (agent: string, trigger: Trigger, md: string | undefined, state: ReturnType<typeof planState>) =>
      `${agent}:${trigger}:${state.openItems}:${state.openDecisions}:${(md ?? "").length}`

    await ctx.session.hook("experimental.idle", async (event) => {
      try {
        const sessionID = event.sessionID
        // Work still running is not a stop; the hook runs again when it ends.
        if (event.background.length > 0) return
        // The user interrupted: the turn is theirs until they send another.
        if (interruptedUntilTurn.has(sessionID)) return
        const agent = agentBySession.get(sessionID)
        if (agent === undefined) return
        const md = await readCanvas(sessionID)
        // An agent the map does not name still had the canvas carried into its
        // prompt, so it owes what a carried canvas looks like: open items.
        const carried = md !== undefined && options.carry && options.nudge[agent] === undefined
        const trigger = owed(options.nudge, agent, md, carried)
        if (trigger === undefined) return

        // The silence has to have lasted MIN_INTERVAL_MS on its own. Checking
        // the age of the turn instead would let a long turn nudge immediately at
        // its end, which is the pause right after the work, not a stall.
        const since = armed.get(sessionID) ?? 0
        if (Date.now() - since < MIN_INTERVAL_MS) return

        const state = planState(md)
        const key = ownedKey(agent, trigger, md, state)
        const last = sent.get(sessionID)
        if (last?.key === key && last.unchanged >= MAX_UNCHANGED_NUDGES) return

        // Counted here, so a nudge is owed only after the turn that produced it:
        // the first turn that ignored the canvas is not yet a pattern.
        const unchanged = countTurn(sessionID, md)
        if (unchanged > 1) {
          console.error(
            `[plan-canvas] ${canvasPath(sessionID)} unchanged for ${unchanged} turns with ${trigger} open (${agent})`,
          )
        }

        sent.set(sessionID, { at: Date.now(), key, unchanged: last?.key === key ? last.unchanged + 1 : 0 })

        const file = canvasPath(sessionID)
        const what = trigger === "items" ? `${state.openItems} item` : `${state.openDecisions} decision`
        const plural = trigger === "items" ? state.openItems === 1 : state.openDecisions === 1
        // A turn that did not change the canvas is named once the count is a
        // pattern: it is the one case where the model kept working in the
        // conversation while the plan quietly went stale.
        const stale =
          unchanged >= STALE_TURNS
            ? ` The canvas has not changed in the last ${unchanged} turns: update it, or say in the canvas why it is unchanged.`
            : ""
        await ctx.session.synthetic({
          sessionID,
          text: [
            `Plan canvas: ${what}${plural ? "" : "s"} still open for the ${agent} agent in ${file}.${stale}`,
            "Continue that work with plan_edit. If you are waiting on the user, record it with plan_edit `await` instead of asking in prose; if you cannot continue at all, say why.",
          ].join("\n"),
          description: "plan canvas: open work",
          delivery: "queue",
        })
      } catch (error) {
        // A nudge that fails must not break the session.
        console.error("[plan-canvas] nudge skipped", error)
      }
    })

    // Two event streams, not one: the event types are a closed union, and a
    // subscription that was handed a type it can never see would be silently
    // dead. Both only record that the user has taken the turn back, which is
    // what keeps a nudge from reopening a turn they are still answering.
    const listen = (type: "session.execution.interrupted" | "session.execution.started") => {
      void (async () => {
        try {
          for await (const event of ctx.event.subscribe({ types: [type], signal: controller.signal })) {
            const data = (event as { data?: { sessionID?: string; reason?: string } }).data
            if (!data?.sessionID) continue
            if (type === "session.execution.interrupted") {
              if (data.reason !== "user") continue
              // An interrupt is the user taking the turn back: no continuation
              // at all, until they start another turn.
              interruptedUntilTurn.set(data.sessionID, true)
            }
            sent.delete(data.sessionID)
            armed.set(data.sessionID, Date.now())
          }
        } catch (error) {
          if (!controller.signal.aborted) console.error(`[plan-canvas] ${type} stream ended`, error)
        }
      })()
    }
    listen("session.execution.interrupted")
    listen("session.execution.started")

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
          await rm(sessionDir(sessionID), { recursive: true, force: true }).catch((error: unknown) => {
            console.error(`[plan-canvas] cannot remove canvas for ${sessionID}`, error)
          })
          await rpc.events.emit("changed", { sessionID, path: PLAN }).catch(() => undefined)
        }
        if (!controller.signal.aborted) console.error("[plan-canvas] session.deleted stream closed; canvases will not be cleaned up")
      } catch (error) {
        if (!controller.signal.aborted) console.error("[plan-canvas] session event stream ended", error)
      }
    })()

    // A sweep for the cases an event cannot cover: a session deleted while the
    // server was down leaves its canvas behind and nothing would ever visit it.
    // Once per start is enough, because the orphan only appears while the
    // server is stopped.
    void sweepOrphans(options.root, async (sessionID) => {
      const session = await ctx.session.get({ sessionID })
      return session !== undefined && session !== null
    })
      .then(({ removed }) => {
        if (removed.length > 0) console.error(`[plan-canvas] removed ${removed.length} orphaned canvas dir(s): ${removed.join(", ")}`)
      })
      .catch((error: unknown) => {
        // The sweep is housekeeping; a failure must not break the plugin.
        console.error("[plan-canvas] orphan sweep skipped", error)
      })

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
        await mkdir(sessionDir(event.sessionID), { recursive: true })
        await copyFile(canvasPath(source), target)
        await rpc.events.emit("changed", { sessionID: event.sessionID, path: PLAN }).catch(() => undefined)
      } catch (error) {
        // A fork without a canvas still works; the plan hook will ask for one.
        console.error("[plan-canvas] could not inherit canvas for fork", error)
      }
    })

    await ctx.session.hook("context", async (event) => {
      try {
        // Remembered for the idle hook, which does not receive the agent.
        agentBySession.set(event.sessionID, event.agent)
        markTurnStart(event.sessionID)
        const isPlan = event.agent === PLAN_AGENT
        const file = canvasPath(event.sessionID)
        const md = await readCanvas(event.sessionID)

        // No canvas yet: only Plan sessions get the create-it instruction.
        if (md === undefined && !isPlan) return
        if (md !== undefined && !isPlan && !options.carry) return

        // The await line only matters where it silences something: an agent the
        // policy nudges. Everyone else gets the canvas without the extra ask.
        const nudged = (options.nudge[event.agent]?.length ?? 0) > 0
        const text =
          md === undefined
            ? missingBlock(file, options.maxBytes, nudged)
            : canvasBlock(file, md, options.maxBytes, nudged)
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
        // Any write that lands under the session may have created, changed or
        // removed a canvas, so the refresh signal names the plan's own path and
        // the surfaces re-list rather than assume which file moved.
        if ((await readCanvas(sessionID)) === undefined) return
        await rpc.events.emit("changed", { sessionID, path: PLAN })
      } catch {
        // Refresh is best effort; a stale panel is not worth an error.
      }
    })

    // setup returns its cleanup; there is no ctx.onDispose in the 2.x API.
    // Without this the event stream keeps running after the plugin unloads.
    return () => controller.abort()
  },
})

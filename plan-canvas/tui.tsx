// Plan canvas panel for the OpenCode TUI.
//
// Read-only by design: the plan is edited through the chat or the file itself,
// so the panel cannot diverge from what the model treats as authoritative.
//
// The panel reads through the plan-canvas RPC rather than the filesystem, so it
// keeps working against a remote server. It reloads when the panel switches
// sessions, when the server reports a canvas write, when the server reconnects,
// and when a poll of the canvas file sees it change. The `changed` event only
// covers writes made by the plugin, so the poll is what keeps a hand edit or a
// write/edit/patch from leaving a stale panel. `r` re-reads on demand as a
// backup for a missed poll (panel not focused, server unreachable at the time).

import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { SyntaxStyle, TextAttributes } from "@opentui/core"
import { join } from "node:path"
import { homedir } from "node:os"
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { markdownBlockRenderer } from "../canvas-kit/mermaid.ts"
import { canvasSummary, pushSummary } from "../canvas-kit/summary.ts"
import type { Summary } from "../canvas-kit/summary.ts"
import { markdownTheme } from "./panel-theme"
import { canvasLabel } from "./path"
import { PlanCanvasRpc } from "./rpc"
import { canvasTree } from "./tree"
import type { CanvasRow } from "./tree"
import { awaitingLine, hasContent, statusLine, statusLines, summaryLine } from "./view"
import { pollCanvas } from "./watch"

const PANEL = "plan-canvas.canvas"
const PLUGIN = "plan-canvas"

// Where the poll looks when the server cannot be asked. The TUI part does not
// see the plugin's `root` option, so the server hands it over (`config`); this
// is the same default the server applies, used until that answer arrives and
// whenever it cannot be had (server down, older plugin).
const CANVAS_ROOT = join(homedir(), ".opencode", "plan")

type Config = { root: string; maxBytes: number; nudge: string[] }

// The resolved config, asked once per TUI setup and handed back synchronously:
// the surfaces need the root at the top of a component body, where the summary
// store's `dir` and the panel's poll are read, and solid-js v2 offers no
// scheduling primitive that fires there for a panel opened with a session.
//
// A null answer means the call failed or the server predates `config`; both fall
// back to the default root the server itself uses. The first read usually lands
// before the answer, so a non-default root costs one poll interval before it is
// picked up; `changed` and `r` cover that gap.
let host: ReturnType<typeof usePlugin> | undefined
let asked: Promise<Config | null> | undefined
let answered: Config | null | undefined
const config = (context: ReturnType<typeof usePlugin>): Config | null => {
  host ??= context
  if (!asked) {
    asked = (async () => {
      try {
        return ((await host!.client.rpc(PlanCanvasRpc).config({})) as Config | undefined) ?? null
      } catch {
        // A failed config call is not an error to show: the default root keeps the
        // sidebar and panel working, with `changed` and `r` covering the rest.
        return null
      }
    })()
    void asked.then((value) => {
      answered = value
    })
  }
  return answered ?? null
}

// The directory a session's canvases live under. `sessionID` is validated by
// the summary store because it arrives from the host and is turned into a path.
const canvasDir = (context: ReturnType<typeof usePlugin>, sessionID: string | undefined): string | undefined =>
  sessionID ? join(config(context)?.root ?? CANVAS_ROOT, sessionID) : undefined

// Both the sidebar list and the panel ask the same question about the same
// session, so both read through one summary: `hasContent` decides whether a
// canvas earns a row, and `summaryLine` is its second line.
const summarize = (path: string, md: string | null) => (hasContent(md) ? summaryLine(md) : "")

// The plan's fixed name; the plugin owns it, and the store accepts anything.
const PLAN = "plan.md"

const rpcOf = (context: ReturnType<typeof usePlugin>) => context.client.rpc(PlanCanvasRpc)

// The plugin's list and read, shared by the sidebar and the panel. Both return
// null/empty rather than throwing so no surface reports absence as an error.
const listCanvases = async (context: ReturnType<typeof usePlugin>, sessionID: string): Promise<string[]> => {
  const result = (await rpcOf(context).list({ sessionID })) as { sessionID: string; paths: string[] } | undefined
  return result?.paths ?? []
}

// Every canvas with its lines, assembled where they are read. The store's own
// summary keeps the existing one-line contract; this is the plan plugin's
// richer shape for the sidebar: the item count and the decision count, each on
// its own row line, plus what the canvas is waiting on.
type Card = Summary & { readonly items: string; readonly decisions: string; readonly awaiting: string }
const listCards = async (
  context: ReturnType<typeof usePlugin>,
  sessionID: string,
): Promise<readonly Card[]> => {
  const paths = await listCanvases(context, sessionID)
  const cards = await Promise.all(
    paths.map(async (path) => {
      const md = await readCanvas(context, sessionID, path)
      const lines = statusLines(md)
      return {
        path,
        line: summarize(path, md),
        items: lines.items,
        decisions: lines.decisions,
        awaiting: md === null ? "" : awaitingLine(md),
      }
    }),
  )
  return cards.filter((canvas) => canvas.line !== "")
}

const readCanvas = async (context: ReturnType<typeof usePlugin>, sessionID: string, path: string) => {
  const result = (await rpcOf(context).read({ sessionID, path })) as
    | { sessionID: string; path: string; absolute: string; content: string | null }
    | undefined
  return result?.content ?? null
}

export default Plugin.define({
  id: "plan-canvas.tui",
  setup(context) {
    // Two layers: the toggle is always live, and `r` only exists while this
    // panel is open, so it cannot shadow a key elsewhere. The panel's focus is
    // the host's; the command is only reachable when the layer is enabled.
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "plan-canvas.toggle",
          title: "Toggle plan canvas",
          description: "Show this session's plan canvas",
          group: "Session",
          bind: "<leader>p",
          palette: true,
          slash: { name: "canvas" },
          run: () => {
            if (context.ui.panel.current()?.name === PANEL) {
              context.ui.panel.close()
              return
            }
            if (!context.ui.panel.open(PANEL)) {
              context.ui.toast.show({ message: "Open a session first", variant: "warning" })
            }
          },
        },
      ],
    }))

    // The sidebar lists the session's canvases under a `Canvas` header, so a
    // session does not have to be opened to find out what it holds. It renders
    // nothing at all when the session has none — no header without a list —
    // and opens the panel on click; `context.ui.panel.open` targets the current
    // session, so a click only opens for the session the slot is rendering.
    //
    // The list reads through the same summary store as the panel, and the
    // events are wired in setup rather than in the list: the sidebar re-renders
    // and re-creates it on every session switch, and a subscription made inside
    // it would be torn down and rebuilt just as often.
    const rpc = context.client.rpc(PlanCanvasRpc)
    const changed = (event: unknown) => {
      const sessionID = (event as { data?: { sessionID?: unknown } }).data?.sessionID
      if (typeof sessionID !== "string") return
      // A push names one path, but the write that caused it may have created or
      // removed others, so the list is rebuilt rather than patched.
      void listCards(context, sessionID)
        .then((cards) => pushSummary(PLUGIN, sessionID, cards))
        .catch(() => undefined)
    }
    let off: (() => void) | undefined
    try {
      const stop = rpc.events.on("changed", changed)
      if (typeof stop === "function") off = stop
    } catch {
      // A missed push leaves the poll in charge; not worth breaking the sidebar.
    }

    const [selection, setSelection] = createSignal<string>(PLAN)

    context.ui.slot({
      append: "sidebar.content",
      render: (input) => (
        <SidebarCanvasList
          sessionID={input.sessionID}
          onOpen={(path) => {
            setSelection(path)
            context.ui.panel.open(PANEL)
          }}
        />
      ),
    })

    context.ui.slot({
      append: "session.panel",
      render: (panel) => (
        <Show when={panel.name === PANEL}>
          <Panel sessionID={panel.sessionID} path={() => selection()} />
        </Show>
      ),
    })

    return () => {
      off?.()
    }
  },
})

function SidebarCanvasList(props: { sessionID?: string; onOpen: (path: string) => void }) {
  const context = usePlugin()
  // Rendered inline rather than from canvas-kit: the store and its signals
  // work here, but the same drawing in a file outside the plugin did not reach
  // the frame. The store is shared; only the widget is local.
  const [canvases, setCanvases] = createSignal<readonly Summary[]>([])
  // Every canvas with its status lines, by path. A separate signal because the
  // store's Sink hands back only the shared one-line Summary; this map keeps
  // the plugin's own extras beside it.
  const [statuses, setStatuses] = createSignal<ReadonlyMap<string, Card>>(new Map())

  // The store starts on the root the server reported, which is the default
  // unless `root` is configured. `config` caches, so the panel and the poll ask
  // once between them; an answer that lands after this mount leaves the default
  // in charge until `changed` or `r` refreshes the list.
  const list = async (sessionID: string): Promise<readonly string[]> => {
    const cards = await listCards(context, sessionID)
    setStatuses(new Map(cards.map((card) => [card.path, card])))
    return cards.filter((card) => card.line !== "").map((card) => card.path)
  }
  const summary = canvasSummary({
    plugin: PLUGIN,
    sessionID: props.sessionID,
    dir: canvasDir(context, props.sessionID),
    list,
    read: (sessionID, path) => readCanvas(context, sessionID, path),
    summarize,
    sink: { setCanvases },
  })
  onCleanup(summary.release)

  // The lines of a canvas, filled in by `list`. Read back through this map
  // rather than widened in canvas-kit, whose Summary is the one-line contract
  // every canvas kind shares.
  const linesOf = (path: string): Card | undefined => statuses().get(path)
  const awaitingOf = (path: string): string => linesOf(path)?.awaiting ?? ""

  // The sidebar's inner width: the host draws its content in a box of fixed
  // width minus horizontal padding, and clips whatever overflows. Measured
  // rather than guessed, so a themed or resized sidebar still fits.
  const [room, setRoom] = createSignal(28)

  // Which folders are open. Empty is the collapsed start, the same default the
  // directory-tree plugin uses: the root shows its own entries, and a folder
  // hides its contents until it is clicked.
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set())
  const toggle = (path: string) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })

  // Rows are derived, not stored: `canvases` changes when the store reloads and
  // `expanded` when a folder is toggled, and both must re-run through the tree.
  const rows = (): readonly CanvasRow[] => canvasTree(canvases().map((canvas) => canvas.path), expanded(), PLAN)
  // Nesting is two spaces per level, like the directory-tree plugin. The marker
  // stays inside `fit` so a deep row ellipsises its name, not its indent.
  const base = (row: CanvasRow) => "  ".repeat(row.depth)
  const marker = (row: CanvasRow): string => (row.kind === "dir" ? (expanded().has(row.path) ? "▾ " : "▸ ") : "")
  const indent = (row: CanvasRow) => `  ${base(row)}`

  // Nothing at all for a session without canvases: the header titles a list, and
  // an empty `Canvas` header would claim a section with nothing under it.
  return (
    <Show when={canvases().length > 0}>
      {/* No own padding: the host sidebar already pads its content, so any
          extra left margin would shift the block off the headings beside it. */}
      <box flexDirection="column" flexShrink={0}>
        {/* The host's own sidebar headings (`Context`, `MCP`, `Todo`) are
            text.base and bold; the canvas block matches them instead of drawing
            its own surface. */}
        <text fg={context.theme.text.base} attributes={TextAttributes.BOLD} wrapMode="none">
          {fit("Canvas", room())}
        </text>
        <For each={rows()}>
          {(row) => (
            <Show
              when={row.kind === "dir"}
              fallback={
                <box onMouseDown={() => props.onOpen(row.path)}>
                  <text fg={context.theme.text.base} wrapMode="none">
                    {/* A canvas that handed the turn back to the user is marked
                        with `?` instead of `●`, so a waiting plan is visible at a
                        glance without opening anything. */}
                    {fit(`${base(row)}${awaitingOf(row.path) ? "?" : "●"} ${row.name}`, room())}
                  </text>
                  {/* What is left at a glance, so a parked plan can be told from
                      one still moving without opening the panel. Each count gets
                      its own line: the sidebar is ~28 columns wide and a combined
                      line would clip mid-count. The wait sits below the counts,
                      since the turn being the user's is no reason to hide how
                      much work is left. */}
                  <Show when={linesOf(row.path)?.items}>
                    <text fg={context.theme.text.faint ?? context.theme.text.muted} wrapMode="none">
                      {fit(`${indent(row)}${linesOf(row.path)?.items}`, room())}
                    </text>
                  </Show>
                  <Show when={linesOf(row.path)?.decisions}>
                    <text fg={context.theme.text.faint ?? context.theme.text.muted} wrapMode="none">
                      {fit(`${indent(row)}${linesOf(row.path)?.decisions}`, room())}
                    </text>
                  </Show>
                  <Show when={awaitingOf(row.path)}>
                    <text fg={context.theme.text.faint ?? context.theme.text.muted} wrapMode="none">
                      {fit(`${indent(row)}${awaitingOf(row.path)}`, room())}
                    </text>
                  </Show>
                </box>
              }
            >
              <box onMouseDown={() => toggle(row.path)}>
                <text fg={context.theme.text.formfield.selected} wrapMode="none">
                  {fit(`${base(row)}${marker(row)}${row.name}`, room())}
                </text>
              </box>
            </Show>
          )}
        </For>
      </box>
    </Show>
  )
}

// A canvas row's name: the path with its extension dropped, so `plan.md` reads
// `plan` and `research/notes.md` keeps the folder that tells it apart.
const label = canvasLabel

// One line, ellipsised at the width the card actually has. The host would clip
// mid-word with no hint that there is more; a trailing ellipsis says so.
function fit(text: string, width: number): string {
  const room = Math.max(1, width - 1)
  if (text.length <= room) return text
  return `${text.slice(0, Math.max(0, room - 1)).trimEnd()}…`
}

function Panel(props: { sessionID?: string; path: () => string }) {
  const context = usePlugin()

  // The host's panel API only offers `open(name, { presentation })`: there is
  // no toggle, so the presentation is remembered here and toggled by reopening
  // in place. Reopening the same name keeps the selected session and path.
  const [fullscreen, setFullscreen] = createSignal(false)
  // Both bindings read their action through a signal because the actions are
  // declared further down; the factory stays pure, it only dereferences.
  const [refreshFn, setRefreshFn] = createSignal<() => void>(() => () => undefined)
  const [toggleFn, setToggleFn] = createSignal<() => void>(() => () => undefined)
  // The panel's own keys live in a layer created here, inside the component,
  // exactly as tokenscope does it. A layer created in setup() is either
  // unreachable from the panel's input scope or, in global mode, swallows the
  // key in the prompt as well; this one lives and dies with the panel and is
  // reached only from the panel's scope.
  {
    const stop = context.keymap.layer(() => ({
      commands: [
        {
          title: "Close plan canvas",
          group: "Session",
          bind: "escape",
          run: () => context.ui.panel.close(),
        },
        {
          title: "Refresh plan canvas",
          group: "Session",
          bind: "r",
          run: () => refreshFn()(),
        },
        {
          title: "Toggle fullscreen",
          group: "Session",
          bind: "f",
          run: () => toggleFn()(),
        },
      ],
    }))
    if (typeof stop === "function") onCleanup(stop)
  }
  // markdown needs a SyntaxStyle, and an empty one renders every token
  // unstyled. The theme's own style is not reachable from a plugin
  // (generateSyntax needs an unexported NativeScene), so this rebuilds the
  // subset that matters for a prose canvas from the live theme tokens.
  const syntax = SyntaxStyle.fromTheme(markdownTheme(context.theme), context.renderer.nativeScene)
  onCleanup(() => syntax.destroy())
  // The panel draws its own diagrams: OpenCode's mermaid renderer only reaches
  // the views the host builds, never a plugin's <markdown>. The shared renderer
  // keeps a fence a fence: a mermaid one becomes a diagram, every other block
  // still comes back as a code block.
  //
  // The palette is read here, not in the renderer, because only the panel sees
  // the theme. It is read through a memo because this body runs once per panel:
  // a plain value would keep the colours of the theme that was active when the
  // panel opened, and a switch of theme would leave the diagrams behind.
  const diagrams = createMemo(() =>
    markdownBlockRenderer({
      label: context.theme.text.base,
      border: context.theme.text.muted,
      line: context.theme.markdown.link,
      accent: context.theme.markdown.heading,
    }),
  )
  const [content, setContent] = createSignal<string | null | undefined>(undefined)
  const [file, setFile] = createSignal("")
  const [error, setError] = createSignal("")
  // What the canvas waits on and what is left in it, read from the same text the
  // panel renders. The header has a full line to itself now, so the wait and the
  // counts can share it, joined; a canvas with no boxed work shows only the wait.
  const state = () =>
    [awaitingLine(content() ?? ""), statusLine(content() ?? "")].filter((line) => line !== "").join(" · ")
  let pending = 0

  const load = async (sessionID: string | undefined, path: string) => {
    const ticket = ++pending
    if (!sessionID) {
      setContent(undefined)
      return
    }
    try {
      const result = (await context.client.rpc(PlanCanvasRpc).read({ sessionID, path })) as
        | { sessionID: string; path: string; absolute: string; content: string | null }
        | undefined
      // A slow answer for a session the panel already left must not win.
      if (ticket !== pending) return
      setError("")
      setContent(result?.content ?? null)
      setFile(result?.absolute ?? "")
    } catch (cause) {
      // A failed read is not the same as a session without a canvas; showing
      // "no canvas" for a network or RPC error hides the real problem.
      if (ticket !== pending) return
      setError(cause instanceof Error ? cause.message : String(cause))
      setContent(null)
    }
  }

  // panel.sessionID and the selected path are reactive: switching sessions, or
  // picking another canvas in the sidebar, re-runs this without remounting.
  //
  // The reload runs from the render body. Every scheduling primitive available
  // here (createEffect, createTrackedEffect, onSettled) failed to fire for a
  // panel opened with a session already selected, which is exactly the open
  // path, so the load must not depend on them. Reading both inside the
  // component body tracks them; the guard keeps it to one load per selection.
  let loaded: string | undefined
  const sessionID = props.sessionID
  const path = props.path()
  const selection = `${sessionID ?? ""}\u0000${path}`
  if (selection !== loaded) {
    loaded = selection
    void load(sessionID, path)
  }

  // The `r` command, created above, reads its reloader through this signal.
  const refresh = () => void load(props.sessionID, props.path())
  setRefreshFn(() => refresh)

  // The `f` command, likewise. The host has no toggle, so the presentation is
  // flipped by reopening in place; a failed reopen leaves the flag untouched.
  const toggleFullscreen = () => {
    const next = !fullscreen()
    if (context.ui.panel.open(PANEL, { presentation: next ? "fullscreen" : "panel" })) setFullscreen(next)
  }
  setToggleFn(() => toggleFullscreen)

  // A poll of the canvas tree, not an fs.watch: it catches hand edits, editor
  // saves and tool writes alike, including a nested canvas appearing.
  // `changed` still fires first for plugin writes and this re-read costs one
  // file read. The root comes from the server (`config`), so a non-default root
  // is polled where the plugin actually writes; until it answers, the default.
  const dir = canvasDir(context, props.sessionID)
  if (dir) {
    const poll = pollCanvas(dir, refresh)
    onCleanup(() => poll.stop())
  }

  // Unsubscribers are kept by reference: the guide shows `data.on` returning a
  // function, but treating them as callable is safer than assuming a shape.
  const unsubscribers: Array<() => void> = []
  try {
    const stop = context.data.on("server.connected", refresh)
    if (typeof stop === "function") unsubscribers.push(stop)
    const rpc = context.client.rpc(PlanCanvasRpc)
    const off = rpc.events.on("changed", (event) => {
      if (event.data.sessionID === props.sessionID) refresh()
    })
    if (typeof off === "function") unsubscribers.push(off)
  } catch {
    // A missed refresh signal is not worth breaking the panel over.
  }
  onCleanup(() => {
    for (const stop of unsubscribers) {
      try {
        stop()
      } catch {
        // Already torn down.
      }
    }
  })

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0}>
      {/* One line: name, then the wait or the counts. The file location and the
          key hints live below it: in a half-page panel a long path, a wait and
          three hints on one row get clipped, so the row that must always be
          readable carries only what changes. */}
      <box flexDirection="row" flexShrink={0} gap={1} height={1} paddingLeft={2} paddingRight={2}>
        <text fg={context.theme.text.base}>{label(props.path())}</text>
        <Show when={state()}>
          <text fg={context.theme.text.muted}>{`· ${state()}`}</text>
        </Show>
      </box>
      <box
        flexDirection="row"
        flexShrink={0}
        justifyContent="space-between"
        height={1}
        paddingLeft={2}
        paddingRight={2}
        marginBottom={1}
      >
        <text fg={context.theme.text.faint ?? context.theme.text.muted} wrapMode="none">
          {file() ? file().replace(/^.*\/plan\//, "…/plan/") : ""}
        </text>
        {/* Each hint is its own box so only the hint reacts to a click;
            inventing a width for the text node would be a guess. */}
        <box flexDirection="row" gap={1} height={1} flexShrink={0}>
          <box onMouseDown={() => refresh()}>
            <text fg={context.theme.text.faint ?? context.theme.text.muted} wrapMode="none">
              r refresh
            </text>
          </box>
          <text fg={context.theme.text.faint ?? context.theme.text.muted} wrapMode="none">
            ·
          </text>
          <box onMouseDown={() => toggleFullscreen()}>
            <text fg={context.theme.text.faint ?? context.theme.text.muted} wrapMode="none">
              f fullscreen
            </text>
          </box>
          <text fg={context.theme.text.faint ?? context.theme.text.muted} wrapMode="none">
            ·
          </text>
          <box onMouseDown={() => context.ui.panel.close()}>
            <text fg={context.theme.text.faint ?? context.theme.text.muted} wrapMode="none">
              esc close
            </text>
          </box>
        </box>
      </box>
      <Show
        when={content() !== null && content() !== undefined}
        fallback={
          <box paddingLeft={2} paddingTop={1} flexDirection="column" gap={1}>
            <text fg={context.theme.text.muted}>
              {error()
                ? `Could not read the canvas: ${error()}`
                : props.sessionID
                  ? "No canvas for this session yet."
                  : "Open a session to see its plan."}
            </text>
            {error() ? null : <text fg={context.theme.text.muted}>Ask for a plan in Plan mode to create one.</text>}
          </box>
        }
      >
        <scrollbox flexGrow={1} contentOptions={{ minHeight: 0 }} verticalScrollbarOptions={{ visible: true }}>
          <box paddingLeft={2} paddingRight={2} paddingTop={1} paddingBottom={1}>
            <markdown
              content={content() ?? ""}
              fg={context.theme.markdown.text}
              syntaxStyle={syntax}
              renderBlock={diagrams()}
            />
          </box>
        </scrollbox>
      </Show>
    </box>
  )
}

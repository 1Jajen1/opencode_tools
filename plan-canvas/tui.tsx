// Plan canvas panel for the OpenCode TUI.
//
// Read-only by design: the plan is edited through the chat or the file itself,
// so the panel cannot diverge from what the model treats as authoritative.
//
// The panel reads through the plan-canvas RPC rather than the filesystem, so it
// keeps working against a remote server. It reloads when the panel switches
// sessions, when the server reports a canvas write, and when the server
// reconnects.

import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { SyntaxStyle } from "@opentui/core"
import { createSignal, onCleanup, Show } from "solid-js"
import { markdownTheme } from "./panel-theme"
import { PlanCanvasRpc } from "./rpc"

const PANEL = "plan-canvas.canvas"

export default Plugin.define({
  id: "plan-canvas.tui",
  setup(context) {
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

    context.ui.slot({
      append: "session.panel",
      render: (panel) => (
        <Show when={panel.name === PANEL}>
          <Panel sessionID={panel.sessionID} />
        </Show>
      ),
    })
  },
})

function Panel(props: { sessionID?: string }) {
  const context = usePlugin()
  // markdown needs a SyntaxStyle, and an empty one renders every token
  // unstyled. The theme's own style is not reachable from a plugin
  // (generateSyntax needs an unexported NativeScene), so this rebuilds the
  // subset that matters for a prose canvas from the live theme tokens.
  const syntax = SyntaxStyle.fromTheme(markdownTheme(context.theme), context.renderer.nativeScene)
  onCleanup(() => syntax.destroy())
  const [content, setContent] = createSignal<string | null | undefined>(undefined)
  const [file, setFile] = createSignal("")
  const [error, setError] = createSignal("")
  let pending = 0

  const load = async (sessionID: string | undefined) => {
    const ticket = ++pending
    if (!sessionID) {
      setContent(undefined)
      return
    }
    try {
      const result = (await context.client.rpc(PlanCanvasRpc).read({ sessionID })) as
        | { sessionID: string; path: string; content: string | null }
        | undefined
      // A slow answer for a session the panel already left must not win.
      if (ticket !== pending) return
      setError("")
      setContent(result?.content ?? null)
      setFile(result?.path ?? "")
    } catch (cause) {
      // A failed read is not the same as a session without a canvas; showing
      // "no canvas" for a network or RPC error hides the real problem.
      if (ticket !== pending) return
      setError(cause instanceof Error ? cause.message : String(cause))
      setContent(null)
    }
  }

  // panel.sessionID is reactive: switching sessions in the same panel re-runs
  // this without remounting.
  //
  // The reload runs from the render body. Every scheduling primitive available
  // here (createEffect, createTrackedEffect, onSettled) failed to fire for a
  // panel opened with a session already selected, which is exactly the open
  // path, so the load must not depend on them. Reading props.sessionID inside
  // the component body tracks it; the guard keeps it to one load per session.
  let loaded: string | undefined
  const sessionID = props.sessionID
  if (sessionID !== loaded) {
    loaded = sessionID
    void load(sessionID)
  }

  // Unsubscribers are kept by reference: the guide shows `data.on` returning a
  // function, but treating them as callable is safer than assuming a shape.
  const unsubscribers: Array<() => void> = []
  try {
    const stop = context.data.on("server.connected", () => void load(props.sessionID))
    if (typeof stop === "function") unsubscribers.push(stop)
    const rpc = context.client.rpc(PlanCanvasRpc)
    const off = rpc.events.on("changed", (event) => {
      if (event.data.sessionID === props.sessionID) void load(props.sessionID)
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
      <box flexDirection="row" flexShrink={0} paddingLeft={1} paddingRight={1} gap={1}>
        <text fg={context.theme.text.base}>plan canvas</text>
        <text fg={context.theme.text.muted}>{file() ? file().replace(/^.*\/plan\//, "…/plan/") : ""}</text>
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
            <markdown content={content() ?? ""} fg={context.theme.markdown.text} syntaxStyle={syntax} />
          </box>
        </scrollbox>
      </Show>
    </box>
  )
}

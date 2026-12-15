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
import { createEffect, createSignal, onCleanup, Show } from "solid-js"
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
  const [content, setContent] = createSignal<string | null | undefined>(undefined)
  const [file, setFile] = createSignal("")
  let pending = 0

  const load = async (sessionID: string | undefined) => {
    const ticket = ++pending
    if (!sessionID) {
      setContent(undefined)
      return
    }
    try {
      const result = await context.client.rpc(PlanCanvasRpc).read({ sessionID })
      // A slow answer for a session the panel already left must not win.
      if (ticket !== pending) return
      setContent(result?.content ?? null)
      setFile(result?.path ?? "")
    } catch {
      if (ticket === pending) setContent(null)
    }
  }

  // panel.sessionID is reactive: switching sessions in the same panel re-runs
  // this without remounting.
  createEffect(() => void load(props.sessionID))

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
              {props.sessionID ? "No canvas for this session yet." : "Open a session to see its plan."}
            </text>
            <text fg={context.theme.text.muted}>Ask for a plan in Plan mode to create one.</text>
          </box>
        }
      >
        <scrollbox flexGrow={1} contentOptions={{ minHeight: 0 }} verticalScrollbarOptions={{ visible: true }}>
          <box paddingLeft={2} paddingRight={2} paddingTop={1} paddingBottom={1}>
            <markdown content={content() ?? ""} fg={context.theme.markdown.text} />
          </box>
        </scrollbox>
      </Show>
    </box>
  )
}

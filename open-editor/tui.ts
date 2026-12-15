// Open the session's directory in an external editor.
//
// The CLI has no built-in "open this repo somewhere else" command: prompt.editor
// edits the composer text, session.export dumps the transcript, and ACP hands the
// whole agent to the editor instead of just launching it. This registers a
// palette/slash/keybind command that spawns the editor detached, so the TUI keeps
// running and nothing the editor prints lands in the session.
//
// Options (all optional):
//   editor   command to run, default $VISUAL, then $EDITOR, then "code"
//   args     extra arguments placed before the directory, default []
//   bind     keybind for the command, default none

import { Plugin } from "@opencode/plugin/tui"
import { spawn } from "node:child_process"

type Options = { editor?: string; args?: string[]; bind?: string }

// Spawn without a shell: the directory may contain spaces or metacharacters.
// The TUI part does not run in Bun, so this stays on node:child_process.
function open(editor: string, args: string[], cwd: string) {
  const child = spawn(editor, [...args, cwd], {
    cwd,
    stdio: "ignore",
    detached: true,
  })
  // The editor is the user's, not ours: do not tie its lifetime to the TUI.
  child.unref()
  return child
}

export default Plugin.define({
  id: "open-editor.tui",
  setup(context) {
    const options = (context.options ?? {}) as Options
    const args = Array.isArray(options.args) ? options.args : []
    const editor = options.editor || process.env.VISUAL || process.env.EDITOR || "code"

    // A location has a `directory`; the fallback is defensive since the guide
    // never shows the shape of `default()`'s return value.
    const directory = () => {
      const location = context.location ?? context.data.location.default()
      return typeof location === "string" ? location : location.directory
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "open-editor.open",
          title: "Open directory in editor",
          description: `Launch ${editor} on the session's directory`,
          group: "Tools",
          bind: options.bind,
          palette: true,
          slash: { name: "editor-open" },
          run: async () => {
            const cwd = directory()
            try {
              open(editor, args, cwd)
              context.ui.toast.show({ message: `${editor} ${cwd}`, variant: "info" })
            } catch (error) {
              context.ui.toast.show({
                message: `Could not launch ${editor}: ${error instanceof Error ? error.message : String(error)}`,
                variant: "error",
              })
            }
          },
        },
      ],
    }))
  },
})

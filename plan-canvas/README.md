# Plan canvas (OpenCode plugin)

Gives the built-in `plan` agent a durable canvas at
`~/.opencode/plan/<session-id>/canvas.md`. The plugin re-reads it before every
model call and injects a compact view (goal, next move, open items, recent
decisions), so a long plan survives compaction and carries into the build agent.

OpenCode's built-in `opencode.plan` plugin already confines the plan agent's
edits to `~/.opencode/plan` and re-adds its Plan mode reminder after
compaction. What it does not do is keep the plan itself off the conversation:
its reminder tells the model not to create plan files unless asked, so the plan
stays in history and compaction eventually summarizes it away. This plugin
supplies the missing piece and treats its own injected text as that request.

## Install

The plugin is discovered from the global config directory, so only a symlink is
needed:

```sh
ln -s ~/workspace/lab/tools/opencode-plan-canvas ~/.config/opencode/plugins/plan-canvas
```

No `opencode.jsonc` entry is required: the directory is discovered as a
plugin package (`index.ts`) and its TUI part (`tui.tsx`) loads in the terminal.
To pass options, list the plugin explicitly instead:

```jsonc
{
  "plugins": [
    {
      "package": "./plugins/plan-canvas",
      "options": { "carry": true, "maxBytes": 8000 }
    }
  ]
}
```

| Option     | Default            | Meaning                                                        |
| ---------- | ------------------ | -------------------------------------------------------------- |
| `root`     | `~/.opencode/plan` | Canvas directory; must stay inside the plan agent's edit rule. |
| `maxBytes` | `8000`             | Cap for the injected block; longer canvases are truncated.     |
| `carry`    | `true`             | Also inject for build and other agents when a canvas exists.   |

## Panel

Press `<leader>p` inside a session, or run `/canvas`, to toggle a read-only panel
showing that session's canvas. The panel is keyboard-scrollable and follows
session switches. It is read-only on purpose: change the plan through the chat,
or edit the file directly.

The leader defaults to `ctrl+x`, so the chord is `ctrl+x`, then `p` — two
separate presses, not `ctrl+x+p` at once. Plugin bindings live in the plugin's
own keymap layer, not in `cli.json`'s static keybind table, so rebinding means
either using the leader you prefer:

```json
{
  "keybinds": { "leader": "ctrl+space" },
  "leader": { "timeout": 2000 }
}
```

or changing the `bind` in `tui.tsx` to a single key such as `alt+p`.

## Lifecycle

- A canvas is created only when the Plan agent needs one.
- It is deleted with its session (`session.deleted`).
- Archived sessions and forked sessions keep or start without one; a fork has
  no canvas until the plan agent writes one.
- Orphaned directories from sessions deleted while the server was down are not
  swept; remove them by hand.

## RPC

The panel reads through a small RPC contract (`rpc.ts`) instead of the
filesystem, so it works against a remote server.

- `read({ sessionID })` returns `{ sessionID, path, content }`, with `content`
  null when there is no canvas.
- `changed` fires after the model writes a canvas.

Called through the CLI (note the `input` wrapper):

```sh
opencode api post /api/rpc/plan-canvas/read --data '{"input":{"sessionID":"ses_…"}}'
```

## Canvas format

The model creates and maintains the file with its normal `write`/`edit` tools.
Only these sections are injected; the rest of the file stays on disk.

```md
# Plan canvas
## Goal
## Next move
## Items
- [ ] i1 · concrete task
- [x] i2 · finished task
## Decisions
- d1 · decision and why
```

## Verify

```sh
# start a plan session, then check the model was told to create the canvas
opencode run --agent plan "Plan: ..."
ls ~/.opencode/plan
```

Plugin errors never fail a model call; they are logged to the OpenCode server
log with a `[plan-canvas]` prefix.

# Plan canvas (OpenCode plugin)

Gives the built-in `plan` agent a durable canvas at
`~/.opencode/plan/<session-id>/plan.md`. The plugin re-reads it before every
model call and injects a compact view (goal, next move, open items, recent
decisions), so a long plan survives compaction and carries into the build agent.

The directory is the session's canvas tree, not a single file: the store accepts
any canvas named by any relative path, several levels deep
(`<session-id>/research/notes.md`), and the sidebar lists whatever the session
holds. `plan.md` is this plugin's own name, not a rule of the store — see
[canvas-kit](../canvas-kit/README.md).

OpenCode's built-in `opencode.plan` plugin already confines the plan agent's
edits to `~/.opencode/plan` and re-adds its Plan mode reminder after
compaction. What it does not do is keep the plan itself off the conversation:
its reminder tells the model not to create plan files unless asked, so the plan
stays in history and compaction eventually summarizes it away. This plugin
supplies the missing piece and treats its own injected text as that request.

## Install

Clone the repo somewhere stable, then link the `plan-canvas` directory into the
global plugin directory. On Linux and macOS:

```sh
git clone git@github.com:1Jajen1/opencode_tools.git ~/workspace/opencode_tools
ln -s ~/workspace/opencode_tools/plan-canvas ~/.config/opencode/plugins/plan-canvas
```

On Windows a symlink needs Developer Mode or an admin shell, so use a directory
junction instead (a normal user can create one):

```powershell
git clone git@github.com:1Jajen1/opencode_tools.git $HOME\opencode_tools
cmd /c mklink /J "%USERPROFILE%\.config\opencode\plugins\plan-canvas" "%USERPROFILE%\opencode_tools\plan-canvas"
```

If linking is awkward, skip it: point the config at the directory directly and
nothing else changes. Relative paths resolve from the config file, and the
directory form lets you pass options:

```jsonc
{
  "plugins": [
    {
      "package": "~/opencode_tools/plan-canvas",
      "options": { "carry": true, "maxBytes": 8000 }
    }
  ]
}
```

Without an explicit entry the directory is discovered as a plugin package
(`index.ts`) and its TUI part (`tui.tsx`) loads in the terminal.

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
| `nudge`    | `{}`               | Per-agent nudges; an agent missing from the map is never nudged. |

`nudge` maps an agent id to the work it owns on the canvas:

```jsonc
"options": { "nudge": { "plan": ["decisions"], "build": ["items"] } }
```

`decisions` means "nudge while a decision is still open", `items` means "nudge
while an item is still open". Agents not listed — subagents included — are never
nudged, and the default of an empty map means the plugin only ever injects. See
[Nudges](#nudges).

## Panel and sidebar

Press `<leader>p` inside a session, or run `/canvas`, to toggle a read-only panel
showing a canvas. The panel is keyboard-scrollable and follows session switches.
It is read-only on purpose: change the plan through the chat, or edit the file
directly.

The sidebar lists the current session's canvases under a `Canvas` header, one
row per canvas (`plan`, `research/notes`), and draws nothing at all when the
session has none — no header titles an empty list. Click a row to open that
canvas in the panel. A canvas whose file is only headings is not listed, which in
practice means a hand-written one — `plan_edit` always seeds a canvas with
content. Nothing is drawn in the footer, and a hidden sidebar shows nothing; the
list is the only passive signal.

Every row carries a second, indented line with what is left: `1/3 done`,
`1 deferred`, `2 decisions open`. It counts every boxed bullet, addressed or
not, so a hand-written canvas reads the same as one the writer maintained; a
canvas with no boxed work gets no second line. The panel's header shows the same
line for the canvas it has open.

A canvas that handed the turn back to the user (an `await`) is marked `?` instead
of `●`, and its second line says what it waits for (`waiting on you: reply with
the trigger choice`) rather than its counts. That marker is the only place the
waiting state shows, so it needs the sidebar visible.

Both surfaces read through one summary (`canvas-kit/summary.ts`), so they cannot
disagree, and only one of them polls the session's directory.

They refresh themselves: while either is visible the plugin polls the canvas tree
every half second, so a hand edit, a nested canvas appearing or an editor save
shows up without reopening. The plugin's own writes refresh instantly through the
`changed` event. `r` re-reads the panel on demand — useful when the server
connection dropped, or before the `config` answer arrives for a non-default root.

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

## Diagrams

A ```mermaid fence in the canvas is drawn as a diagram in the panel: the
`mermaid` plugin registers a code-block renderer with the host, and that covers
every markdown renderable, so this plugin needs no rendering code of its own.
Plain mermaid only; a fence the engine rejects falls back to a code block.

The injected view never carries the diagram source — the model wrote it, and a
fence is bigger than the view it sits in. Each fence becomes one
`- diagram: graph TD` line, and the coverage line counts what was left out, so a
view with diagrams never reads as one without them.

## Lifecycle

- A canvas is created only when the Plan agent needs one.
- It is deleted with its session (`session.deleted`).
- Archived sessions and forked sessions keep or start without one; a fork has
  no canvas until the plan agent writes one.
- Directories left behind by sessions deleted while the server was down are
  swept once at server start (`plan-canvas/sweep.ts`): a directory is removed
  only after the session lookup says the session is gone, and a lookup that fails
  keeps it. A name that could not be a session id is never touched.

## Writing the canvas

The model maintains the file with the `plan_edit` tool rather than `write`/`edit`:

```
plan_edit { edits: [{ op: "add_item", text: "wire the retry" }] }
plan_edit { edits: [{ op: "set_item", id: "i3", done: true }] }
```

Ops are `set_title`, `set_goal`, `set_next`, `add_item`, `set_item`,
`remove_item`, `decide`, `set_decision`, `remove_decision`, `await`. IDs are
assigned when omitted (`i4`, `d2`), and writes are serialized per session, so
two calls in one turn cannot lose each other's update. There is no read op on
purpose: the injected view is already the read path, so a read tool would only
pay for the same bytes twice.

The file is the only source of truth: an id is parsed from the bullet's leading
token each time, and a bullet without one cannot be addressed at all. A
hand-written `- [ ] wire the retry` is invisible to `set_item`, and the error
says so along with the ids that do exist — re-add the task with `plan_edit`, or
put the id in by hand. The injected view states the format as a requirement.

Items and decisions have the same three states. `set_item` and `set_decision`
take `done: true` for finished work and `deferred: true` to park it:

```
plan_edit { edits: [{ op: "set_item", id: "i2", deferred: true }] }
plan_edit { edits: [{ op: "set_decision", id: "d1", done: true }] }
```

`done` is optional: `deferred: true` alone parks a bullet without restating that
it is not done. Deferral wins if both are given.

A deferred bullet stays visible in the plan but counts as neither open nor done,
so a parked plan stops looking unfinished. Use it for work the user explicitly
sets aside; `done` would claim work that never happened. Work that turned out to
be wrong is removed instead — `remove_item` / `remove_decision` — because
deferring it would keep it parked in the view forever.

Decisions are open until they are made: `decide` records the question, and
`set_decision` marks the choice. That is what gives the plan agent something
unfinished to look at — open decisions are to the plan agent what open items are
to build.

## Awaiting

`await` records that the turn belongs to the user — a question or an action, not
only "please decide":

```
plan_edit { edits: [{ op: "await", text: "reply with the trigger choice" }] }
```

The section is optional and above the work in the injected view. Any `plan_edit`
that is not an `await` clears it, and a second `await` replaces the first, so
resuming work ends the wait without a separate op.

The injected block tells the model to write one when it cannot continue without
you, and to keep working when it can. That line only appears for agents the
`nudge` option covers, since it is otherwise an instruction with nothing to
silence.

## Nudges

With `nudge` configured, an idle session gets one synthetic message when the
agent's own work is still open, so a model that stops mid-plan can be asked to
continue. The message is not inferred from the reply: the model declares a wait
with `await`, and that is the only thing besides an empty canvas that silences
it.

Rails, so a nudge never turns into nagging:

- one per agent kind per session at a time: a mapped agent is nudged about the
  work its map names (`plan` about open decisions, `build` about open items);
- an agent the map does not name is still nudged about open **items** when
  `carry` puts the canvas in its prompt, so a carried canvas does not quietly go
  stale on a build session with no `nudge` entry;
- the session must have been idle for 45 s on its own, not merely have finished
  a long turn;
- at most two nudges for an unchanged canvas, and a cancel (`esc`) or a new turn
  resets that;
- a turn that ends with work still open but leaves the canvas byte-identical is
  counted, and the nudge names it from the second such turn on ("the canvas has
  not changed in the last N turns"). The count resets on any canvas write, and a
  stale canvas is also logged server-side.

Leave `nudge` out entirely and the plugin never nudges a mapped agent; only the
`carry` case above still gets one.

## Migration

Canvases written before decisions had states use a plain bullet
(`- \`d1\` — choice`). Those parse as settled, which is what they were, and the
view reports them as decided. The writer only advances past boxed ids, so the
next `decide` on such a canvas can reuse an id that a box-less bullet already
has; re-box the old bullets once and ids stay unique.

A bullet written by hand without an id is unaddressable; `set_item` says so,
lists the ids that exist and how to fix the line. The injected view states the
format as a requirement rather than a convention.

Editing the file by hand still works. The view parses by heading prefix and the
writer rewrites headings to their canonical names on the next edit.

## RPC

The panel reads through a small RPC contract (`rpc.ts`) instead of the
filesystem, so it works against a remote server.

- `read({ sessionID, path })` returns `{ sessionID, path, absolute, content }`,
  with `content` null when there is no canvas.
- `list({ sessionID })` returns every canvas the session holds, as relative
  paths.
- `config({})` returns `{ root, maxBytes, nudge }`, so the TUI part polls the
  root the server actually resolved (a configured `root` is expanded there, not
  in the TUI). The TUI asks once and falls back to the default root until the
  answer lands.
- `changed` fires after the model writes a canvas.

Called through the CLI (note the `input` wrapper):

```sh
opencode api post /api/rpc/plan-canvas/read --data '{"input":{"sessionID":"ses_…","path":"plan.md"}}'
```

## Canvas format

The model creates and maintains the file with its normal `write`/`edit` tools.
Only these sections are injected; the rest of the file stays on disk.

When the view leaves anything out — more than 20 open items, more than the 3
newest settled decisions (open decisions are always listed in full), a shortened
goal or next move, or a block that hits `maxBytes` — a `Partial view — …` line
above the sections names what is missing and points at the file. A canvas that
fits gets no such line, so a short view never reads as a complete one. Every cut
is truncated with the same "read the file for the rest" phrase.

```md
# Plan canvas
## Title
a few words naming the plan, shown in the sidebar
## Goal
## Next move
## Items
- [ ] `i1` — concrete task
- [x] `i2` — finished task
## Decisions
- [ ] `d1` — question still open
- [x] `d2` — decision and why
## Awaiting
- waiting on: reply with the trigger choice
```

`Awaiting` only exists while something is being waited on; the writer drops the
heading on the next edit that resumes work.

`Title` is what the sidebar card shows: `● <title>`, cut with an ellipsis when it
does not fit. `set_title` caps it at one line and 48 characters at a word
boundary, and an empty `set_title` drops the section again, so the card falls
back to the goal. Canvases written before the section existed have no title and
need no migration: their card shows the goal instead. The injected view restates
the title so a model that rewrites the goal also notices a title that no longer
fits.

## Verify

```sh
pnpm install
pnpm check              # typecheck + tests
pnpm typecheck          # tsc --strict over every plugin in this repo
pnpm test               # view logic and panel rendering
```

The plugin directories themselves stay dependency-free: OpenCode loads their
source directly, and the root `package.json` only exists to type-check and test
them against real `@opencode/plugin` types. The one shared module,
`canvas-kit/`, is next to the plugins for the same reason: a plugin directory
cannot import a sibling of its own `tui.tsx` (the host takes that file's imports
as the plugin's exports), so shared UI is imported from outside instead —
`../canvas-kit/…` resolves at the symlink's target, which is this repository.

`test/view.test.ts` covers what the injected block shows and what it admits to
omitting, including the one-line stub left where a mermaid fence was, and that an
open decision is listed once and the recap holds only the newest settled ones.
`test/writer.test.ts` pins decision states, the `Awaiting` round trip, removal
and the error an unaddressable bullet produces.
`test/policy.test.ts` covers which agent is nudged about what, the carried agent
that is not in the map, and the default of no nudge. `test/watch.test.ts` covers
the change detection behind the sidebar card and the panel. `test/summary.test.ts`
pins the card's visibility rule, its one line, its status line and its awaiting
line;
`test/summary-store.test.ts` covers the shared store (one read and one poll for
any number of subscribers, the poll ending with the last release, and one canvas
kind never leaking into another). `test/sweep.test.ts` covers the startup sweep:
only a confirmed-gone session is removed, a failed lookup keeps the directory, and
a non-session name is never touched. `test/tool-contract.test.ts` checks that the
`plan_edit` schema and the writer's ops match in both directions.
`test/panel.test.ts` renders the panel's markdown through a headless renderer and
fails if it comes out as flat text, which is what an empty `SyntaxStyle`
produces; it also pins that a mermaid fence reaches the host's code-block
renderer with its source intact.

```sh
# start a plan session, then check the model was told to create the canvas
opencode run --agent plan "Plan: ..."
ls ~/.opencode/plan
```

Plugin errors never fail a model call; they are logged to the OpenCode server
log with a `[plan-canvas]` prefix. A canvas whose view had to be cut is logged
too, so a report of a truncated canvas can be checked against the file's size
instead of the model's prose.

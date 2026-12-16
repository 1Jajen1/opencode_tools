# canvas-kit

The parts of a canvas plugin that are the same for every canvas kind: a summary
store that knows whether a session has a canvas and what its one-line summary
is, plus the change poll it runs on.

`plan-canvas` is the first consumer. A future `analysis-canvas` imports the same
files instead of copying them, so the two plugins cannot drift in what they show
or how they refresh.

## Why a separate directory

OpenCode loads each plugin directory's `tui.tsx` as its TUI part, and the host
takes that file's imports as the plugin's own exports, so a plugin cannot import
a sibling module inside its own directory (see `mermaid/tui.tsx`). Importing
*out* of the plugin directory is fine: the plugin directories are symlinked into
`~/.config/opencode/plugins`, and `../canvas-kit/…` resolves at the symlink's
target, which is this repository.

## What lives here

| File         | Purpose                                                              |
| ------------ | -------------------------------------------------------------------- |
| `summary.ts` | Refcounted per-session canvas summary: reads once, polls while shown. |
| `watch.ts`   | The change poll both surfaces rely on.                               |

## Widgets stay in the plugin

Logic lives here; widgets do not. A card component rendered from this directory
reached the frame but never updated: the store's values arrived correctly, and
the same drawing inlined in `plan-canvas/tui.tsx` rendered and refreshed. So each
plugin keeps its own small card and panel body in its `tui.tsx`, and this
directory holds only plain modules.

`summary.ts` also has no imports from `solid-js` on purpose. The host gives
plugins one Solid copy; resolving a second one from this repository's
`node_modules` would make the store's signals invisible to the TUI. Subscribers
own their signals and pass setters in (`sink`), so the store holds nothing
reactive and is directly testable with `node --test`.

Everything here is otherwise dependency-free.

## The summary store

A session holds a tree of canvases under `<root>/<sessionID>/`: any number of
files at any depth, each addressed by its path relative to that directory. The
store imposes no naming rule — a plugin names its own canvases. The store
answers the session's canvas list (each canvas' path and one-line summary) and
it is the only place that polls the disk:

```ts
const summary = canvasSummary({
  plugin: "plan-canvas",      // canvas kinds must not share an entry
  sessionID: props.sessionID,
  dir: canvasDir(props.sessionID),
  list: (id) => listCanvases(context, id),
  read: (id, path) => readCanvas(context, id, path),
  summarize: (path, md) => (hasContent(md) ? summaryLine(md) : ""),
  sink: { setCanvases },
})
onCleanup(summary.release)
```

- The first subscriber for a session lists once and starts the poll.
- The poll walks the tree, so a nested canvas appearing or disappearing is a
  change. `listCanvases` walks the same tree, so the list and the change
  detection cannot disagree.
- A canvas whose `summarize` returns `""` is hidden, which is how a file that is
  only headings stays out of the sidebar.
- The last subscriber to leave stops the poll, so a TUI with no sidebar and no
  panel open does no polling at all.
- `pushSummary` hands in a value the plugin already read (from `changed` or
  `server.connected`); it never creates an entry for a session nobody shows.

## Adding another canvas kind

An `analysis-canvas` needs its own server part and a `tui.tsx` that:

1. defines the RPC (`read({ sessionID, path })`, `list({ sessionID })` plus a
   `changed` event);
2. takes a summary from `canvasSummary` with its own `plugin` id and draws its
   own list in that file, rendered only while it has rows;
3. claims `sidebar.content` and `session.panel`.

Nothing in `canvas-kit` learns about the new kind: the store is keyed by plugin
and the drawing belongs to the plugin. The store accepts any path; whether a
kind fixes its own name (as `plan-canvas` does with `plan.md`) or lets the model
choose is the plugin's decision.

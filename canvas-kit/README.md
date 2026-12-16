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
| `diagram.ts` | Roles, runs and the character grid the canvas's own renderers use.  |
| `mermaid.ts` | Mermaid fences → diagram runs, for a panel's own `<markdown>`.        |
| `mermaid-extra.ts` | Gantt, git graph and timeline: the types the engine lacks.     |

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

## Diagrams

`mermaid.ts` is the one exception to "dependency-free": it wraps
`beautiful-mermaid`'s ASCII engine, so `canvas-kit` needs that package
installed. The root `node_modules/beautiful-mermaid` is a link to the copy in
`mermaid/`, so the two cannot drift.

OpenCode does not hand a plugin's markdown a code-block renderer, even though its
own views draw mermaid fences through the language registry. So a panel that
wants diagrams must pass one, and that renderer is the plugin's own: the
`mermaid` plugin no longer registers `mermaid` on the host, which leaves chat to
OpenCode's native renderer. A fence the engine cannot read, and a fence still
streaming in, fall back to the default code block; every non-mermaid block does
too.

A panel builds the renderer from the colours of the live theme and passes it to
its own `<markdown>`:

```tsx
const diagrams = createMemo(() =>
  markdownBlockRenderer({
    label: context.theme.text.base,
    border: context.theme.text.muted,
    line: context.theme.markdown.link,
    accent: context.theme.markdown.heading,
  }),
)

<markdown content={md()} syntaxStyle={syntax} renderBlock={diagrams()} />
```

The palette is read through a memo because a panel's body runs once: a plain
value would keep the colours of the theme that was active when the panel opened.

- **Colour** follows the engine's own account of each cell. Labels take `label`.
  Box borders, junctions and a chart's axis and grid take `border`. Edges and
  arrowheads take `line`. A chart's data series take `accent`.
- **Two faults in the engine's own colouring are corrected here.** Inside a
  node it files `+ - | . ' :` under a structural role, so `a+b` would come back
  striped; in Unicode mode those runs are returned to the label colour. It also
  files a chart's grid dots with the edges, so they are moved to `border`.
- **A diagram wider than the panel scrolls inside itself.** The panel's own
  scroller only moves up and down, so each diagram gets a box that pans when
  dragged, the same arrangement the host uses for its own diagrams.
- **Spacing** defaults to `padding-x: 3`, `padding-y: 3` and `box-padding: 0`,
  which draws three-row boxes like the native renderer. Two rows between nodes
  is too tight: an edge label is then written over the border of the node it
  leaves. A fence's frontmatter overrides every default.

### The types the engine lacks

Gantt, git graph and timeline have no renderer in `beautiful-mermaid`, so
`mermaid-extra.ts` draws them. All three are lane-and-time diagrams: a row per
task, commit or period, which lays out on the same character grid and takes the
same palette. Direction (`gitGraph TB`, `timeline TD`) is accepted and drawn top
to bottom either way.

- **Gantt**: `title`, `dateFormat`, `axisFormat`, `section`, and
  `label : [tag,] [id,] start, end` tasks. Start may be `after <id>`; end is a
  duration in `ms|s|m|h|d|w` or a date. Bars take the accent colour, `done` tasks
  the muted one, `crit` tasks the edge one, and a milestone is a diamond.
- **Git graph**: `commit`, `branch` (which checks the branch out, as mermaid
  does), `checkout`/`switch` and `merge`, with `id`, `msg`, `tag` and `order`.
  Lanes follow the built-in's rule: `main`, then unordered branches in creation
  order, then ordered ones by that order. A branch with no commit and no merge
  keeps no lane.
- **Timeline**: `title`, `section`, periods, and events after a `: `, continued
  with a leading `:`.

Frontmatter options tune the engine's types only; these three ignore them. A
source they cannot read, and a type nobody draws (`pie`, `mindmap`, `journey`),
returns nothing, and the fence falls back to its source.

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

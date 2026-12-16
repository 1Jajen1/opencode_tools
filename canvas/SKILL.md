---
name: Canvas
description: Write findings, reports, comparisons, or diagrams as a browsable markdown canvas instead of a long chat reply. Use whenever the answer will run past a few paragraphs, will be re-read later, or needs a diagram, table, or side-by-side comparison - and whenever the user asks to save, keep, or show findings somewhere. Works for any agent, not just planning. Do not use for answers that fit in a short chat reply, and never write `plan.md`, which the plan agent owns.
---

# Canvas

A canvas is an ordinary markdown file in the session's canvas directory. The
TUI lists every canvas in the session's sidebar under **Canvas** and opens one
in a read-only panel with `<leader>p` or `/canvas`. The panel renders markdown
and draws ` ```mermaid ` fences as diagrams itself; chat draws them through
OpenCode's own renderer, possibly with a different style.

Nothing about it is a special format: create and edit the files with your normal
write/edit tools. The only thing that makes a file a canvas is living in the
session's canvas directory.

## When to reach for one

A canvas is worth writing when the answer is bigger than the chat turn it would
sit in. Concretely, when any of these holds:

- The findings run past a few paragraphs, or the reply would be a wall of text.
- The user will want it again later - a comparison, an audit, a survey of the
  codebase, a set of options with trade-offs.
- A diagram, table, or side-by-side layout carries the point better than prose.
- The work is the same forked or continued later and the context needs to
  survive compaction.

Skip it otherwise. A direct answer to a direct question belongs in chat; moving
it into a file makes the user click through to read one paragraph. The test is
whether the user would act on the reply right here or come back to it. A short
reply is not a failure to use a canvas.

When the user asks for it - "save that", "write it up", "put it somewhere I can
keep" - always use one, even for modest content.

## Where it goes

The session's canvas directory is `~/.opencode/plan/<session-id>/`. The session
id is in `$OPENCODE_SESSION_ID`:

```sh
dir="$HOME/.opencode/plan/$OPENCODE_SESSION_ID"
mkdir -p "$dir"
```

Then write `$dir/<topic>.md`. Name the canvas after its subject, not the
session or the agent: `cache-strategy-comparison.md`, not `findings.md` or
`report-final-v2.md`. A topic that splits into parts gets a folder -
`findings/retry-logic.md`, `findings/token-refresh.md` - and the sidebar shows
the path, so a folder keeps related canvases together.

If `$OPENCODE_SESSION_ID` is empty (older shells), find the newest session
directory that is not already carrying the plan: `ls -t ~/.opencode/plan | head`.
Prefer the env var; guessing picks the wrong directory once two sessions run.

Never write or edit `plan.md`. It belongs to the plan agent's `plan_edit`
tool, and its sections and bullet ids are maintained by a writer that your
edits would desynchronize. If a plan canvas exists, treat it as input.

## What goes in it

Open with an `# H1` naming the subject, then a sentence saying what the canvas
answers - that first line is the summary the sidebar shows, so it should stand
on its own out of context.

After that, structure follows the findings rather than a template. Comparisons
become a table; flows and dependencies become a mermaid diagram; a survey
becomes one `##` section per area. Keep it tight: a canvas is read on screen,
so short paragraphs, tables instead of bulleted prose, and diagrams for anything
with three or more moving parts.

Mermaid is plain mermaid - no styling directives, no HTML labels. The panel
draws flowcharts, sequence, state, class, ER, xychart, gantt, git graph and
timeline fences; anything else falls back to showing raw source, which is worse
than the table you would have written. Frontmatter lines such as `padding-x: 2`
or `ascii: true` tune the types drawn by the engine.

```mermaid
graph LR
  A[request] --> B{cache hit?}
  B -- yes --> C[serve]
  B -- no --> D[fetch upstream]
```

## Reporting back

Tell the user where it is in one line - "wrote `cache-comparison` with the
table and a diagram; sidebar has it" - and give the conclusion in chat. They
should not have to open the canvas to learn your answer; the canvas is where
the detail and the evidence live, not where the point is hidden.

Keep the file updated as findings change during a long task. A canvas that goes
stale is worse than one never written, because the user trusts it.

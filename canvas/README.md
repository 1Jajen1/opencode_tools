# canvas skill

A global OpenCode skill that tells agents when and how to write findings as a
canvas — a markdown file in the session's canvas directory that the TUI lists in
the sidebar and opens in a panel (diagrams included) — instead of dumping them
into a long chat reply.

The skill itself is [`SKILL.md`](SKILL.md). OpenCode discovers skills by
directory, so this directory *is* the skill: the directory name becomes the
skill ID (`canvas`), and only `SKILL.md` is read.

## Install

Skills are keyed by ID and must live at the source root as `<id>/SKILL.md`, so
link the directory under its own name rather than linking `SKILL.md`:

```sh
ln -s ~/workspace/opencode_tools/canvas ~/.config/opencode/skills/canvas
```

`~/.config/opencode/skills/canvas/SKILL.md` then resolves through the symlink,
the skill ID is `canvas`, and edits in this repo apply live (config and skills
reload on save; `/reload` forces it).

On Windows, use a directory junction as the plugins do:

```powershell
cmd /c mklink /J "%USERPROFILE%\.config\opencode\skills\canvas" "%USERPROFILE%\opencode_tools\canvas"
```

## Why a skill and not AGENTS.md

AGENTS.md is paid for in every prompt of every session. A skill costs one line —
its `description` — until the model decides the task fits, and only then loads
the body. Findings are an occasional job, so the always-on cost is the wrong
trade.

## What it does not do

No write tool. Canvases are ordinary markdown files, so `write`/`edit` are
sufficient; the store already lists any file under the session's directory. The
skill exists to make agents aware of the directory and the convention
(`<topic>.md`, never `plan.md`), not to add tooling.

The only thing a canvas must not do is edit `plan.md`, which belongs to the plan
agent and its `plan_edit` writer.

## Evals

`evals/evals.json` holds four prompts used to check the skill: a comparison, a
codebase walkthrough, a one-paragraph question (must *not* produce a canvas), and
an explicit "let me keep that" request. The run that produced the current
`SKILL.md` scored 100% on its assertions versus 54% without the skill; the useful
result was that the baseline, asked to explain plugins, wrote its findings into
`plan.md` because it knew no other canvas existed.

The eval workspace (`skill-creator` layout: `eval-N/<config>/outputs/`,
`grading.json`, `benchmark.json`, `review.html`) is generated output and stays
outside this repo.

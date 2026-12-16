// Mermaid fences, rendered as diagrams by whichever surface draws them.
//
// OpenCode's own mermaid renderer only reaches the views it builds itself: the
// message text, the side-question dialog and the storybook. A plugin's own
// <markdown> gets no renderer unless the plugin passes one, so the plan-canvas
// panel passes this. The engine is beautiful-mermaid's ASCII one: flowcharts,
// state, sequence, class, ER and xychart draw as box-drawing text. Anything the
// engine cannot read, and a fence still streaming in, fall back to the default
// code block.
//
// The plugin entry used to register this on the host, which made it compete with
// OpenCode's native renderer for every `mermaid` fence, chat included. It now
// belongs to the panel only, so chat keeps the native diagrams.
//
// This lives beside canvas-kit rather than inside a plugin directory because the
// host takes a plugin entry file's imports as the plugin's own exports: a plugin
// cannot import a sibling module from its own directory, but it can import out
// of it (see canvas-kit/README.md). Plain modules only: no plugin API, no
// Solid, so a test can call it directly.

import { createMarkdownCodeBlockRenderer, parseColor, ScrollBoxRenderable, StyledText, TextRenderable } from "@opentui/core"
import type { ColorInput, MarkdownCodeBlock, RenderNodeContext, TextChunk } from "@opentui/core"
import { renderMermaidASCII } from "beautiful-mermaid"
import type { Role, Run } from "./diagram.ts"
import { renderExtra } from "./mermaid-extra.ts"

// The shape of a rendered diagram is shared with the canvas's own renderers, so
// one palette and one cache serve every type.
export type { Role, Run } from "./diagram.ts"

// Engine options. A fence's frontmatter overrides them; keys are kebab-case,
// `key: value` or `key=value`, one per line:
//   padding-x, padding-y   spacing between nodes
//   box-padding            padding inside node boxes
//   ascii                  true draws +-| instead of box-drawing characters
export type Options = {
  ascii?: boolean
  paddingX?: number
  paddingY?: number
  boxBorderPadding?: number
}

// The panel's defaults, chosen to read like the native renderer's.
//
// The engine's own are 5, 5 and 1, which spreads a three-node diagram over 25
// rows. Three rows of inner padding is as tight as labels allow: at 2 an edge
// label is written over the border of the node it leaves, at 3 it gets a row of
// its own. No inner padding draws three-row boxes, as the native renderer does,
// at the price of a one-cell offset on some labels.
const DEFAULT_OPTIONS: Options = { paddingX: 3, paddingY: 3, boxBorderPadding: 0 }

const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

// Splits a fence into its frontmatter options and the diagram source. Without
// frontmatter, or with a block that does not parse, the source is untouched.
export function split(source: string): { source: string; options: Options } {
  const match = FRONTMATTER.exec(source)
  if (!match) return { source, options: { ...DEFAULT_OPTIONS } }
  const options: Options = { ...DEFAULT_OPTIONS }
  for (const line of match[1]!.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue
    const pair = /^\s*([\w-]+)\s*[:=]\s*(.*?)\s*$/.exec(line)
    if (!pair) continue
    const value = pair[2]!.replace(/^["']|["']$/g, "")
    const number = Number(value)
    switch (pair[1]) {
      case "padding-x":
        if (Number.isFinite(number)) options.paddingX = number
        break
      case "padding-y":
        if (Number.isFinite(number)) options.paddingY = number
        break
      case "box-padding":
        if (Number.isFinite(number)) options.boxBorderPadding = number
        break
      case "ascii":
        options.ascii = value === "true" || value === "yes" || value === "1"
        break
    }
  }
  return { source: source.slice(match[0].length), options }
}

// One colour per role, chosen so that no two look alike and none can be
// mistaken for a colour the chart renderer derives for a data series. The
// engine's ASCII output is used only to carry these back: it is parsed for the
// role of each run and never shown.
const SENTINEL = {
  fg: "#010203",
  border: "#040506",
  line: "#070809",
  arrow: "#0a0b0c",
  corner: "#0d0e0f",
  junction: "#101112",
  accent: "#131415",
  bg: "#161718",
}
// `accent` is not one of the engine's roles: the chart renderer colours each
// data series with a colour of its own, and those runs are filed under it.
const ROLE_OF: Record<string, Role | null> = {
  "1,2,3": "text",
  "4,5,6": "border",
  "7,8,9": "line",
  "10,11,12": "arrow",
  "13,14,15": "corner",
  "16,17,18": "junction",
  // Shading is chart background, so it reads as structure, not as a series.
  "22,23,24": "border",
}

// The engine's ASCII mode draws boxes with these, so inside a node it files
// every one of them under a structural role, even in the middle of a label:
// `a+b` comes back as text, border, text. In Unicode mode the structure is
// always drawn with box-drawing glyphs, so a structural run made of nothing
// but this punctuation is label text that was misfiled.
const LABEL_PUNCTUATION = /^[+\-|.':]+$/

// A chart's grid, as the engine files it: the dots are given the edge role, a
// few hundred of them, which would make the empty part of a chart its loudest.
// Nothing else is drawn with a dot in the edge role, so they take the quiet
// colour of the axis instead.
const GRID_DOTS = /^[·.]+$/

// A coloured run, as the engine writes it: a 24-bit foreground, the text, a reset.
const COLORED_RUN = /\x1b\[38;2;(\d+);(\d+);(\d+)m([^\x1b]*)\x1b\[0m/g

// Turns the engine's coloured output into role runs. Text outside a coloured
// run carries no role.
function toRuns(output: string, ascii: boolean | undefined): Run[] {
  const runs: Run[] = []
  const add = (text: string, role: Role | null) => {
    if (!text) return
    if (ascii !== true && role !== null && role !== "text" && role !== "accent" && LABEL_PUNCTUATION.test(text)) {
      role = "text"
    }
    if (role === "line" && GRID_DOTS.test(text)) role = "border"
    const last = runs.at(-1)
    if (last && last.role === role) last.text += text
    else runs.push({ text, role })
  }
  let at = 0
  for (const match of output.matchAll(COLORED_RUN)) {
    add(output.slice(at, match.index), null)
    add(match[4]!, ROLE_OF[`${match[1]},${match[2]},${match[3]}`] ?? "accent")
    at = match.index + match[0].length
  }
  add(output.slice(at), null)
  return runs
}

const MAX_CACHED = 64
const runCache = new Map<string, Run[]>()

// Render diagram source to role runs, or undefined when the engine refuses it.
// Cached by source text and options, since a diagram re-renders on every change
// of its block. The runs carry roles, not colours, so one cache serves every
// theme.
export function render(source: string, options: Options = {}): Run[] | undefined {
  const key = JSON.stringify([source, options])
  const cached = runCache.get(key)
  if (cached !== undefined) return cached
  // The canvas's own renderers cover the three types the engine has none for.
  const runs = renderExtra(source) ?? fromEngine(source, options)
  if (runs === undefined) return undefined
  if (runCache.size >= MAX_CACHED) runCache.delete(runCache.keys().next().value!)
  runCache.set(key, runs)
  return runs
}

// Everything the engine draws: its six types, and undefined for a header it does
// not recognise.
function fromEngine(source: string, options: Options): Run[] | undefined {
  let output: string
  try {
    output = renderMermaidASCII(source, {
      useAscii: options.ascii ?? false,
      colorMode: "truecolor",
      theme: SENTINEL,
      paddingX: options.paddingX,
      paddingY: options.paddingY,
      boxBorderPadding: options.boxBorderPadding,
    })
  } catch {
    return undefined
  }
  if (!output.trim()) return undefined
  return toRuns(output, options.ascii)
}

// Which colour each kind of cell is drawn in. Colours are colour inputs, not
// strings: the theme hands out RGBA values, and a test may write `#rrggbb`.
export type Palette = {
  label: ColorInput
  border: ColorInput
  line: ColorInput
  accent: ColorInput
}

// The engine separates edges into lines, corners and arrowheads. They are one
// kind of thing to the eye, so they share the edge colour; junctions, where an
// edge meets a box, belong to the box.
const COLOUR_OF: Record<Role, keyof Palette> = {
  text: "label",
  border: "border",
  junction: "border",
  line: "line",
  corner: "line",
  arrow: "line",
  accent: "accent",
}

// Turns role runs into styled text, one colour per role. Line breaks stay in
// chunks of their own with no colour, so a colour never straddles two rows.
export function toStyledText(runs: readonly Run[], palette?: Palette): StyledText {
  const chunks: TextChunk[] = []
  for (const run of runs) {
    // A cell the engine drew without a role is still part of the picture, so it
    // takes the label colour. Spaces take it too, which is invisible.
    const fg = palette ? parseColor(palette[COLOUR_OF[run.role ?? "text"]]) : undefined
    const lines = run.text.split("\n")
    for (const [index, line] of lines.entries()) {
      if (index > 0) chunks.push({ __isChunk: true, text: "\n" })
      if (line) chunks.push({ __isChunk: true, text: line, fg })
    }
  }
  return new StyledText(chunks)
}

// The diagram's size in cells. Trailing blank rows are left out: the engine
// pads its output, and a box sized to that padding would leave empty space
// under every diagram.
export function sizeOf(runs: readonly Run[]): { width: number; height: number } {
  const lines = runs
    .map((run) => run.text)
    .join("")
    .split("\n")
  while (lines.length > 0 && !lines.at(-1)!.trim()) lines.pop()
  return { width: Math.max(0, ...lines.map((line) => [...line].length)), height: lines.length }
}

// The render context carries no scene, so the block is built beside the default
// block and borrows its scene. The default itself is not reused: it only exists
// as the fallback for a renderer that declines the block, and it writes its own
// text once the renderer returns.
//
// The diagram sits in a box of its own that scrolls sideways. The panel's
// scroller only moves up and down, so a diagram wider than the panel would be
// cut off with no way to reach the rest. Inside its own box the diagram pans
// and the page stays still, the same arrangement the host uses for its own
// diagrams: drag to pan, or a sideways turn of the wheel.
function mountDiagram(context: RenderNodeContext, styled: StyledText, size: { width: number; height: number }) {
  const scene = (context.defaultRender() as { ctx?: unknown } | null)?.ctx
  if (!scene) return undefined
  // A text renderable, not a code block: CodeRenderable flattens styled content
  // to one colour, so a diagram built from it loses every role it was given.
  const text = new TextRenderable(scene as never, {
    content: styled,
    width: "100%",
    minWidth: size.width,
    height: size.height,
    wrapMode: "none",
    selectable: false,
    flexShrink: 0,
  })
  let dragFrom: number | undefined
  const box = new ScrollBoxRenderable(scene as never, {
    width: "100%",
    height: size.height,
    flexShrink: 0,
    scrollX: true,
    scrollY: false,
    onMouseScroll: (event) => {
      // A sideways turn pans the diagram; a plain turn still scrolls the page.
      if (event.modifiers?.shift || event.scroll?.direction === "left" || event.scroll?.direction === "right") {
        event.stopPropagation()
      }
    },
    onMouseDown: (event) => {
      if (event.button !== 0) return
      ;(scene as { clearSelection?: () => void }).clearSelection?.()
      dragFrom = event.x
      // The default would move focus to the diagram, away from the panel's keys.
      event.preventDefault()
      event.stopPropagation()
    },
    onMouseDrag: (event) => {
      event.preventDefault()
      event.stopPropagation()
      if (dragFrom === undefined) return
      const by = event.x - dragFrom
      dragFrom = event.x
      if (by) box.scrollLeft = box.scrollLeft - by
    },
    onMouseDragEnd: (event) => {
      dragFrom = undefined
      event.preventDefault()
      event.stopPropagation()
    },
    onMouseUp: (event) => {
      if (event.button !== 0) return
      dragFrom = undefined
      event.preventDefault()
      event.stopPropagation()
    },
  })
  box.horizontalScrollBar.visible = false
  box.verticalScrollBar.visible = false
  box.add(text)
  return box
}

// The `mermaid` renderer on its own. A renderer that declines a block returns
// undefined, which makes the caller draw the default code block instead: that is
// what an unclosed fence, a fence the engine rejects and every other language
// get.
export function renderMermaidBlock(block: MarkdownCodeBlock, context: RenderNodeContext, palette?: Palette) {
  if (!block.closed) return undefined
  const { source, options } = split(block.text)
  const runs = render(source, options)
  if (runs === undefined) return undefined
  return mountDiagram(context, toStyledText(runs, palette), sizeOf(runs))
}

// What a <markdown> passes as `renderBlock`: mermaid through the engine above,
// every other fence through the default code block. The palette comes from the
// caller because it is built from the live theme, which only the surface sees.
export function markdownBlockRenderer(palette?: Palette) {
  return createMarkdownCodeBlockRenderer({
    mermaid: (block: MarkdownCodeBlock, context: RenderNodeContext) => renderMermaidBlock(block, context, palette),
  })
}

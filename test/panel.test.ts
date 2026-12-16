// Renders the panel's markdown the way the TUI does and asserts it comes out
// styled. An empty SyntaxStyle renders markdown as flat text with no
// attributes, which is the regression this guards: the panel looked correct
// while every heading and emphasis lost its formatting.

import { test } from "node:test"
import assert from "node:assert/strict"

import { MarkdownRenderable, SyntaxStyle, parseColor, type RGBA } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"

import { markdownTheme } from "../plan-canvas/panel-theme.ts"
import { markdownBlockRenderer, render, renderMermaidBlock, sizeOf, split, toStyledText } from "../canvas-kit/mermaid.ts"

const rgba = (r: number, g: number, b: number): RGBA =>
  ({ buffer: new Uint8Array([r, g, b, 255]) }) as unknown as RGBA

const theme = {
  text: {
    base: rgba(192, 202, 245),
    muted: rgba(86, 95, 137),
    feedback: { success: { base: rgba(158, 206, 106) } },
  },
  markdown: {
    heading: rgba(122, 162, 247),
    strong: rgba(200, 210, 250),
    emphasis: rgba(190, 200, 240),
    code: rgba(158, 206, 106),
    blockQuote: rgba(86, 95, 137),
    listItem: rgba(192, 202, 245),
    link: rgba(125, 207, 255),
    linkText: rgba(125, 207, 255),
  },
  syntax: { keyword: rgba(187, 154, 247) },
}

// The panel's own palette, read off the theme exactly as the panel reads it.
const palette = {
  label: theme.text.base,
  border: theme.text.muted,
  line: theme.markdown.link,
  accent: theme.markdown.heading,
} as unknown as Parameters<typeof markdownBlockRenderer>[0]

const rgb = (value: unknown) => {
  const parsed = parseColor(value as never)
  return [parsed.buffer[0], parsed.buffer[1], parsed.buffer[2]].join(",")
}

// The frame as one string per row, with each row's spans kept for colour reads.
const capture = (setup: { captureSpans: () => unknown }) =>
  (setup.captureSpans() as unknown as { lines: Array<{ spans: Array<{ text: string; fg?: unknown }> }> }).lines

test("the panel draws a mermaid fence with its own renderer", async () => {
  // The panel passes its own renderBlock to <markdown>; the host does not hand
  // one to a plugin's markdown. The old version of this test passed a renderer
  // of its own and so passed while the real panel showed raw source. This one
  // renders the panel's markup the way the panel builds it, with only the props
  // the panel sets, and reads the frame: a mermaid fence must come out as a
  // coloured diagram, and an ordinary code fence as code.
  const setup = await createTestRenderer({ width: 90, height: 24 })
  try {
    const renderer = setup.renderer as unknown as { nativeScene: unknown; root: { add: (el: unknown) => void } }
    const style = SyntaxStyle.fromTheme(markdownTheme(theme as never), renderer.nativeScene as never)
    renderer.root.add(
      new MarkdownRenderable(renderer as never, {
        id: "canvas-diagram",
        content:
          "# Canvas\n\n```mermaid\ngraph TD\n  A[a+b] --> B[End]\n```\n\n```ts\nconst answer = 42\n```\n",
        syntaxStyle: style,
        renderBlock: markdownBlockRenderer(palette),
      }),
    )
    await setup.renderOnce()

    const lines = capture(setup)
    const spans = lines.flatMap((line) => line.spans)
    const frame = spans.map((span) => span.text).join("")
    assert.match(frame, /a\+b/, "the diagram's node text must be drawn")
    assert.match(frame, /[─│┌┐└┘]/, "the diagram must be drawn as box-drawing text, not source")
    assert.doesNotMatch(frame, /graph TD/, "the fence source must not be shown once drawn")
    assert.match(frame, /const answer = 42/, "a non-mermaid fence must still render as a code block")

    // Every drawn cell carries the colour of its role, and only a palette
    // colour. The blank margin the test frame pads each row with is not drawn.
    const diagram = lines.filter((line) => /[─│┌┐└┘]/.test(line.spans.map((span) => span.text).join("")))
    assert.ok(diagram.length > 0, "the fence must be drawn as a diagram")
    const drawn = diagram.flatMap((line) => line.spans).filter((span) => span.text.trim() !== "")
    for (const span of drawn) {
      assert.ok(
        Object.values(palette!).some((token) => rgb(token) === rgb(span.fg)),
        `"${span.text}" was drawn in ${rgb(span.fg)}, which is not a palette colour`,
      )
    }

    // An edge is an edge and a box is a box. The engine draws both with the same
    // characters, which is why guessing the role from the glyph painted every
    // edge in the border colour and left the edge colour for arrowheads only.
    const sideColours = new Set(spans.filter((span) => /^│+$/.test(span.text)).map((span) => rgb(span.fg)))
    assert.ok(sideColours.has(rgb(palette!.border)), "a box side must take the border colour")
    assert.ok(sideColours.has(rgb(palette!.line)), "the edge between two boxes must take the edge colour")

    // Punctuation inside a label is label, not edge.
    const label = spans.find((span) => span.text.includes("a+b"))
    assert.ok(label, "the node label must be drawn")
    assert.equal(rgb(label.fg), rgb(palette!.label), "a plus inside a label must take the label colour")
  } finally {
    await setup.dispose()
  }
})

// Node corners, as the engine draws them.
const CORNERS = "◇┌┐└┘╭╮╰╯╔╗╚╝"
// True when a label sits in the border of a node: the piece of row around it
// starts at a node corner, is filled with border, and ends at a node corner.
const labelOverBorder = (rows: string[], label: string) =>
  rows.some((row) =>
    row
      .split(" ")
      .some((piece) =>
        piece.includes(label) &&
        new RegExp(`^[${CORNERS}][─━┄]+[^${CORNERS}]*${label}[^${CORNERS}]*[─━┄]+[${CORNERS}]$`).test(piece)
      ),
  )
const rowsOf = (source: string, options?: Record<string, unknown>) => {
  const runs = render(source, options)
  assert.ok(runs, `the engine must accept ${JSON.stringify(source)}`)
  return runs.map((run) => run.text).join("").split("\n")
}

test("edge labels sit beside the edge, not over a node's border", () => {
  const branch = "graph TD\n  A[Request] --> B{Valid?}\n  B -- yes --> C[Save]\n  B -- no --> D[Reject]"
  const chain = "graph TD\n  A[first] -- mid --> B[second]\n  B --> C[third]"

  // With two rows between nodes the engine has no row to spare for the label
  // and writes it over the border of the node the edge leaves.
  assert.ok(labelOverBorder(rowsOf(branch, { paddingY: 2 }), "yes"), "two rows must be too tight for a label")
  assert.ok(labelOverBorder(rowsOf(chain, { paddingY: 2 }), "mid"), "two rows must be too tight for a label")

  // The panel's defaults are the tightest spacing that keeps labels clear.
  for (const source of [branch, chain]) {
    const { options } = split(source)
    const rows = rowsOf(source, options)
    assert.equal(labelOverBorder(rows, "yes") || labelOverBorder(rows, "mid"), false, "a label must not cover a border")
  }

  // Three-row boxes, as the native renderer draws them: two stacked nodes with
  // nothing between them take three rows each.
  const stacked = split("graph TD\n  A --> B").options
  assert.equal(sizeOf(render("graph TD\n  A --> B", stacked)!).height, 9, "two plain nodes must take 9 rows")
})

test("a chart's grid is quiet and its data stands out", () => {
  // The engine files a chart's grid dots under its edge role, a few hundred of
  // them, which would make the empty part of a chart its loudest.
  const source = "xychart-beta\n  x-axis [a, b, c]\n  y-axis 0 --> 10\n  bar [2, 5, 9]"
  const runs = render(source, split(source).options)
  assert.ok(runs, "the engine must accept the chart")
  const chunks = toStyledText(runs, palette).chunks

  const dots = chunks.filter((chunk) => /^[·.]+$/.test(chunk.text))
  assert.ok(dots.length > 0, "the chart must draw a grid")
  for (const chunk of dots) {
    assert.equal(rgb(chunk.fg), rgb(palette!.border), "grid dots must take the quiet border colour")
  }

  const bars = chunks.filter((chunk) => /^[█#]+$/.test(chunk.text))
  assert.ok(bars.length > 0, "the chart must draw bars")
  for (const chunk of bars) {
    assert.equal(rgb(chunk.fg), rgb(palette!.accent), "bars must take the accent colour")
  }
})

test("a diagram wider than the panel scrolls inside itself", async () => {
  // The panel's scroller only moves up and down, so without this a wide
  // diagram is cut off with no way to reach the rest. The diagram gets a box
  // of its own: the page stays still and the diagram pans. Measured by how far
  // the box can be panned, which is the amount by which the drawing is wider
  // than its box; the test frame does not clip to the box, so what is in view
  // cannot be read off it.
  const source = "graph LR\n  A[alpha one] --> B[beta two] --> C[gamma three] --> D[delta four] --> E[epsilon five]"
  const runs = render(source, split(source).options)
  assert.ok(runs, "the engine must accept the diagram")
  const width = sizeOf(runs).width
  const terminal = 40
  assert.ok(width > terminal, `the diagram must be wider than the test terminal, it is ${width}`)

  const setup = await createTestRenderer({ width: terminal, height: 12 })
  try {
    const renderer = setup.renderer as unknown as { nativeScene: unknown; root: { add: (el: unknown) => void } }
    const style = SyntaxStyle.fromTheme(markdownTheme(theme as never), renderer.nativeScene as never)
    const box = renderMermaidBlock(
      { closed: true, text: source } as never,
      { syntaxStyle: style, defaultRender: () => ({ ctx: renderer }) } as never,
      palette,
    ) as unknown as { scrollLeft: number; width: number }
    assert.ok(box, "the fence must be drawn")
    renderer.root.add(box)
    await setup.renderOnce()

    assert.equal(box.width, terminal, "the box stays as wide as the panel, so the page itself does not scroll sideways")
    assert.equal(box.scrollLeft, 0, "the diagram starts at its left edge")
    box.scrollLeft = Number.POSITIVE_INFINITY
    await setup.renderOnce()
    assert.equal(box.scrollLeft, width - terminal, "the diagram can be panned by exactly its overflow")
    box.scrollLeft = 0
    await setup.renderOnce()
    assert.equal(box.scrollLeft, 0, "the diagram can be panned back to its left edge")
  } finally {
    await setup.dispose()
  }
})

test("the panel's markdown renders with themed styles, not flat text", async () => {
  const setup = await createTestRenderer({ width: 50, height: 10 })
  try {
    const renderer = setup.renderer as unknown as { nativeScene: unknown; root: { add: (el: unknown) => void } }
    const style = SyntaxStyle.fromTheme(markdownTheme(theme as never), renderer.nativeScene as never)
    assert.ok(style.getStyleCount() > 0, "the style must define rules, not be empty")
    assert.notEqual(style.getStyleId("markup.heading"), null, "markup.heading must resolve")

    renderer.root.add(
      new MarkdownRenderable(renderer as never, {
        id: "canvas",
        content: "# Heading\n\nSome **bold** text.\n",
        syntaxStyle: style,
      }),
    )
    await setup.renderOnce()

    const frame = setup.captureSpans() as unknown as {
      lines: Array<{ spans: Array<{ text: string; attributes: number }> }>
    }
    const bold = frame.lines
      .flatMap((line) => line.spans)
      .find((span) => span.text === "bold")
    assert.ok(bold, "the emphasised word must appear in the frame")
    assert.notEqual(bold.attributes, 0, "bold text must carry the bold attribute")
  } finally {
    await setup.dispose()
  }
})

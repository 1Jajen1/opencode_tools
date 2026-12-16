// Renders the panel's markdown the way the TUI does and asserts it comes out
// styled. An empty SyntaxStyle renders markdown as flat text with no
// attributes, which is the regression this guards: the panel looked correct
// while every heading and emphasis lost its formatting.

import { test } from "node:test"
import assert from "node:assert/strict"

import { MarkdownRenderable, SyntaxStyle, type RGBA } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"

import { markdownTheme } from "../plan-canvas/panel-theme.ts"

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

test("the panel draws a mermaid fence through the host's code-block renderer", async () => {
  // The mermaid plugin registers a code-block renderer for `mermaid` on the
  // host, which covers every markdown renderable, including this panel. That is
  // the only thing plan-canvas relies on for diagrams, so it is pinned here: a
  // fence must reach renderBlock as a fenced block, not as prose, and must keep
  // its body available to the renderer.
  const setup = await createTestRenderer({ width: 60, height: 14 })
  try {
    const renderer = setup.renderer as unknown as {
      nativeScene: unknown
      root: { add: (el: unknown) => void }
    }
    const style = SyntaxStyle.fromTheme(markdownTheme(theme as never), renderer.nativeScene as never)
    // `lang`/`info` are the parser's language field; `text` is the fence body.
    const seen: Array<{ lang: string; text: string; closed?: boolean }> = []
    renderer.root.add(
      new MarkdownRenderable(renderer as never, {
        id: "canvas-diagram",
        content: "# Plan canvas\n\n## Goal\n\nsee the flow\n\n```mermaid\ngraph TD\n  A[Start] --> B[End]\n```\n",
        syntaxStyle: style,
        renderBlock: ((block: { lang?: string; info?: string; text: string; closed?: boolean }) => {
          seen.push({ lang: block.lang ?? block.info ?? "", text: block.text, closed: block.closed })
          return undefined
        }) as never,
      }),
    )
    await setup.renderOnce()

    const fence = seen.find((block) => block.lang.toLowerCase() === "mermaid")
    assert.ok(fence, "the fence must reach renderBlock as a mermaid block")
    assert.match(fence.text, /graph TD/, "the renderer must receive the diagram source")
    assert.equal(fence.closed, true, "a closed fence must say so, or it renders as code")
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

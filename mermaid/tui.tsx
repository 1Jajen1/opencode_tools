// Mermaid code fences, rendered as diagrams.
//
// Mermaid fences land in the TUI as plain code blocks. This registers a
// `mermaid` code-block renderer that runs beautiful-mermaid's ASCII engine, so
// flowcharts, state, sequence, class, ER and xychart diagrams draw as
// box-drawing text instead. Anything the engine cannot read, and a fence still
// streaming in, fall back to the default code block.
//
// This file stands alone on purpose: the host loads a plugin part from its
// entry file and takes that file's imports as the plugin's own exports, so
// importing a sibling module fails the load ("Export named ... not found").
// Keep helpers here rather than in a second file.

import { Plugin } from "@opencode/plugin/tui"
import { CodeRenderable } from "@opentui/core"
import { renderMermaidASCII } from "beautiful-mermaid"

// Engine options. A fence's frontmatter overrides them; keys are kebab-case,
// `key: value` or `key=value`, one per line:
//   padding-x, padding-y   spacing between nodes
//   box-padding            padding inside node boxes
//   ascii                  true draws +-| instead of box-drawing characters
type Options = {
  ascii?: boolean
  paddingX?: number
  paddingY?: number
  boxBorderPadding?: number
}

type RenderContext = {
  syntaxStyle: unknown
  defaultRender: () => unknown
}

const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

// Splits a fence into its frontmatter options and the diagram source. Without
// frontmatter, or with a block that does not parse, the source is untouched.
function split(source: string): { source: string; options: Options } {
  const match = FRONTMATTER.exec(source)
  if (!match) return { source, options: {} }
  const options: Options = {}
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

const MAX_CACHED = 64
const textCache = new Map<string, string>()

// Render diagram source to Unicode text, or undefined when the engine refuses
// it. Cached by source text (and options) since a diagram re-renders on every
// change of its block.
function render(source: string, options: Options): string | undefined {
  const key = JSON.stringify([source, options])
  const cached = textCache.get(key)
  if (cached !== undefined) return cached
  let output: string
  try {
    output = renderMermaidASCII(source, {
      useAscii: options.ascii ?? false,
      colorMode: "none",
      paddingX: options.paddingX,
      paddingY: options.paddingY,
      boxBorderPadding: options.boxBorderPadding,
    })
  } catch {
    return undefined
  }
  if (!output.trim()) return undefined
  if (textCache.size >= MAX_CACHED) textCache.delete(textCache.keys().next().value!)
  textCache.set(key, output)
  return output
}

// The render context carries no scene, so the block is built beside the host's
// own default block and borrows its scene. The default itself is not reused:
// the host keeps it only as a fallback when a renderer returns a result of its
// own, and writes its text after the renderer runs.
function makeCode(context: RenderContext, text: string) {
  const scene = (context.defaultRender() as { ctx?: unknown } | null)?.ctx
  if (!scene) return undefined
  const code = new CodeRenderable(scene as never, {
    content: text,
    syntaxStyle: context.syntaxStyle as never,
  })
  // No filetype: there is no mermaid grammar, so the diagram shows unstyled.
  code.filetype = undefined
  code.streaming = false
  return code
}

export default Plugin.define({
  id: "mermaid.tui",
  setup(context) {
    // An older TUI may not offer code-block renderers at all; there is nothing
    // to draw with, so leave fences as code rather than failing the load.
    const markdown = context.markdown as typeof context.markdown | undefined
    if (typeof markdown?.registerCodeBlockRenderer !== "function") return
    return markdown.registerCodeBlockRenderer("mermaid", (block, renderable) => {
      // A fence that has not closed yet is still growing: leave it as code.
      if (!block.closed) return renderable.defaultRender()
      const { source, options } = split(block.text)
      const text = render(source, options)
      if (text === undefined) return renderable.defaultRender()
      return makeCode(renderable, text)
    })
  },
})

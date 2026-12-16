// Mermaid plugin entry, and nothing more.
//
// It used to register a `mermaid` code-block renderer on the host, so every
// mermaid fence in chat drew through beautiful-mermaid's ASCII engine. OpenCode
// ships its own renderer now, and whichever registers first owns the language,
// so this plugin stepping aside is what lets chat use the native diagrams. The
// engine moved to canvas-kit/mermaid.ts, which the plan-canvas panel passes to
// its own <markdown>: OpenCode never reaches a plugin's markdown, and the canvas
// is the one surface that needs diagrams the host does not draw.
//
// The entry stays so the directory keeps loading (and the version pin keeps
// resolving) while the move settles. Nothing in it registers anything, so it
// cannot win the language back by accident.

import { Plugin } from "@opencode/plugin/tui"

export default Plugin.define({
  id: "mermaid.tui",
  setup() {},
})

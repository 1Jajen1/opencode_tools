// Shared RPC contract between the plan-canvas server and TUI parts.
//
// A schema-only module: OpenCode resolves `@opencode/plugin/rpc` at runtime, so
// this directory stays dependency-free.
//
// A session holds a tree of canvases under its directory; a canvas is addressed
// by its path relative to that directory (`plan.md`, `research/notes.md`). The
// store itself imposes no naming rule; the plan plugin always names its own
// canvas `plan.md`.
//
//   read    one canvas' markdown, or null when it does not exist
//   list    every canvas the session holds, with relative paths for the sidebar
//   changed panel refresh signal, emitted after any canvas write

import { Rpc } from "@opencode/plugin/rpc"

const sessionAndPath = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    // Relative to the session's directory; the server rejects anything that
    // escapes it.
    path: { type: "string" },
  },
  required: ["sessionID", "path"],
  additionalProperties: false,
} as const

export const PlanCanvasRpc = Rpc.define({
  id: "plan-canvas",
  methods: {
    // The resolved options the TUI part cannot see: the server expands `~` and
    // defaults, so the panel polls the directory the plugin actually uses.
    config: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          root: { type: "string" },
          maxBytes: { type: "number" },
          // Every agent that may be nudged, mapped or carried.
          nudge: { type: "array", items: { type: "string" } },
        },
        required: ["root", "maxBytes", "nudge"],
        additionalProperties: false,
      },
    },
    read: {
      input: sessionAndPath,
      output: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          path: { type: "string" },
          // Absolute path so the panel can tell the user where the file is.
          absolute: { type: "string" },
          content: { type: ["string", "null"] },
        },
        required: ["sessionID", "path", "absolute", "content"],
        additionalProperties: false,
      },
    },
    list: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          // Relative paths, sorted, for every canvas file the session holds.
          paths: { type: "array", items: { type: "string" } },
        },
        required: ["sessionID", "paths"],
        additionalProperties: false,
      },
    },
  },
  events: {
    changed: {
      schema: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          // The canvas that changed; a nested write must not refresh another.
          path: { type: "string" },
        },
        required: ["sessionID", "path"],
        additionalProperties: false,
      },
    },
  },
})

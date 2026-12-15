// Shared RPC contract between the plan-canvas server and TUI parts.
//
// A schema-only module: OpenCode resolves `@opencode/plugin/rpc` at runtime, so
// this directory stays dependency-free.
//
//   read    current canvas markdown for one session, or null when there is none
//   changed panel refresh signal, emitted after any canvas write

import { Rpc } from "@opencode/plugin/rpc"

export const PlanCanvasRpc = Rpc.define({
  id: "plan-canvas",
  methods: {
    read: {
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
          // Absolute path so the panel can tell the user where the file is.
          path: { type: "string" },
          content: { type: ["string", "null"] },
        },
        required: ["sessionID", "path", "content"],
        additionalProperties: false,
      },
    },
  },
  events: {
    changed: {
      schema: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
    },
  },
})

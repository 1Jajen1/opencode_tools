// The canvas change poll.
//
// The implementation moved to canvas-kit when the sidebar list and the panel
// started sharing it; this module keeps the import path plan-canvas' callers and
// tests already use.

export { listCanvases, pollCanvas } from "../canvas-kit/watch.ts"
export type { Poll } from "../canvas-kit/watch.ts"

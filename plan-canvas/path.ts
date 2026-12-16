// Canvas paths inside one session's directory.
//
// A canvas is addressed by its path relative to `<root>/<sessionID>/`, so the
// path arrives from the host or the model and decides what gets read. It is
// checked here rather than joined blindly: absolute paths, `..` segments and
// backslashes would escape the session, and an empty segment would address a
// directory. The plan plugin's own fixed name lives in index.ts; nothing here
// names a canvas.

import { join } from "node:path"

// The only shapes a canvas path may take: segments of ordinary name characters
// separated by `/`. Anything else is refused rather than normalised, so a path
// that tries to escape is an error the caller can report, not a silent rewrite.
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/

export function isCanvasPath(path: string): boolean {
  return SAFE.test(path)
}

// The absolute file for a canvas, or undefined when the path is not one this
// session may hold.
export function canvasFile(sessionDir: string, path: string): string | undefined {
  if (!isCanvasPath(path)) return undefined
  return join(sessionDir, ...path.split("/"))
}

// A path as it reads to a person: the extension dropped, so `plan.md` shows as
// `plan`. A nested canvas keeps its folder (`research/notes`), which is the part
// that tells it apart from a `notes` somewhere else.
export function canvasLabel(path: string): string {
  return path.replace(/\.md$/i, "")
}

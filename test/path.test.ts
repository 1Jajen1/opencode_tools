// Canvas paths stay inside the session directory.
//
// The path a canvas is addressed by comes from the host (the sidebar) or the
// model (plan_edit), and it decides what gets read. What matters is that an
// escape attempt is refused outright rather than normalised into something that
// silently reads another file.

import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"

import { canvasFile, canvasLabel, isCanvasPath } from "../plan-canvas/path.ts"

const dir = join("/canvases", "ses_one")

test("an ordinary canvas path resolves under the session", () => {
  assert.equal(canvasFile(dir, "plan.md"), join(dir, "plan.md"))
  assert.equal(canvasFile(dir, "research/notes.md"), join(dir, "research", "notes.md"))
})

test("a path that would escape the session is refused", () => {
  for (const path of ["../other/plan.md", "a/../../b.md", "/etc/passwd", "", ".", "a//b.md", "a/./b.md", "a\\b.md", "~/.ssh/id"]) {
    assert.equal(isCanvasPath(path), false, `${JSON.stringify(path)} must be refused`)
    assert.equal(canvasFile(dir, path), undefined, `${JSON.stringify(path)} must not resolve`)
  }
})

test("a hidden file is not a canvas either", () => {
  // `.gitignore` style names start with a dot; the first segment must be a
  // real name so a canvas can never be a dotfile.
  assert.equal(isCanvasPath(".env"), false)
  assert.equal(isCanvasPath("a/.env"), false)
})

test("a label keeps the folder that tells nested canvases apart", () => {
  assert.equal(canvasLabel("plan.md"), "plan")
  assert.equal(canvasLabel("research/notes.md"), "research/notes")
})

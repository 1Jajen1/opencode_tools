// The parts every diagram renderer in the canvas shares: what a cell's role is,
// and a grid to draw one on.
//
// The engine's own output supplies roles per coloured run; the canvas's own
// renderers (gantt, git graph, timeline) write roles per cell into a Cells grid
// and hand back the same runs. One shape of output means one palette, one cache
// and one renderable for every diagram type.

// What a cell is, in the terms the palette is written in.
export type Role = "text" | "border" | "line" | "arrow" | "corner" | "junction" | "accent"

// A run of characters that share a role. `null` covers spaces, line breaks and
// anything drawn without a role.
export type Run = { text: string; role: Role | null }

// A character grid with a role per cell. Rows grow as cells are written, and a
// row's trailing blanks are dropped when the runs are read, so a renderer can
// draw in any order.
export class Cells {
  private rows: Array<{ text: string[]; role: Array<Role | null> }> = []

  private row(y: number) {
    while (this.rows.length <= y) this.rows.push({ text: [], role: [] })
    return this.rows[y]!
  }

  // Writes one cell. A write outside the grid's top-left corner is dropped, so a
  // renderer can compute coordinates without clamping first.
  set(x: number, y: number, char: string, role: Role | null = null) {
    if (x < 0 || y < 0) return
    const row = this.row(y)
    while (row.text.length < x) {
      row.text.push(" ")
      row.role.push(null)
    }
    row.text[x] = char
    row.role[x] = role
  }

  // Writes a string left to right from x, one cell per code point, and returns
  // the column after it.
  write(x: number, y: number, text: string, role: Role | null = null): number {
    let at = x
    for (const char of text) {
      this.set(at, y, char, role)
      at += 1
    }
    return at
  }

  // A horizontal line between two columns, either way round.
  horizontal(from: number, to: number, y: number, char: string, role: Role) {
    for (let x = Math.min(from, to); x <= Math.max(from, to); x += 1) this.set(x, y, char, role)
  }

  get height(): number {
    return this.rows.length
  }

  // The grid as role runs, rows joined by newlines. Cells of the same role share
  // a run, so a diagram is a few dozen runs rather than one per character.
  runs(): Run[] {
    const runs: Run[] = []
    const push = (text: string, role: Role | null) => {
      if (!text) return
      const last = runs.at(-1)
      if (last && last.role === role) last.text += text
      else runs.push({ text, role })
    }
    for (const [y, row] of this.rows.entries()) {
      if (y > 0) push("\n", null)
      let end = row.text.length
      while (end > 0 && (row.text[end - 1] ?? " ") === " ") end -= 1
      let at = 0
      while (at < end) {
        const role = row.role[at] ?? null
        let text = row.text[at] ?? " "
        let next = at + 1
        while (next < end && (row.role[next] ?? null) === role) {
          text += row.text[next] ?? " "
          next += 1
        }
        push(text, role)
        at = next
      }
    }
    return runs
  }
}

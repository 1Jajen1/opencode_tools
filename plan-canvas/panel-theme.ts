// Theme tokens for the scopes a plan canvas actually uses.
//
// A plugin cannot reach the theme's own SyntaxStyle: @opencode/theme's
// generateSyntax needs a NativeScene, which @opentui/core does not export, and
// an empty SyntaxStyle renders markdown as unstyled text. This rebuilds the
// markup rules from generateSyntax using the live ResolvedTheme tokens.
//
// Kept separate from tui.tsx so a test can render with it.

import type { RGBA, ThemeTokenStyle } from "@opentui/core"
import type { ResolvedTheme } from "@opencode/theme/tui"

export function markdownTheme(theme: ResolvedTheme): ThemeTokenStyle[] {
  const md = theme.markdown
  const rule = (scope: string[], foreground: RGBA, style: Partial<ThemeTokenStyle["style"]> = {}) => ({
    scope,
    style: { foreground, ...style },
  })
  return [
    rule(["default"], theme.text.base),
    rule(["markup.heading", "markup.heading.1", "markup.heading.2", "markup.heading.3"], md.heading, { bold: true }),
    rule(["markup.bold", "markup.strong"], md.strong, { bold: true }),
    rule(["markup.italic"], md.emphasis, { italic: true }),
    rule(["markup.list"], md.listItem),
    rule(["markup.list.checked"], theme.text.feedback.success.base),
    rule(["markup.list.unchecked"], theme.text.muted),
    rule(["markup.quote"], md.blockQuote, { italic: true }),
    rule(["markup.raw", "markup.raw.inline", "markup.raw.block"], md.code),
    rule(["markup.link", "markup.link.url"], md.link, { underline: true }),
    rule(["markup.link.label"], md.linkText, { underline: true }),
    rule(["string", "keyword", "comment", "number", "function", "type", "operator"], theme.syntax.keyword),
  ]
}

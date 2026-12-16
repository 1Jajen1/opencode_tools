// Which agents a nudge applies to, and on what.
//
// Pure and dependency-free, like writer.ts and view.ts, so the policy can be
// tested without a plugin runtime.
//
// The rule is one mechanism with two nouns: an agent nudges when the part of the
// canvas it owns has unfinished work. The plan agent owns open decisions, the
// build agent owns open items. Any agent missing from the map owns nothing and
// is never nudged, so subagents and unrelated agents are untouched.
//
// The canvas can veto a nudge: once the model records what it is waiting for,
// the turn belongs to the user and no continuation is sent.

import { planState } from "./view.ts"

export type Trigger = "items" | "decisions"

// Agent id -> the work that agent owns.
export type Policy = Record<string, Trigger[]>

export const TRIGGERS: readonly Trigger[] = ["items", "decisions"]

// The trigger a carried agent's turn is checked against. A canvas is carried to
// an agent the map does not nudge, so nobody owns its bullets there: open items
// are the closest thing to unfinished work, and open decisions are the plan
// agent's to close.
export const CARRIED: Trigger = "items"

// What a given agent owes on the canvas, or undefined when the turn may end.
//
// A `carried` agent is not in the map but still had the canvas injected: it owes
// work only while the canvas looks unfinished, so it gets the same continuation
// a mapped agent gets, judged on items.
export function owed(policy: Policy, agent: string, md: string | undefined, carried = false): Trigger | undefined {
  const mapped = policy[agent]
  if (mapped === undefined && !carried) return undefined
  const owned = mapped !== undefined ? mapped : [CARRIED]
  if (owned.length === 0) return undefined
  const state = planState(md)
  if (state.awaiting) return undefined
  if (owned.includes("items") && state.openItems > 0) return "items"
  if (owned.includes("decisions") && state.openDecisions > 0) return "decisions"
  return undefined
}

// Parses the `nudge` plugin option. Anything unrecognised is ignored rather than
// guessed at: a typo'd trigger must not silently enable a nudge the user did not
// ask for, and an empty or malformed map means no agent is nudged.
export function parsePolicy(raw: unknown): Policy {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {}
  const policy: Policy = {}
  for (const [agent, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(value)) continue
    const triggers = value.filter((entry): entry is Trigger => TRIGGERS.includes(entry as Trigger))
    if (triggers.length > 0) policy[agent] = [...new Set(triggers)]
  }
  return policy
}

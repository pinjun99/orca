import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { hasQuietReadyRules } from '../../agent-state-rules/agent-state-rules-engine'

/** Why a missing clock is not quiet: an adopted or restored pane cannot measure it. */
export function hasQuietOutput(
  record: { lastOutputAt: number | null },
  quiescenceMs: number
): boolean {
  return record.lastOutputAt !== null && Date.now() - record.lastOutputAt >= quiescenceMs
}

/** Require quiet plus body evidence when titles do not announce rest (Muse/Codex). */
export function hasQuietReadyScreen(
  record: { lastOutputAt: number | null },
  agent: TuiAgent | null | undefined,
  readBodyEvidence: () => boolean,
  quiescenceMs: number
): boolean {
  if (agent && agent !== 'muse' && !hasQuietReadyRules(agent)) {
    return false
  }
  // Without an output clock there is no corroboration, so hold out instead of settling.
  if (!hasQuietOutput(record, quiescenceMs)) {
    return false
  }
  // A streaming pane never pays for the screen projection.
  return readBodyEvidence()
}

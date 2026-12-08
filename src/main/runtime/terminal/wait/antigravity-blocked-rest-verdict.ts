import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentStatusState } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { TuiIdleHookVerdict } from './tui-idle-hook-lane'

/** A fresh agy `blocked`/`waiting` report loses to a quiet idle composer. Working stays with the caller. */
export function antigravityRestOverBlockedReport(
  agent: TuiAgent | null | undefined,
  state: AgentStatusState | undefined,
  quietReady: boolean
): Extract<TuiIdleHookVerdict, { kind: 'ready-strong' }> | null {
  return agent === 'antigravity' && state !== 'working' && quietReady
    ? { kind: 'ready-strong' }
    : null
}

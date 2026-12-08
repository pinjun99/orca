import type { AgentStatus } from '../../../../shared/agent-status/title/agent-title-core'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { hasAntigravityIdleComposerBody } from '../../../../shared/terminal/input/antigravity-composer'
import type { TrustedTerminalScreen } from '../output/restored-agent-dialog-screen'
import { hasAntigravityFeedbackSurvey } from './antigravity-readiness-screen'
import { isAntigravityConfirmedPermissionScreen } from './antigravity-mail-screen-guard'

export type MailboxDeliveryAgentStatus = {
  lastAgentStatus: AgentStatus | null
  lastAgentStatusObservedLive: boolean
}

/** agy can leave `blocked` set after the dialog is gone. An idle composer may take mail. */
export function antigravityStalePermissionDeliveryStatus(
  reported: MailboxDeliveryAgentStatus,
  agent: TerminalAgent | null,
  screen: TrustedTerminalScreen | null
): MailboxDeliveryAgentStatus {
  if (
    reported.lastAgentStatus !== 'permission' ||
    !reported.lastAgentStatusObservedLive ||
    agent !== 'antigravity' ||
    !screen ||
    isAntigravityConfirmedPermissionScreen(screen) ||
    hasAntigravityFeedbackSurvey(screen.lines) ||
    !hasAntigravityIdleComposerBody(screen.lines)
  ) {
    return reported
  }
  return { lastAgentStatus: 'idle', lastAgentStatusObservedLive: true }
}

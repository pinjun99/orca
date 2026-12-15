// Mail already addressed to a Home wakes that chat. After the bot's agent changes, the Home stays and
// the turn follows the saved agent. A paused bot, or a binding that cannot be read, does not start.
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { createChatOrcaSessionIdResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { retiredBotHomeOf } from './bot-home-agent-binding'

type ClearLineage = Parameters<typeof createChatOrcaSessionIdResolver>[0]

/** /clear root from the store's index. Without that index the id stands for itself: a full record
 *  scan does not belong on the mail path. */
export function indexedBotHomeRoot(store: ClearLineage): (sessionId: string) => string {
  if (store?.latestClearedFrom || store?.listClearedFrom) {
    return createChatOrcaSessionIdResolver(store)
  }
  return (id) => id
}

let armed: OrcaRuntimeService | null = null

/** The runtime whose mail is being delivered. `pausedBotChatHoldsMail` sets it before a turn starts. */
export function armBotMail(runtime: { bots: { list(): readonly { id: string }[] } }): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mail delivery passes the live runtime; a partial test double fails closed in releaseArmedStaleHome.
  armed = runtime as OrcaRuntimeService
}

/** Refuse a turn when that Home is paused, or when its agent cannot be read. */
export async function releaseArmedStaleHome(sessionId: string): Promise<boolean> {
  if (!armed) {
    return false
  }
  try {
    return await releaseStaleBotHome(armed, sessionId)
  } catch (error) {
    // Unreadable binding: a turn here could spend the provider the bot already left.
    console.warn('[bots] could not verify which agent a Home runs before mail', error)
    return true
  }
}

/** True when this wake must not start. A paused bot keeps its running Home. Any other Home stays too:
 *  the session send follows the saved agent in place, so refusing it would leave that follow unrun. */
export function releaseStaleBotHome(runtime: OrcaRuntimeService, sessionId: string): boolean {
  const store = readAgentSessionRecordStore()
  const record = store?.getRecord(sessionId) ?? null
  const bot = record ? botOfHomeWorkspace(runtime.bots.list(), record.location.workspaceId) : null
  if (!store || !record || !bot) {
    return false
  }
  const retired = retiredBotHomeOf(bot, sessionId, record, indexedBotHomeRoot(store))
  return retired !== null && bot.paused === true
}

// The line a turn from a conversation with live work carries: which worker to send follow-ups to.
import {
  sessionWorkerIsRunning,
  type OrchestrationSessionWorkerState
} from '../../shared/orchestration-session-workers'
import { quoteArgument } from '../../shared/orchestration/mailbox/orchestration-report-follow-up'
import { BOT_ORCA_CLI } from './bot-preamble'
import type { BotWorkCheck } from './bot-work-types'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'

const STATE_WORDS: Record<OrchestrationSessionWorkerState, string> = {
  working: 'still working',
  completed: 'finished',
  failed: 'finished with a failure',
  stopped: 'no longer running',
  unverifiable: 'out of contact'
}

/** One line, at most 120 characters; nothing in it reads as Orca's own brackets, quotes or code. */
export function cleanBotWorkText(text: string): string {
  return sliceAtCodeUnitLimit(text.replace(/[[\]`"\s]+/g, ' ').trim(), 120)
}

const WORK_NOTE_PREFIX = "[Orca: this conversation's code work belongs to "

/** Exclusive end of a work-routing note at the start of `text`, or null. */
export function leadingBotWorkTurnNoteEnd(text: string): number | null {
  const end = text.indexOf(']')
  if (end === -1 || text.slice(0, end).includes('\n') || !text.startsWith(WORK_NOTE_PREFIX)) {
    return null
  }
  const line = text.slice(0, end + 1)
  const unread = "[Orca: this conversation's code work belongs to worker dispatch:"
  if (line.startsWith(unread)) {
    const rest = ", whose state can't be read now. Send follow-ups on this work to it with `"
    const cut = line.indexOf(rest)
    const id = cut === -1 ? '' : line.slice(unread.length, cut)
    const expect = `[Orca: this conversation's code work belongs to worker dispatch:${id}, whose state can't be read now. Send follow-ups on this work to it with \`${BOT_ORCA_CLI} orchestration send --to dispatch:${id}\`; a new, unrelated request may start a new worker.]`
    return id.length > 0 && !id.includes('`') && line === expect ? end + 1 : null
  }
  const remote =
    '. Its server takes no follow-ups for it, so start a new worker in its workspace: `'
  const remoteAt = line.indexOf(remote)
  if (remoteAt > WORK_NOTE_PREFIX.length) {
    const command = `${BOT_ORCA_CLI} orchestration worker-start --on `
    const tail = " --spec '...'" + '`.' + ']'
    const args = line.slice(remoteAt + remote.length, line.endsWith(tail) ? -tail.length : 0)
    return line.endsWith(tail) &&
      args.startsWith(command) &&
      !line.slice(WORK_NOTE_PREFIX.length, remoteAt).includes(']')
      ? end + 1
      : null
  }
  const send = '. Send follow-ups on this work to it with `'
  const sendAt = line.indexOf(send)
  if (
    sendAt <= WORK_NOTE_PREFIX.length ||
    !line.endsWith('`; a new, unrelated request may start a new worker.]')
  ) {
    return null
  }
  const who = line.slice(WORK_NOTE_PREFIX.length, sendAt)
  const command = line.slice(sendAt + send.length, line.lastIndexOf('`'))
  return who.length > 0 &&
    !who.includes('[') &&
    command.startsWith(`${BOT_ORCA_CLI} orchestration send --to dispatch:`) &&
    command.length > `${BOT_ORCA_CLI} orchestration send --to dispatch:`.length
    ? end + 1
    : null
}

export function botWorkTurnNote({ row, worker, workspace }: BotWorkCheck): string {
  const send = (dispatchId: string) =>
    `\`${BOT_ORCA_CLI} orchestration send --to dispatch:${dispatchId}\``
  if (!worker) {
    return `[Orca: this conversation's code work belongs to worker dispatch:${row.dispatchId}, whose state can't be read now. Send follow-ups on this work to it with ${send(row.dispatchId)}; a new, unrelated request may start a new worker.]`
  }
  const where = workspace ? ` in ${cleanBotWorkText(workspace.name)}` : ''
  const on = worker.hostName ? ` on ${cleanBotWorkText(worker.hostName)}` : ''
  const who = `worker "${cleanBotWorkText(worker.title)}"${worker.agent ? ` (${worker.agent})` : ''}${where}${on}, ${worker.idle ? 'idle' : STATE_WORDS[worker.state]}`
  if (worker.host !== 'local' && !sessionWorkerIsRunning(worker)) {
    // A paired server refuses `send` to a finished worker.
    const worktree = worker.worktreeId ? ` --worktree id:${worker.worktreeId}` : ''
    return `[Orca: this conversation's code work belongs to ${who}. Its server takes no follow-ups for it, so start a new worker in its workspace: \`${BOT_ORCA_CLI} orchestration worker-start --on ${quoteArgument(cleanBotWorkText(worker.hostName ?? worker.host))}${worktree} --spec '...'\`.]`
  }
  return `[Orca: this conversation's code work belongs to ${who}. Send follow-ups on this work to it with ${send(worker.dispatchId)}; a new, unrelated request may start a new worker.]`
}

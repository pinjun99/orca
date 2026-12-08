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
const WORKER_STATES = ['idle', ...Object.values(STATE_WORDS)].toSorted(
  (left, right) => right.length - left.length
)

function cleanedWorkText(text: string): boolean {
  const cleaned = cleanBotWorkText(text)
  if (cleaned === text) {
    return true
  }
  // trim() runs before the 120-cut, so the cut can leave the space it landed on.
  if (cleaned !== text.trimEnd() || text.trimStart() !== text || text.length > 120) {
    return false
  }
  const trailing = text.slice(cleaned.length)
  return trailing === ' ' && (text.length === 120 || text.length === 119)
}

const REMOTE_STATES = new Set(['finished', 'finished with a failure', 'no longer running'])

/** `worker "<title>"` plus the optional agent, workspace, host, and state this build writes. */
function producerWorkerDescription(who: string): string | null {
  const state = WORKER_STATES.find((word) => who.endsWith(`, ${word}`))
  if (!state || !who.startsWith('worker "')) {
    return null
  }
  const body = who.slice('worker "'.length, -`, ${state}`.length)
  const quote = body.indexOf('"')
  if (quote === -1 || !cleanedWorkText(body.slice(0, quote))) {
    return null
  }
  let rest = body.slice(quote + 1)
  if (rest.startsWith(' (')) {
    const close = rest.indexOf(')')
    if (close < 3) {
      return null
    }
    rest = rest.slice(close + 1)
  }
  if (rest.length === 0 || (rest.startsWith(' on ') && cleanedWorkText(rest.slice(4)))) {
    return state
  }
  if (!rest.startsWith(' in ')) {
    return null
  }
  const place = rest.slice(4)
  if (cleanedWorkText(place)) {
    return state
  }
  let at = 0
  for (;;) {
    const hit = place.indexOf(' on ', at)
    if (hit === -1) {
      return null
    }
    if (cleanedWorkText(place.slice(0, hit)) && cleanedWorkText(place.slice(hit + 4))) {
      return state
    }
    at = hit + 1
  }
}

function producerSendCommand(command: string): boolean {
  const prefix = `${BOT_ORCA_CLI} orchestration send --to dispatch:`
  const id = command.startsWith(prefix) ? command.slice(prefix.length) : ''
  return id.length > 0 && !/[\s`]/.test(id)
}

function unquoteHost(args: string): string | null {
  if (!args.startsWith('"') || !args.endsWith('"') || args.length < 2) {
    return null
  }
  let out = ''
  const inner = args.slice(1, -1)
  for (let i = 0; i < inner.length; i += 1) {
    const char = inner[i]!
    if (char !== '\\') {
      out += char
      continue
    }
    const next = inner[++i]
    if (next === undefined || !'"\\$`'.includes(next)) {
      return null
    }
    out += next
  }
  return out
}

function producerRemoteCommand(command: string): boolean {
  const prefix = `${BOT_ORCA_CLI} orchestration worker-start --on `
  const tail = " --spec '...'"
  if (!command.startsWith(prefix) || !command.endsWith(tail)) {
    return false
  }
  const args = command.slice(prefix.length, -tail.length)
  const marker = ' --worktree id:'
  let hostArg = args
  let worktree: string | null = null
  if (args.startsWith('"')) {
    const quoteEnd = args.lastIndexOf('"')
    const after = quoteEnd <= 0 ? args : args.slice(quoteEnd + 1)
    if (quoteEnd <= 0 || (after.length > 0 && !after.startsWith(marker))) {
      return false
    }
    hostArg = args.slice(0, quoteEnd + 1)
    worktree = after.length === 0 ? null : after.slice(marker.length)
  } else {
    const at = args.lastIndexOf(marker)
    if (at !== -1) {
      hostArg = args.slice(0, at)
      worktree = args.slice(at + marker.length)
    }
  }
  // Verbatim between ` --worktree id:` and ` --spec '...'`; a path may contain spaces.
  if (worktree !== null && worktree.length === 0) {
    return false
  }
  const host = hostArg.startsWith('"') ? unquoteHost(hostArg) : hostArg
  return host !== null && quoteArgument(host) === hostArg && cleanedWorkText(host)
}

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
    const tail = '`.]'
    if (!line.endsWith(tail)) {
      return null
    }
    const who = line.slice(WORK_NOTE_PREFIX.length, remoteAt)
    const command = line.slice(remoteAt + remote.length, -tail.length)
    const state = producerWorkerDescription(who)
    return state !== null && REMOTE_STATES.has(state) && producerRemoteCommand(command)
      ? end + 1
      : null
  }
  const send = '. Send follow-ups on this work to it with `'
  const sendAt = line.indexOf(send)
  const localTail = '`; a new, unrelated request may start a new worker.]'
  if (sendAt <= WORK_NOTE_PREFIX.length || !line.endsWith(localTail)) {
    return null
  }
  const who = line.slice(WORK_NOTE_PREFIX.length, sendAt)
  const command = line.slice(sendAt + send.length, -localTail.length)
  return producerWorkerDescription(who) !== null && producerSendCommand(command) ? end + 1 : null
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

import { expect, it } from 'vitest'
import { botIdleItemsNote } from '../bots/bot-active-work'
import { lookAroundIdleItemFacts } from '../bots/bot-look-around-prompt'
import { botRecentChatsSection } from '../bots/bot-recent-chats'
import { botTurnAskerLine } from '../bots/bot-turn-audience'
import { botLaunchedTurnRules, withBotRulesUpdate } from '../bots/bot-turn-rules-update'
import {
  botMemoryTopicsUpdateText,
  botMemoryUpdateText,
  botSoulUpdateText
} from '../bots/bot-turn-memory-update'
import { botNeedsYouInChatNote } from '../bots/bot-unanswered-question-note'
import { BOT_UNANSWERED_QUESTION_NOTE } from '../bots/bot-unanswered-question-note'
import { BOT_ORCA_CLI, botRulesBlock } from '../bots/bot-preamble'
import { botWorkTurnNote } from '../bots/bot-work-turn-note'
import type { BotWorkCheck } from '../bots/bot-work-types'
import { stripLeadingOrcaContextBlocks } from './antigravity-transcript-orca-notes'

const idleNote = () => {
  const note = botIdleItemsNote(
    new Map(),
    'session',
    [{ number: 3, key: 'working', chatId: 'chat' }],
    () => 'session'
  )
  if (!note) {
    throw new Error('no idle-item note')
  }
  return note.text
}

const rulesUpdate = (tail: string) => {
  const plan = withBotRulesUpdate(
    botLaunchedTurnRules({
      block: botRulesBlock('claude'),
      name: 'Ada',
      delivered: false,
      recorded: null,
      rebuilt: false
    }),
    undefined,
    { text: tail, given: () => {} },
    () => {}
  )
  if (!plan?.text?.endsWith(`\n\n${tail}`)) {
    throw new Error('rules update fixture')
  }
  return plan.text.slice(0, -`\n\n${tail}`.length)
}

it('strips only Orca ride-along notes, including ones glued to the next block', () => {
  const idle = idleNote()
  const memory = botMemoryUpdateText(null, 'prefer ships on Friday')
  if (!memory) {
    throw new Error('no memory update')
  }
  const recent = botRecentChatsSection(
    'Ada',
    [
      {
        id: 'chat-1',
        title: 'Deploy',
        lastActivityAt: 1_800_000_000_000,
        lastSaid: 'done',
        workers: [],
        self: false
      }
    ],
    1_800_000_000_000
  )
  if (!recent) {
    throw new Error('no recent chats')
  }
  const needsYou = botNeedsYouInChatNote(new Map(), 'chat', [
    { number: 4, key: 'k', chatId: 'chat', line: '#4 "ship" asks: "when?"' }
  ])
  if (!needsYou) {
    throw new Error('no needs-you note')
  }
  const soul = botSoulUpdateText('Be terse.')
  const mail = '──── From: STRUCTWORKER_1 status'
  const rules = rulesUpdate('Please deploy')
  const topics = botMemoryTopicsUpdateText(
    new Map(),
    new Map([['notes.md', { fingerprint: 'fp', text: 'hello' }]])
  )
  if (!topics) {
    throw new Error('no topic update')
  }
  const asker = botTurnAskerLine(
    { kind: 'teammates', people: [{ accountId: 'acct', name: 'Sam' }] },
    null
  )
  if (!asker) {
    throw new Error('no asker line')
  }
  const work = botWorkTurnNote({
    row: {
      rowId: 'row',
      generation: 1,
      botId: 'bot',
      address: { source: 'chat', externalId: 'chat-1' },
      taskId: 'task',
      dispatchId: 'disp-1',
      host: 'local',
      current: true,
      askedInApp: true,
      createdAt: 1,
      closedAt: null,
      closeReason: null
    },
    worker: null,
    workspace: null
  } satisfies BotWorkCheck)
  const facts = lookAroundIdleItemFacts([
    { number: 3, title: 'Ship', chat: { id: 'c', kind: 'home', title: null } }
  ])
  const strip = stripLeadingOrcaContextBlocks
  expect([
    strip(`[Orca: staging only]\n\nPlease deploy`),
    strip(`${BOT_UNANSWERED_QUESTION_NOTE}\n\n  Please deploy`),
    strip(`${idle}${mail}`),
    strip(`${idle}\nPlease deploy`),
    strip(`${BOT_UNANSWERED_QUESTION_NOTE}\n\n${idle}\n\nPlease deploy`),
    strip(`${rules}${mail}`).startsWith(mail),
    strip(`${rules}\nPlease deploy`),
    strip(`${memory}Please deploy`),
    strip(`${memory}\nPlease deploy`),
    strip(`${recent.text}${mail}`).startsWith(mail),
    strip(`${needsYou.text}${mail}`).startsWith(mail),
    strip(`${needsYou.text}\nPlease deploy`),
    strip(`${topics}${mail}`).startsWith(mail),
    strip(`${asker}${mail}`).startsWith(mail),
    strip(`${work}${mail}`).startsWith(mail),
    strip(`${facts}${mail}`).startsWith(mail),
    strip(soul),
    strip(`${soul}\n\nPlease deploy`),
    strip(BOT_UNANSWERED_QUESTION_NOTE)
  ]).toEqual([
    `[Orca: staging only]\n\nPlease deploy`,
    '  Please deploy',
    mail,
    'Please deploy',
    'Please deploy',
    true,
    'Please deploy',
    'Please deploy',
    'Please deploy',
    true,
    true,
    'Please deploy',
    true,
    true,
    true,
    true,
    soul,
    `${soul}\n\nPlease deploy`,
    BOT_UNANSWERED_QUESTION_NOTE
  ])
})

it('strips a changed topic whose read-it suffix is glued onto the next line', () => {
  const changed = botMemoryTopicsUpdateText(
    new Map([['plan.md', { fingerprint: 'a', text: null }]]),
    new Map([['plan.md', { fingerprint: 'b', text: null }]])
  )
  const fenced = botMemoryTopicsUpdateText(
    new Map([['plan.md', { fingerprint: 'a', text: '- ships on Friday' }]]),
    new Map([['plan.md', { fingerprint: 'b', text: '- ships on Monday' }]])
  )
  if (
    !changed?.endsWith('Changed: memory/plan.md, read it if relevant') ||
    !fenced?.includes('Changed: memory/plan.md\n') ||
    !fenced.includes('Added:\n')
  ) {
    throw new Error('changed topic fixture')
  }
  expect(stripLeadingOrcaContextBlocks(`${changed}continue\nwith deployment`)).toBe(
    'continue\nwith deployment'
  )
  expect(stripLeadingOrcaContextBlocks(`${fenced}\n\nPlease deploy`)).toBe('Please deploy')
})

it('keeps a deleted memory name that does not end on the .md boundary', () => {
  const deleted = botMemoryTopicsUpdateText(
    new Map([['old.md', { fingerprint: 'fp', text: 'hello' }]]),
    new Map()
  )
  if (!deleted?.endsWith('Deleted: memory/old.md')) {
    throw new Error('deleted topic fixture')
  }
  const glued = `${deleted}Please deploy\n  after approval`
  expect(stripLeadingOrcaContextBlocks(glued)).toBe(glued)
  expect(stripLeadingOrcaContextBlocks(`${deleted}\nPlease deploy`)).toBe('Please deploy')
})

it('keeps a deleted topic line when an earlier .md could end the name', () => {
  const deleted = botMemoryTopicsUpdateText(
    new Map([['old.md', { fingerprint: 'fp', text: 'hello' }]]),
    new Map()
  )
  const dotted = botMemoryTopicsUpdateText(
    new Map([['my.notes.md', { fingerprint: 'fp', text: 'hello' }]]),
    new Map()
  )
  const doubled = botMemoryTopicsUpdateText(
    new Map([['foo.md.md', { fingerprint: 'fp', text: 'hello' }]]),
    new Map()
  )
  if (
    !deleted?.endsWith('Deleted: memory/old.md') ||
    !dotted?.endsWith('Deleted: memory/my.notes.md') ||
    !doubled?.endsWith('Deleted: memory/foo.md.md')
  ) {
    throw new Error('deleted topic fixture')
  }
  const asked = 'Please update README.md\nKeep the examples'
  const glued = `${deleted}${asked}`
  const doubledLine = `${doubled}\nPlease deploy`
  expect(stripLeadingOrcaContextBlocks(glued)).toBe(glued)
  expect(stripLeadingOrcaContextBlocks(`${deleted}\n${asked}`)).toBe(asked)
  expect(stripLeadingOrcaContextBlocks(`${dotted}\nPlease deploy`)).toBe('Please deploy')
  expect(stripLeadingOrcaContextBlocks(doubledLine)).toBe(doubledLine)
})

it('keeps a user line that only resembles a work-routing note', () => {
  const row = {
    rowId: 'row',
    generation: 1,
    botId: 'bot',
    address: { source: 'chat' as const, externalId: 'chat-1' },
    taskId: 'task',
    dispatchId: 'disp-1',
    host: 'local',
    current: true,
    askedInApp: true,
    createdAt: 1,
    closedAt: null,
    closeReason: null
  }
  const local = botWorkTurnNote({
    row,
    worker: {
      dispatchId: 'disp-1',
      taskId: 'task',
      title: 'Ship the release',
      agent: 'claude',
      state: 'working',
      stopped: false,
      startFailed: false,
      host: 'local',
      hostName: null,
      worktreeId: null,
      startedAt: 1,
      settledAt: null
    },
    workspace: { name: 'orca', branch: 'main', head: 'abc', pullRequest: null }
  })
  const remote = botWorkTurnNote({
    row: { ...row, dispatchId: 'disp-2', host: 'env-1' },
    worker: {
      dispatchId: 'disp-2',
      taskId: 'task',
      title: 'Ship the release',
      agent: 'claude',
      state: 'completed',
      stopped: false,
      startFailed: false,
      host: 'env-1',
      hostName: 'Build Box',
      worktreeId: 'wt-1',
      startedAt: 1,
      settledAt: 2
    },
    workspace: null
  })
  const near = `[Orca: this conversation's code work belongs to the release script. Send follow-ups on this work to it with \`${BOT_ORCA_CLI} orchestration send --to dispatch:abc\`; a new, unrelated request may start a new worker.]\nPlease deploy`
  const remoteNear = `[Orca: this conversation's code work belongs to the release script. Its server takes no follow-ups for it, so start a new worker in its workspace: \`${BOT_ORCA_CLI} orchestration worker-start --on host --spec '...'\`.]\nPlease deploy`
  expect([
    stripLeadingOrcaContextBlocks(near),
    stripLeadingOrcaContextBlocks(remoteNear),
    stripLeadingOrcaContextBlocks(`${local}\nPlease deploy`),
    stripLeadingOrcaContextBlocks(`${remote}\nPlease deploy`)
  ]).toEqual([near, remoteNear, 'Please deploy', 'Please deploy'])
})

it('strips a remote work note whose worktree id contains spaces', () => {
  const row = {
    rowId: 'row',
    generation: 1,
    botId: 'bot',
    address: { source: 'chat' as const, externalId: 'chat-1' },
    taskId: 'task',
    dispatchId: 'disp-2',
    host: 'env-1',
    current: true,
    askedInApp: true,
    createdAt: 1,
    closedAt: null,
    closeReason: null
  }
  const worker = {
    dispatchId: 'disp-2',
    taskId: 'task',
    title: 'Ship the release',
    agent: 'claude',
    state: 'completed' as const,
    stopped: false,
    startFailed: false,
    host: 'env-1',
    hostName: 'Build Box',
    worktreeId: 'repo::/home/me/My Project',
    startedAt: 1,
    settledAt: 2
  }
  const quotedHost = botWorkTurnNote({ row, worker, workspace: null })
  const plainHost = botWorkTurnNote({
    row,
    worker: { ...worker, hostName: null },
    workspace: null
  })
  expect(quotedHost).toContain("--worktree id:repo::/home/me/My Project --spec '...'")
  expect(plainHost).toContain("--worktree id:repo::/home/me/My Project --spec '...'")
  expect([
    stripLeadingOrcaContextBlocks(`${quotedHost}\nPlease deploy`),
    stripLeadingOrcaContextBlocks(`${plainHost}\nPlease deploy`)
  ]).toEqual(['Please deploy', 'Please deploy'])
})

it('strips a work note whose truncated title keeps a trailing space', () => {
  const title = `${'A'.repeat(119)} extra`
  const note = botWorkTurnNote({
    row: {
      rowId: 'row',
      generation: 1,
      botId: 'bot',
      address: { source: 'chat', externalId: 'chat-1' },
      taskId: 'task',
      dispatchId: 'disp-1',
      host: 'local',
      current: true,
      askedInApp: true,
      createdAt: 1,
      closedAt: null,
      closeReason: null
    },
    worker: {
      dispatchId: 'disp-1',
      taskId: 'task',
      title,
      agent: 'claude',
      state: 'working',
      stopped: false,
      startFailed: false,
      host: 'local',
      hostName: null,
      worktreeId: null,
      startedAt: 1,
      settledAt: null
    },
    workspace: { name: 'orca', branch: 'main', head: 'abc', pullRequest: null }
  })
  const quoted = note.slice(note.indexOf('worker "') + 'worker "'.length)
  const shown = quoted.slice(0, quoted.indexOf('"'))
  expect(shown).toBe(`${'A'.repeat(119)} `)
  expect(stripLeadingOrcaContextBlocks(`${note}\nPlease deploy`)).toBe('Please deploy')
})

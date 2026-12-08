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
import { botRulesBlock } from '../bots/bot-preamble'
import { botWorkTurnNote } from '../bots/bot-work-turn-note'
import type { BotWorkCheck } from '../bots/bot-work-types'
import { stripLeadingOrcaContextBlocks } from './antigravity-transcript-prompt-digests'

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

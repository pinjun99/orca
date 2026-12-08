import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import { acpDispatchPrompt } from '../acp/turns/acp-prompt-content'
import { botIdleItemsNote } from '../bots/bot-active-work'
import { BOT_FIRST_RUN_RULES } from '../bots/bot-preamble'
import { botMemoryTopicsUpdateText, botMemoryUpdateText } from '../bots/bot-turn-memory-update'
import { digestAntigravityText } from './antigravity-transcript-prompt-digests'
import { stripLeadingOrcaContextBlocks } from './antigravity-transcript-orca-notes'
import {
  findAntigravityReconcileMatchedPrefix,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'
import { BOT_UNANSWERED_QUESTION_NOTE } from '../bots/bot-unanswered-question-note'
import { prependedContextOf } from '../native-chat/agent-session-wire/delivery/structured-agent-session-handover-dispatch'
import { structuredAgentSessionRideAlong } from '../native-chat/agent-session-wire/structured-agent-session-ride-along'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import { legacyItemBody } from '../native-chat/agent-session-journal/history-import/journal-replacement-items'
import { LEGACY_IMPORT_BLOCK_LIMITS } from '../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCompletedNativeTurn,
  setupAntigravityReconcileHarness,
  TEST_NOW,
  TEST_PROVIDER_SESSION_ID
} from './antigravity-transcript-reconcile.test-fixture'

afterEach(cleanupAntigravityReconcileHarnesses)

type Harness = Awaited<ReturnType<typeof setupAntigravityReconcileHarness>>
type Journal = Awaited<ReturnType<Harness['openForWrite']>>

const MAIL_FROM: AgentMessageSource = { kind: 'agent', senders: [], orchestration: null }

const at = (seconds: number) => new Date(TEST_NOW + seconds * 1000).toISOString()

const userLine = (stepIndex: number, request: string) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    created_at: at(stepIndex),
    content: `<USER_REQUEST>\n${request}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: ${at(stepIndex)}.\n</ADDITIONAL_METADATA>`
  })

const replyLine = (stepIndex: number, text: string) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: at(stepIndex),
    model: 'gemini-4-neon-high',
    content: text
  })

/** The `<USER_REQUEST>` agy 1.5.25 writes for Orca's prompt: its text blocks joined with nothing
 *  between them, images and U+200B dropped (observed over `agy acp`). */
async function agyRecordedRequest(
  journal: Journal,
  sessionId: string,
  cwd: string,
  own: AgentJournalMessageItem,
  source: { kind: string } | undefined,
  context: string
): Promise<string> {
  const plan = { text: context, given: () => {} }
  const submission: AgentJournalSubmission = {
    clientMessageId: 'send',
    fence: 1,
    payloadFingerprint: 'fingerprint',
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    ...(source ? { source } : {}),
    submittedAt: 1,
    resolvedAt: null
  }
  const rideAlong = structuredAgentSessionRideAlong(
    { sessionId, journal, turnContext: { plan: async () => plan, launchUpdate: async () => plan } },
    submission,
    own
  )
  await rideAlong.claim(1, AGENT_JOURNAL_THREAD_SCOPE)
  const sent = rideAlong.outgoing(own)
  const blocks = await acpDispatchPrompt(
    sent,
    {
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      connection: {
        initialize: async () => ({
          protocolVersion: 1,
          agentCapabilities: { promptCapabilities: { image: true } }
        })
      },
      cwd
    },
    prependedContextOf(own, sent)
  )
  if (!Array.isArray(blocks)) {
    throw new Error('prompt refused')
  }
  return blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('')
    .replaceAll('\u200b', '')
}

async function seedRoomTurns(harness: Harness, sessionId: string) {
  const idle = botIdleItemsNote(
    new Map(),
    sessionId,
    [{ number: 3, key: 'working', chatId: 'chat-1' }],
    () => sessionId
  )
  if (!idle) {
    throw new Error('no idle-item note')
  }
  const turns: {
    own: AgentJournalMessageItem
    source?: { kind: string }
    context: string
  }[] = [
    // Agent mail gets Orca's context as its own leading block.
    {
      own: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Message from worker w1:\nItem 3 is done.' }],
        from: MAIL_FROM
      },
      source: { kind: 'agent' },
      context: idle.text
    },
    // agy takes no TIFF inline, so the image goes as an `@path` text block after the words.
    {
      own: {
        kind: 'message',
        role: 'user',
        blocks: [
          { type: 'text', text: 'And this scan?' },
          { type: 'image-ref', path: join(harness.root, 'scan.tiff') }
        ]
      },
      source: { kind: 'user' },
      context: 'Linked skills changed: /deploy-preview is gone.'
    }
  ]
  const live = await harness.openForWrite()
  const requests: string[] = []
  for (const [index, turn] of turns.entries()) {
    requests.push(
      await agyRecordedRequest(live, sessionId, harness.root, turn.own, turn.source, turn.context)
    )
    await seedCompletedNativeTurn(live, {
      sessionId,
      clientMessageId: `op-${index + 1}`,
      prompt: turn.own,
      reply: `Reply ${index + 1}.`,
      turnIndex: index + 1
    })
  }
  const cursor = live.cursor()
  await live.close()
  const transcript = requests.flatMap((request, index) => [
    userLine(index * 2, request),
    replyLine(index * 2 + 1, `Reply ${index + 1}.`)
  ])
  return { requests, transcript, cursor }
}

const userItemIds = (items: Awaited<ReturnType<Harness['readItems']>>) =>
  items.flatMap((item) =>
    item.body.kind === 'message' && item.body.role === 'user' ? [item.itemId] : []
  )

it('backfills a transcript user step without its prepended Orca note', async () => {
  const sessionId = 'session-60491-orca-note'
  const harness = await setupAntigravityReconcileHarness(sessionId)
  const asked = 'Please check the deploy'
  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Hello',
    reply: 'Hi there.',
    turnIndex: 1
  })
  await live.close()
  await harness.writeTranscript([
    userLine(0, `${BOT_UNANSWERED_QUESTION_NOTE}\n\nHello`),
    replyLine(1, 'Hi there.'),
    userLine(2, `${BOT_UNANSWERED_QUESTION_NOTE}\n\n${asked}`),
    replyLine(3, 'Deploy is green.')
  ])

  const reopened = await harness.openAtRest()
  const users = (await harness.readItems(reopened.journal)).flatMap((item) => {
    if (item.body.kind !== 'message' || item.body.role !== 'user') {
      return []
    }
    const text = item.body.blocks
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
    return [{ itemId: item.itemId, text }]
  })
  expect(users).toEqual([
    { itemId: 'orca:msg-1', text: 'Hello' },
    {
      itemId: 'legacy:antigravity:agy-conv-57551:step%3A2',
      text: asked
    }
  ])
})

it('keeps native turns whose Orca context went to agy as separate blocks', async () => {
  const sessionId = 'session-59497-context-blocks'
  const harness = await setupAntigravityReconcileHarness(sessionId)
  const { requests, transcript, cursor } = await seedRoomTurns(harness, sessionId)
  expect(requests[0]).toContain('so it counts.]\n\nMessage from worker w1:\nItem 3 is done.')
  expect(requests[1]).toMatch(/is gone\.\n\nAnd this scan\?\n@\S+scan\.tiff$/)

  await harness.writeTranscript(transcript)
  const reopened = await harness.openAtRest()
  expect(reopened.journal.cursor()).toEqual(cursor)
  expect(userItemIds(await harness.readItems(reopened.journal))).toEqual(['orca:op-1', 'orca:op-2'])
})

it('does not rewind a native turn after a long legacy row that still stores the prefixed prompt', async () => {
  const sessionId = 'session-60491-legacy-bounded-prefix'
  const harness = await setupAntigravityReconcileHarness(sessionId)
  const asked = `Please check the deploy\n${'x'.repeat(20_000)}`
  const raw = `${BOT_UNANSWERED_QUESTION_NOTE}\n\n${asked}`
  const stored = legacyItemBody(
    {
      id: 'step:0',
      role: 'user',
      blocks: [{ type: 'text', text: raw }],
      timestamp: null,
      source: 'transcript'
    },
    LEGACY_IMPORT_BLOCK_LIMITS
  )
  const storedText =
    stored.kind === 'message'
      ? stored.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
      : ''
  const live = await harness.openForWrite()
  const legacy = await live.appendItem(
    {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId: TEST_PROVIDER_SESSION_ID,
      recordId: 'step:0'
    },
    stored,
    { fence: 0, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const native = await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-native',
    prompt: 'Ship the release',
    reply: 'Shipped.',
    turnIndex: 2
  })
  const cursor = live.cursor()
  await live.close()
  await harness.writeTranscript([
    userLine(0, raw),
    replyLine(1, 'Noted.'),
    userLine(2, 'Ship the release'),
    replyLine(3, 'Shipped.')
  ])

  const reopened = await harness.openAtRest()
  const items = await harness.readItems(reopened.journal)
  const textOf = (itemId: string) => {
    const item = items.find((entry) => entry.itemId === itemId)
    if (!item || item.body.kind !== 'message') {
      return null
    }
    return item.body.blocks
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
  }
  expect(reopened.journal.cursor()).toEqual(cursor)
  expect(textOf(legacy.itemId)).toBe(storedText)
  expect(textOf(native.userItem.itemId)).toBe('Ship the release')
  expect(items.some((item) => item.body.kind === 'status')).toBe(false)
})

it('keeps long native turns when a known note is glued with one newline or none', async () => {
  const sessionId = 'session-60491-glued-note-long-native'
  const harness = await setupAntigravityReconcileHarness(sessionId)
  const asked = `Please check the deploy\n${'y'.repeat(20_000)}`
  const shipped = `Ship the release\n${'z'.repeat(20_000)}`
  const live = await harness.openForWrite()
  const first = await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-long',
    prompt: asked,
    reply: 'Checked.',
    turnIndex: 1
  })
  const second = await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-next',
    prompt: shipped,
    reply: 'Shipped.',
    turnIndex: 2
  })
  const cursor = live.cursor()
  await live.close()
  await harness.writeTranscript([
    userLine(0, `${BOT_UNANSWERED_QUESTION_NOTE}\n${asked}`),
    replyLine(1, 'Checked.'),
    userLine(2, `${BOT_UNANSWERED_QUESTION_NOTE}${shipped}`),
    replyLine(3, 'Shipped.')
  ])

  const reopened = await harness.openAtRest()
  const items = await harness.readItems(reopened.journal)
  expect(reopened.journal.cursor()).toEqual(cursor)
  expect(userItemIds(items)).toEqual([first.userItem.itemId, second.userItem.itemId])
  expect(items.some((item) => item.body.kind === 'status')).toBe(false)
})

it('keeps a native turn when a deleted topic is glued to a request that ends in .md', async () => {
  const sessionId = 'session-60491-glued-deleted-topic'
  const harness = await setupAntigravityReconcileHarness(sessionId)
  const deleted = botMemoryTopicsUpdateText(
    new Map([['old.md', { fingerprint: 'fp', text: 'hello' }]]),
    new Map()
  )
  if (!deleted?.endsWith('Deleted: memory/old.md')) {
    throw new Error('deleted topic fixture')
  }
  const asked = `Please update README.md\nKeep the examples\n${'q'.repeat(20_000)}`
  const shipped = `Ship the release\n${'r'.repeat(20_000)}`
  const live = await harness.openForWrite()
  const first = await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-readme',
    prompt: asked,
    reply: 'Updated.',
    turnIndex: 1
  })
  const second = await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-ship',
    prompt: shipped,
    reply: 'Shipped.',
    turnIndex: 2
  })
  const cursor = live.cursor()
  await live.close()
  await harness.writeTranscript([
    userLine(0, `${deleted}${asked}`),
    replyLine(1, 'Updated.'),
    userLine(2, shipped),
    replyLine(3, 'Shipped.')
  ])

  const reopened = await harness.openAtRest()
  const items = await harness.readItems(reopened.journal)
  expect(reopened.journal.cursor()).toEqual(cursor)
  expect(userItemIds(items)).toEqual([first.userItem.itemId, second.userItem.itemId])
  expect(items.some((item) => item.body.kind === 'status')).toBe(false)
})

function reconcilePrefix(prompt: string, transcriptText: string): number {
  const stripped = stripLeadingOrcaContextBlocks(transcriptText)
  const journal: AntigravityJournalTurn = {
    userItemId: 'orca:msg',
    userTextDigest: digestAntigravityText(prompt),
    userTextLength: prompt.length,
    userTextEmpty: false,
    hasNonText: false,
    importedOnly: false,
    hasAssistText: false,
    assistTextDigest: null,
    startPosition: { sequence: 1, sequenceIndex: 0 },
    endPosition: { sequence: 1, sequenceIndex: 0 },
    turnItemIds: new Set(),
    unansweredSteer: false
  }
  const transcript: AntigravityTranscriptTurn = {
    user: {
      recordId: 'step:0',
      role: 'user',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: transcriptText }] },
      bodyDigest: 'unused',
      fullText: transcriptText,
      boundedText: transcriptText,
      ...(stripped !== transcriptText ? { strippedFullText: stripped } : {})
    },
    assistants: [],
    hasAssistText: false,
    fullAssistDigest: null,
    boundedAssistDigest: null
  }
  return findAntigravityReconcileMatchedPrefix([journal], [transcript])
}

it('does not match a user-typed deletion line that has no memory-update header', () => {
  expect(reconcilePrefix('continue', 'Deleted: memory/plan.mdcontinue')).toBe(0)
})

it('does not match a request that quotes a deletion line after a real topics note', () => {
  const topics = botMemoryTopicsUpdateText(
    new Map(),
    new Map([['notes.md', { fingerprint: 'fp', text: 'hello' }]])
  )
  if (!topics?.includes('New: memory/notes.md, read it if relevant')) {
    throw new Error('topics fixture')
  }
  const request = 'Please explain this line:\nDeleted: memory/plan.mdcontinue'
  expect(reconcilePrefix('continue', `${topics}\n\n${request}`)).toBe(0)
})

it('matches a glued deletion after earlier notes and a new topic entry', () => {
  const topics = botMemoryTopicsUpdateText(
    new Map([['plan.md', { fingerprint: 'old', text: 'plan' }]]),
    new Map([['notes.md', { fingerprint: 'new', text: 'hello' }]])
  )
  const memory = botMemoryUpdateText(null, 'prefer ships on Friday')
  if (
    !topics?.includes('New: memory/notes.md, read it if relevant') ||
    !topics.endsWith('Deleted: memory/plan.md') ||
    !memory
  ) {
    throw new Error('topics fixture')
  }
  const prompt = 'continue'
  const glued = `${topics}${prompt}`
  expect(stripLeadingOrcaContextBlocks(`${memory}\n\n${glued}`)).toBe(
    `Deleted: memory/plan.md${prompt}`
  )
  expect(reconcilePrefix(prompt, `${memory}\n\n${glued}`)).toBe(1)
  expect(reconcilePrefix(prompt, `${BOT_FIRST_RUN_RULES}\n\n${glued}`)).toBe(1)
  expect(reconcilePrefix(prompt, `${BOT_FIRST_RUN_RULES}\n\n${memory}\n\n${glued}`)).toBe(1)
})

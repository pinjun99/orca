// A deleted memory topic glued onto the person's words, after any earlier ride-along notes.

import {
  BOT_MEMORY_TOPICS_CHANGED,
  leadingBotMemoryUpdateEnd
} from '../bots/bot-turn-memory-update'
import { leadingRecognizedOrcaNoteEnd } from './antigravity-transcript-orca-notes'
import { digestAntigravityText } from './antigravity-transcript-prompt-digests'

const DELETED_TOPIC_GLUE = 'Deleted: memory/'
const TOPICS_HEADER = `${BOT_MEMORY_TOPICS_CHANGED}\n`

/**
 * The person's words follow the first `.md` of a deletion the topics parser did not split off.
 * The header may follow other notes. The prefix through that `.md` must be the topics note, and
 * the deletion its last entry, so a request that merely quotes a deletion line does not match.
 */
export function matchesDeletedTopicGlue(
  transcriptText: string,
  journalDigest: string,
  journalLength: number
): boolean {
  const offset = transcriptText.length - journalLength
  const lineStart = transcriptText.lastIndexOf('\n', Math.max(0, offset - 1)) + 1
  const stem = transcriptText.slice(lineStart + DELETED_TOPIC_GLUE.length, offset - '.md'.length)
  if (
    journalLength === 0 ||
    offset < '.md'.length ||
    !transcriptText.startsWith('.md', offset - '.md'.length) ||
    !transcriptText.startsWith(DELETED_TOPIC_GLUE, lineStart) ||
    stem.includes('.md') ||
    stem.includes('/') ||
    stem.includes('\\') ||
    digestAntigravityText(transcriptText.slice(offset)) !== journalDigest
  ) {
    return false
  }
  let cursor = 0
  while (cursor < offset && !transcriptText.startsWith(TOPICS_HEADER, cursor)) {
    const end = leadingRecognizedOrcaNoteEnd(transcriptText.slice(cursor))
    if (end === null || cursor + end > offset) {
      return false
    }
    cursor += end
  }
  const topics = transcriptText.slice(cursor, offset)
  return (
    transcriptText.startsWith(TOPICS_HEADER, cursor) &&
    leadingBotMemoryUpdateEnd(topics) === topics.length
  )
}

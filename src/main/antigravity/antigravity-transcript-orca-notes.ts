// Drops ride-along notes this build's producers prepend. A person's own "[Orca: ...]" line stays.

import {
  BOT_NOTHING_LIVE_NOTE,
  leadingBotIdleItemsNoteEnd,
  leadingBotLiveWorkNoteEnd
} from '../bots/bot-idle-items-note'
import { leadingLookAroundIdleFactsEnd } from '../bots/bot-look-around-prompt'
import { BOT_FIRST_RUN_RULES } from '../bots/bot-preamble'
import { leadingBotRecentChatsNoteEnd } from '../bots/bot-recent-chats-note'
import { leadingBotTurnAudienceNoteEnd } from '../bots/bot-turn-audience'
import { BOT_NO_LINKED_SKILLS_NOTE } from '../bots/bot-turn-linked-skills'
import { leadingBotMemoryUpdateEnd } from '../bots/bot-turn-memory-update'
import { leadingBotRulesUpdateEnd } from '../bots/bot-turn-rules-update'
import { leadingBotWorkTurnNoteEnd } from '../bots/bot-work-turn-note'
import {
  BOT_UNANSWERED_QUESTION_NOTE,
  leadingBotNeedsYouNoteEnd
} from '../bots/bot-unanswered-question-note'

const EXACT_NOTES = [
  BOT_UNANSWERED_QUESTION_NOTE,
  BOT_NOTHING_LIVE_NOTE,
  BOT_FIRST_RUN_RULES,
  BOT_NO_LINKED_SKILLS_NOTE
]

const NOTE_ENDS = [
  leadingBotRulesUpdateEnd,
  leadingBotMemoryUpdateEnd,
  leadingBotIdleItemsNoteEnd,
  leadingBotLiveWorkNoteEnd,
  leadingBotRecentChatsNoteEnd,
  leadingBotNeedsYouNoteEnd,
  leadingBotWorkTurnNoteEnd,
  leadingBotTurnAudienceNoteEnd,
  leadingLookAroundIdleFactsEnd
]

function noteEnd(text: string): number | null {
  for (const note of EXACT_NOTES) {
    if (text.startsWith(note)) {
      return note.length
    }
  }
  for (const read of NOTE_ENDS) {
    const end = read(text)
    if (end !== null && end > 0 && end <= text.length) {
      return end
    }
  }
  return null
}

/** The blank line Orca joins notes with, or the single newline agy sometimes leaves. */
function separatorEnd(text: string, at: number): number {
  if (text.startsWith('\n\n', at)) {
    return at + 2
  }
  if (text.startsWith('\n', at)) {
    return at + 1
  }
  return at
}

/** One leading note the stripper recognizes, including the break joined after it. */
export function leadingRecognizedOrcaNoteEnd(text: string): number | null {
  const end = noteEnd(text)
  if (end === null || end <= 0 || end > text.length) {
    return null
  }
  const next = separatorEnd(text, end)
  return next > end ? next : null
}

/**
 * Removes leading ride-along notes Orca actually produced. Ambiguous text, including a person's
 * own `[Orca: ...]` line, is returned unchanged. Only the note and its separator go, so the
 * request keeps its own leading whitespace.
 */
export function stripLeadingOrcaContextBlocks(text: string): string {
  const normalized = text.replace(/\r\n?/g, '\n')
  let rest = normalized
  let removed = false
  for (;;) {
    const end = noteEnd(rest)
    if (end === null) {
      break
    }
    const next = separatorEnd(rest, end)
    if (next >= rest.length) {
      break
    }
    rest = rest.slice(next)
    removed = true
  }
  return removed ? rest : text
}

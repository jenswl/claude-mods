import type { Decision } from '../types'

// The phone's way in: one small file per open decision in the person's own Google Drive. Its
// description holds the decision as JSON; the Home Screen widget reads it and writes its answer
// into the same field. Nothing here calls anything, so it is tested without a session.

export const MAILBOX = 'open-decisions-mailbox'

export type Card = {
  v: 1
  key: string
  /** The session that put it there. */
  sid: string
  /** Changes with what the person decides on: an answer to an older question does not count. */
  rev: string
  project: string
  title: string
  context?: string
  options: { label: string; note?: string }[]
  /** The quick notes one of which may go along with the pick. */
  notes?: readonly string[]
  /** Index of the recommended option, -1 for none. */
  best: number
  /** Takes several options: shown on the phone, answered in the session. */
  multi?: true
  at: number
}

/** A mailbox file as read: a card, or what an answer leaves of it. */
export type Mail = { file: string; key: string; sid: string; rev: string; at: number; modified: number; body: string; pick?: string; note?: string }

type Content = { type?: string; text?: string }
type ToolResult = { content: readonly unknown[]; isError: boolean; structuredContent?: unknown }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const asText = (value: unknown) => (typeof value === 'string' ? value : '')

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** The JSON a Drive tool answered with; an error result throws its own text. */
export const resultOf = (result: ToolResult): Record<string, unknown> => {
  const texts = result.content.map(block => asText((block as Content).text)).filter(text => text !== '')
  if (result.isError) throw new Error(texts.join(' ') || 'the Drive tool failed')
  if (isRecord(result.structuredContent)) return result.structuredContent
  const found = texts.map(parse).filter(isRecord).at(-1)
  if (found === undefined && texts.length > 0) throw new Error('the Drive tool answered in an unknown shape')

  return found ?? {}
}

/** The mailbox files in a `search_files` result; other files that carry the name are left out. */
export const mailsOf = (result: Record<string, unknown>): Mail[] => {
  const files = Array.isArray(result.files) ? result.files.filter(isRecord) : []
  return files.flatMap(one => {
    const body = asText(one.description)
    const card = parse(body)
    const file = asText(one.id)
    if (file === '' || !isRecord(card) || card.v !== 1 || asText(card.key) === '') return []
    const answer = isRecord(card.answer) ? card.answer : {}
    const pick = asText(answer.pick)
    const note = asText(answer.note)
    const modified = Date.parse(asText(one.modifiedTime))

    return [
      {
        file,
        key: asText(card.key),
        sid: asText(card.sid),
        rev: asText(card.rev),
        at: typeof card.at === 'number' ? card.at : 0,
        modified: Number.isNaN(modified) ? 0 : modified,
        body,
        ...(pick === '' ? {} : { pick }),
        ...(note === '' ? {} : { note }),
      },
    ]
  })
}

/** The quick notes as the plugin's options hold them: `one; two; three`. */
export const notesOf = (text: string) =>
  [...new Set(text.split(';').map(one => one.trim().slice(0, 32).trim()).filter(one => one !== ''))].slice(0, 4)

/** A recorded decision by its token, a dialog question by its id. */
export const mailKey = (decision: Pick<Decision, 'id' | 'key'>) => decision.key ?? decision.id

const revOf = (decision: Decision) => {
  let hash = 5381
  const text = JSON.stringify([decision.title, decision.options.map(option => option.label)])
  for (const char of text) hash = ((hash * 33) ^ (char.codePointAt(0) ?? 0)) >>> 0

  return hash.toString(36)
}

export const cardOf = (
  decision: Decision,
  best: number,
  from: { sid: string; project: string; at: number; notes: readonly string[] },
): Card => ({
  v: 1,
  key: mailKey(decision),
  sid: from.sid,
  rev: revOf(decision),
  project: from.project.slice(0, 60),
  title: decision.title.slice(0, 200),
  ...(decision.context === undefined ? {} : { context: decision.context }),
  options: decision.options.slice(0, 8),
  ...(from.notes.length === 0 ? {} : { notes: from.notes }),
  best,
  ...(decision.multiSelect === true ? { multi: true as const } : {}),
  at: from.at,
})

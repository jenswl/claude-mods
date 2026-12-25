import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Answer, Decision, DecisionOption, OpenDecisions, Phase } from '../types'
import { MAILBOX, cardOf, mailKey, mailsOf, notesOf, resultOf } from './mailbox'
import type { Mail } from './mailbox'

type Rgb = readonly [number, number, number]

const USER_GREEN = 'green'
const ASK_YELLOW = '#fff2a8'
const DECISION_AMBER = '#ffb347'
const RECOMMEND_GREEN = '#7ee787'
const WORK_BLUE = '#79c0ff'
const ERROR_RED = '#ff7b72'
const BADGE_FLASH: Rgb = [255, 220, 150]
const BADGE_SETTLED: Rgb = [255, 179, 71]
const GRAY_QUIET = 110
const GRAY_DIM = 90
const GRAY_FULL = 175

const MAX_LINES = 40
const FRAME_MS = 50
const SHOW_MS = 260
const HIDE_MS = 180
const FLASH_MS = 700
const TICK_MS = 1000
const MAX_NOTES = 5
const MAX_AGENTS = 50
const SYNC_MS = 5000
const CLOSED_PREFIX = 'closed:'
const WAITING_PREFIX = 'waiting:'
const CLOSED_KEEP_MS = 30 * 24 * 60 * 60 * 1000
const NOTE_PREFIX = 'Re decision'
const CHOICE_PREFIX = 'Decided'

const PANE = 'decisions'
const PANE_TITLE = 'Open decisions'
const TOOL = 'mcp__open-decisions__decisions'

// The state scan reads `plugin` and `key` as string literals, so no shared constant here.
const showOutput = atom({ plugin: 'open-decisions', key: 'showOutput' } as const, false)
const reveal = atom({ plugin: 'open-decisions', key: 'reveal' } as const, 0)
const pulse = atom({ plugin: 'open-decisions', key: 'pulse' } as const, 0)
const decisions = atom({ plugin: 'open-decisions', key: 'decisions' } as const, {})
const panelWanted = atom({ plugin: 'open-decisions', key: 'panelWanted' } as const, true)
const selected = atom({ plugin: 'open-decisions', key: 'selected' } as const, '')
const noting = atom({ plugin: 'open-decisions', key: 'noting' } as const, '')
const staged = atom({ plugin: 'open-decisions', key: 'staged' } as const, {})
const waiting = atom({ plugin: 'open-decisions', key: 'waiting' } as const, [])
const ticked = atom({ plugin: 'open-decisions', key: 'ticked' } as const, {})
const phase = atom({ plugin: 'open-decisions', key: 'phase' } as const, 'ready')
const since = atom({ plugin: 'open-decisions', key: 'since' } as const, 0)
const tick = atom({ plugin: 'open-decisions', key: 'tick' } as const, 0)
const took = atom({ plugin: 'open-decisions', key: 'took' } as const, 0)
const agents = atom({ plugin: 'open-decisions', key: 'agents' } as const, [])
const shells = atom({ plugin: 'open-decisions', key: 'shells' } as const, [])

const NOTE_ROWS = 3

const TOOL_DESCRIPTION = [
  'Track the decisions you leave to the user, shown to them in an "Open decisions" pane.',
  'Call action "open" whenever a reply ends with a decision for the user: a question in prose,',
  'a choice between options, or a confirmation you wait for before acting. Give each a short',
  'stable id, a one-line title in the conversation language, a context, the options with a note each,',
  'and your recommendation (the label of the recommended option). Opening an id again updates it.',
  'The pane is read apart from the chat, often later: the title is a full question that names its',
  'subject (the feature, file or page, not an abbreviation, ticket number alone, "it" or "variant B"),',
  'the context says in one or two sentences what the decision is about and what depends on it, and',
  'each option note says what picking it does.',
  'Call action "close" with the ids once the user has decided or the decision became moot.',
  'Questions asked through AskUserQuestion are tracked automatically; do not record them.',
].join(' ')

const GUIDE = [
  '# Open decisions',
  `When a reply leaves a decision to the user, record it with ${TOOL} (action "open", with a context,`,
  'options and your recommendation) in the same turn, and close it (action "close") as soon as the user',
  'has decided. The tool result lists what is still open.',
  'Write each decision so it reads on its own, without the chat: a title that is a full question naming',
  'its subject (no bare abbreviations or ticket numbers, no "this" or "variant B"), a context of one or',
  'two sentences on what it is about and what depends on it, and option notes on what each choice does.',
  `A message starting with "${NOTE_PREFIX}" is the user's note or follow-up question on that open decision:`,
  'answer it in prose, keep the decision open unless the note settles it, and open it again with the',
  'same id when its options or recommendation change.',
  `A message starting with "${CHOICE_PREFIX}" is the user's choice of one option, picked in the pane; the`,
  'decision is closed already. Act on the choice. A "Note:" part after it is the user\'s note on that',
  'choice and belongs to it.',
  'One message may carry several of these, and it may arrive while you work, beside a tool result. The tool',
  'names what the user has answered and you have not read yet: do not ask that again.',
].join('\n')

const ANSWERED = 'Answered by the user, on its way to the main conversation as a message; do not ask again:'

type Animated = 'reveal' | 'pulse'

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)

const hex = (n: number) => Math.round(n).toString(16).padStart(2, '0')
const gray = (level: number) => `#${hex(level)}${hex(level)}${hex(level)}`
const mix = ([r1, g1, b1]: Rgb, [r2, g2, b2]: Rgb, t: number) =>
  `#${hex(r1 + (r2 - r1) * t)}${hex(g1 + (g2 - g1) * t)}${hex(b1 + (b2 - b1) * t)}`

const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

// Output shapes differ per tool: Bash has stdout/stderr, Read a file record, MCP tools text.
const toText = (output: unknown): string => {
  if (typeof output === 'string') return output
  if (typeof output === 'object' && output !== null) {
    const record = output as Record<string, unknown>
    const parts = ['stdout', 'stderr', 'content', 'text', 'output']
      .map(key => record[key])
      .filter((value): value is string => typeof value === 'string' && value !== '')
    if (parts.length > 0) return parts.join('\n')
    const file = record.file as { content?: unknown } | undefined
    if (typeof file?.content === 'string') return file.content
  }
  try {
    return JSON.stringify(output, null, 2) ?? ''
  } catch {
    return String(output)
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

const bareLabel = (label: string) => label.replace(/\s*\(recommended\)\s*$/i, '').trim()

// The recommended option: the one whose label the recommendation names exactly, else the
// longest label the recommendation starts with up to a word boundary ("Viewport, since …"),
// so a short label ("A") never matches a recommendation that merely begins with its letter.
export const recommendedIndex = (decision: Pick<Decision, 'options' | 'recommendation'>): number => {
  const wanted = bareLabel(decision.recommendation ?? '').toLowerCase()
  if (wanted === '') return -1
  const labels = decision.options.map(option => bareLabel(option.label).toLowerCase())
  const exact = labels.indexOf(wanted)
  if (exact >= 0) return exact

  let best = -1
  labels.forEach((label, n) => {
    const isPrefix = label !== '' && wanted.startsWith(label) && !/[\p{L}\p{N}]/u.test(wanted.charAt(label.length))
    if (isPrefix && (best < 0 || label.length > (labels[best]?.length ?? 0))) best = n
  })

  return best
}

const clockText = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')

  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

const SPIN = ['◐', '◓', '◑', '◒'] as const

export type StatusInput = {
  phase: Phase
  /** An AskUserQuestion dialog waits for the person. */
  isAsking: boolean
  /** Open decisions, recorded or asked. */
  open: number
  /** Subagent or teammate turns running. */
  agents: number
  /** Shell commands of the main conversation running in the background. */
  shells: number
  /** How long the running main turn has taken so far; undefined: do not show a time. */
  elapsedMs?: number
  /** How long the last main turn took; 0: unknown. */
  tookMs: number
}

export type Status = { icon: string; label: string; color: string }

// What the session is doing, as one short line: a waiting dialog first (the turn is
// blocked on the person), then a running turn, then what the person owes after one.
export const describeStatus = (s: StatusInput): Status => {
  const parts = [
    ...(s.agents > 0 ? [plural(s.agents, 'agent')] : []),
    ...(s.shells > 0 ? [plural(s.shells, 'background command')] : []),
  ]
  const running = parts.length > 0 ? `${parts.join(', ')} running` : ''
  const others = running === '' ? '' : ` · ${running}`
  if (s.isAsking) return { icon: '?', label: `waiting for you: question${others}`, color: ASK_YELLOW }
  if (s.phase === 'working') {
    const spin = s.elapsedMs === undefined ? '●' : (SPIN[Math.floor(s.elapsedMs / TICK_MS) % SPIN.length] ?? '●')
    const time = s.elapsedMs === undefined ? '' : ` ${clockText(s.elapsedMs)}`
    return { icon: spin, label: `working${time}${others}`, color: WORK_BLUE }
  }
  if (s.open > 0) return { icon: '●', label: `waiting for you${others}`, color: DECISION_AMBER }
  if (running !== '') return { icon: '●', label: running, color: WORK_BLUE }
  switch (s.phase) {
    case 'done':
      return { icon: '✓', label: s.tookMs > 0 ? `done in ${clockText(s.tookMs)}` : 'done', color: RECOMMEND_GREEN }
    case 'aborted':
      return { icon: '■', label: 'interrupted', color: gray(GRAY_FULL) }
    case 'error':
      return { icon: '✕', label: 'stopped by an error', color: ERROR_RED }
    case 'refusal':
      return { icon: '✕', label: 'refused', color: ERROR_RED }
    default:
      return { icon: '○', label: 'ready', color: gray(GRAY_QUIET) }
  }
}

const timers = new Map<Animated, () => void>()

// The state scan wants each read and update to name its atom statically.
const readAnimated = ($: EngineInterface, name: Animated) =>
  name === 'reveal' ? read($, reveal) : read($, pulse)
const writeAnimated = ($: EngineInterface, name: Animated, value: number) =>
  name === 'reveal' ? update($, reveal, () => value) : update($, pulse, () => value)

// Terminals draw in cells, so "smooth" is a few eased steps; a newer animation of
// the same value replaces the running one and continues from where it stands.
const animate = async ($: EngineInterface, name: Animated, to: number, ms: number) => {
  timers.get(name)?.()
  timers.delete(name)
  const from = await readAnimated($, name)
  if (from === to) return

  const steps = Math.max(1, Math.round(ms / FRAME_MS))
  let step = 0
  const timer = $.clock.every(FRAME_MS, async () => {
    step += 1
    const next = step >= steps ? to : from + (to - from) * ease(step / steps)
    try {
      await writeAnimated($, name, next)
    } finally {
      if (step >= steps) {
        timer.cancel()
        timers.delete(name)
      }
    }
  })
  timers.set(name, () => timer.cancel())
}

const flash = async ($: EngineInterface) => {
  await writeAnimated($, 'pulse', 1)
  await animate($, 'pulse', 0, FLASH_MS)
}

const toggleOutput = async ($: EngineInterface) => {
  const isOn = !(await read($, showOutput))
  await update($, showOutput, () => isOn)
  await animate($, 'reveal', isOn ? 1 : 0, isOn ? SHOW_MS : HIDE_MS)
}

const toast = ($: EngineInterface, text: string) => void $.ui.toast(text)

const log = ($: EngineInterface, what: string, error: unknown) => {
  try {
    $.ui.log(`open-decisions: ${what}: ${errorText(error)}`)
  } catch {
    // nothing left to tell it to
  }
}

// "Show" brings the decision's row into view. A row a compaction took from the chat cannot be
// shown: the toast says why, and the card then says so in place of the button. Only a move that
// lost to another one is no sign of a missing row.
const showRow = async ($: EngineInterface, decision: Decision) => {
  let deny: string | undefined
  try {
    deny = (await $.ui.scroll({ to: { requestId: decision.anchor ?? '' }, block: 'center' })).deny
  } catch (error) {
    deny = errorText(error)
  }
  if (deny === undefined) return
  if (/moved meanwhile/.test(deny)) return toast($, `Cannot scroll: ${deny}`)
  toast(
    $,
    decision.isCompacted === true
      ? 'The message this decision came from is no longer in the chat: a compaction removed it.'
      : `The message this decision came from cannot be shown: ${deny}`,
  )
  await changeDecisions($, open => {
    const one = open[decision.id]
    return one === undefined ? open : { ...open, [decision.id]: { ...one, isAnchorGone: true } }
  })
}

// One hover group per transcript row: the pane's decisions and the row they were raised in light together.
const hoverScope = (anchor: string) => `decision:${anchor}`.slice(0, 64)

// The seat each surface last drew the pane in: the desktop app may minimize it to a widget.
const seats = new Map<string, string>()

const isPaneOpen = async ($: EngineInterface) => (await $.ui.panes()).some(pane => pane.id === PANE)

// Unasked, the engine places a pane only on a wide enough window (144 columns, 110 for a pane
// the person opened before and has not closed by hand) and otherwise keeps it open but undrawn.
// So this only opens what is not open yet: what the person asks for goes through showPane.
// A pane that cannot be opened or closed never fails the tool call or dialog that changed the count.
const syncPane = async ($: EngineInterface, before: number, isAdded: boolean) => {
  try {
    if (isAdded) await update($, panelWanted, () => true)
    // An answer on its way keeps the pane: it shows that Claude has not got it yet.
    const count = Object.keys(await read($, decisions)).length + pending.length
    const isWanted = await read($, panelWanted)
    const isOpen = await isPaneOpen($)
    if (count > 0 && isWanted && !isOpen) await $.ui.open({ id: PANE, title: PANE_TITLE })
    if (count === 0 && before > 0 && isOpen) await $.ui.close({ id: PANE })
  } catch (error) {
    log($, 'decisions pane', error)
  }
}

// The person asked for the pane (the band's badge): an open from their press is placed at
// any width, so this opens it again even when it is open already, to place an undrawn one.
// An open pane is closed first unless this surface is known to show it docked: one the desktop
// app minimized to a widget, a tab behind another, or one whose seat a reload forgot (the seats
// start empty) would otherwise stay as it is, and the press would seem to do nothing.
const showPane = async ($: EngineInterface, surface: string) => {
  await update($, panelWanted, () => true)
  try {
    const pane = (await $.ui.panes()).find(one => one.id === PANE)
    const seat = seats.get(surface)
    const isSeen = pane?.isShown === true && pane.isPlaced && seat !== undefined && seat !== 'widget'
    if (pane !== undefined && !isSeen) await $.ui.close({ id: PANE })
    const opened = await $.ui.open({ id: PANE, title: PANE_TITLE })
    if (!opened.isPlaced) toast($, `The decisions pane is not shown: ${opened.reason}`)
  } catch (error) {
    toast($, `Cannot open the decisions pane: ${errorText(error)}`)
  }
}

const hidePane = async ($: EngineInterface) => {
  await update($, panelWanted, () => false)
  try {
    await $.ui.close({ id: PANE })
  } catch (error) {
    toast($, `Cannot close the decisions pane: ${errorText(error)}`)
  }
}

// Open decisions stay with the conversation (`lasts`): a resume brings them back, and a fork
// starts with its parent's, so the person may decide in either. Every write of them keeps it.
const changeDecisions = async ($: EngineInterface, change: (open: OpenDecisions) => OpenDecisions) => {
  const was = await read($, decisions)
  await update($, decisions, change, { lasts: 'transcript' })
  const now = await read($, decisions)
  const before = Object.keys(was).length
  const isAdded = Object.keys(now).some(id => !(id in was))
  if (Object.keys(now).length !== before) await flash($)
  await syncPane($, before, isAdded)
}

const removeDecisions = (ids: readonly string[]) => (open: OpenDecisions) =>
  Object.fromEntries(Object.entries(open).filter(([id]) => !ids.includes(id)))

// A decision's copies in other sessions (a fork, its parent) learn of its end through the
// plugin's store, which sessions share: one record per closed decision, by its token.
const newKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

const markClosed = async ($: EngineInterface, closed: readonly Decision[]) => {
  try {
    const at = await $.clock.now()
    for (const decision of closed) {
      if (decision.key !== undefined) await $.store.set(`${CLOSED_PREFIX}${decision.key}`, at)
    }
  } catch (error) {
    log($, 'decision sync', error)
  }
}

const syncClosed = async ($: EngineInterface) => {
  const keyed = Object.values(await read($, decisions)).filter(one => one.source === 'tool' && one.key !== undefined)
  const ended: string[] = []
  for (const decision of keyed) {
    if ((await $.store.get(`${CLOSED_PREFIX}${decision.key}`)) !== undefined) ended.push(decision.id)
  }
  if (ended.length > 0) await changeDecisions($, removeDecisions(ended))
}

const pruneClosed = async ($: EngineInterface) => {
  const now = await $.clock.now()
  for (const key of await $.store.keys()) {
    if (!key.startsWith(CLOSED_PREFIX) && !key.startsWith(WAITING_PREFIX)) continue
    const kept = await $.store.get(key)
    const at = Array.isArray(kept) ? (kept[0] as Answer | undefined)?.at : kept
    if (typeof at !== 'number' || now - at > CLOSED_KEEP_MS) await $.store.delete(key)
  }
}

// What the person answered and Claude has not got yet. The list here decides, the state draws it, and
// the store brings it back after a restart: state kept with the conversation is only written when a
// turn ends, and the engine's own queue is lost with the process.
let pending: readonly Answer[] = []
// Those among them whose prompt was made and has not entered the conversation yet.
const inFlight = new Set<Answer>()
// The decisions picked here, by their token.
const picked = new Set<string>()

const changeWaiting = async ($: EngineInterface, change: (list: readonly Answer[]) => readonly Answer[]) => {
  const before = pending.length
  pending = change(pending)
  try {
    await update($, waiting, () => [...pending])
    const key = `${WAITING_PREFIX}${await $.session.id()}`
    await (pending.length === 0 ? $.store.delete(key) : $.store.set(key, [...pending]))
  } catch (error) {
    log($, 'waiting answers', error)
  }
  await syncPane($, before, false)
}

const dismiss = async ($: EngineInterface, decision: Decision) => {
  await changeDecisions($, removeDecisions([decision.id]))
  await markClosed($, [decision])
}

// j/k move the selection through the open decisions, wrapping at either end.
const moveSelection = async ($: EngineInterface, by: 1 | -1) => {
  const ids = Object.keys(await read($, decisions))
  if (ids.length === 0) return
  const chosen = await read($, selected)
  const at = Math.max(0, ids.indexOf(chosen))
  const next = ids[(at + by + ids.length) % ids.length] ?? ''
  await update($, selected, () => next)
}

// Claude Desktop marks a session "waiting" (needs input) when an answer ends with a question,
// and lifts it only for a prompt typed in its own box: a pick or note sent from the pane leaves
// the old question standing. So the mod acknowledges the mark itself, as the row menu's "Mark
// as completed" does: at the press, while the session is still idle (the app refuses it while
// a turn runs), and again when the turn the pane prompt started ends without a new question.
// Elsewhere the app's tool is missing and the call simply fails.
const MAX_SENT = 20
const CLEAR_TRIES = 3
const CLEAR_WAIT_MS = 1500
const CLEAR_NOW_MS = 800
const sentPrompts = new Set<string>()

// Prompts the user wrote: typed, sent from a phone, or the desktop app's own turn.
const FROM_USER = new Set<string>(['composer', 'bridge', 'sdk', 'unclassified'])

const openReminder = (open: readonly Decision[]) =>
  [
    `Open decisions in the user's pane (${TOOL}):`,
    ...open.map(one => {
      const options = one.options.map(option => `"${option.label}"`).join(', ')
      return `- ${one.id}: ${one.title}${options === '' ? '' : ` Options: ${options}.`}`
    }),
    'If this message decides or settles one of them, even in other words than the options, close it',
    'with action "close" as your very first tool call, before any other work, so the pane stops',
    'offering it. Leave the others open.',
  ].join('\n')
let isPaneTurn = false
let mainTurns = 0
let isMarkFailureLogged = false

const markCompleted = async ($: EngineInterface) => {
  try {
    const res = await $.mcp.call('ccd_sidebar', 'mark_completed', { session_id: 'self' })
    if (!res.isError) return true
    if (!isMarkFailureLogged) log($, 'mark as completed', res.content.map(c => ('text' in c ? c.text : '')).join(' '))
  } catch (error) {
    if (!isMarkFailureLogged) log($, 'mark as completed', error)
  }
  isMarkFailureLogged = true
  return false
}

const endsWithQuestion = (answer: string) => {
  const last = answer.trim().split('\n').filter(line => line.trim() !== '').at(-1) ?? ''
  return /\?[\s*_`)"'»“”]*$/.test(last)
}

const clearWaiting = async ($: EngineInterface) => {
  const turn = mainTurns
  for (let n = 0; n < CLEAR_TRIES; n += 1) {
    // The app counts the session as working for a moment after the turn's end, and refuses then.
    await $.clock.sleep(CLEAR_WAIT_MS)
    if (mainTurns !== turn || isTurnRunning) return
    if (await markCompleted($)) return
  }
}

const answerText = ({ decision, pick, note }: Answer) =>
  pick === undefined
    ? `${NOTE_PREFIX} "${decision.title}" (${decision.id}): ${note}`
    : `${CHOICE_PREFIX} "${decision.title}" (${decision.id}): ${pick}${note === '' ? '' : `\nNote: ${note}`}`

const consentText = ({ decision, pick, note }: Answer) =>
  pick === undefined
    ? `The user sent a note on "${decision.title}" from the Open decisions pane`
    : `The user picked "${pick}"${note === '' ? '' : ' with a note'} for "${decision.title}" in the Open decisions pane`

// The prompt is in the conversation. A pick is recorded as closed before it leaves the waiting ones,
// so a restart between the two does not send it again; a note joins its decision's sent notes.
const arrived = async ($: EngineInterface, sent: readonly Answer[]) => {
  // A running turn took them: its end settles the desktop's mark, as that of a turn they started does.
  if (isTurnRunning) isPaneTurn = true
  await markClosed($, sent.filter(one => one.pick !== undefined).map(one => one.decision))
  for (const { decision, pick, note } of sent) {
    if (pick !== undefined) continue
    await update(
      $,
      decisions,
      open => {
        const current = open[decision.id]
        if (current === undefined) return open
        return { ...open, [decision.id]: { ...current, notes: [...(current.notes ?? []), note].slice(-MAX_NOTES) } }
      },
      { lasts: 'transcript' },
    )
  }
  await changeWaiting($, list => list.filter(one => !sent.includes(one)))
}

// The prompt was refused (a Stop, a hook): a pick's decision opens again, and its note is ready again.
const refused = async ($: EngineInterface, sent: readonly Answer[], why: string) => {
  toast($, `Not sent: ${why}`)
  for (const { decision } of sent) picked.delete(decision.key ?? '')
  const back = sent.filter(one => one.pick !== undefined).map(one => [one.decision.id, one.decision] as const)
  if (back.length > 0) await changeDecisions($, open => ({ ...Object.fromEntries(back.filter(([id]) => !(id in open))), ...open }))
  await update($, staged, current => {
    const ready = { ...current }
    for (const { decision: { id }, note } of [...sent].reverse()) {
      if (note !== '') ready[id] = ready[id] === undefined ? note : `${note}\n${ready[id]}`
    }
    return ready
  })
  await changeWaiting($, list => list.filter(one => !sent.includes(one)))
}

// `consent` names the person's press the prompt answers: without it the turn counts as the
// plugin's, not theirs, and the app refuses what needs the person's own turn (a new session).
// The engine takes it only while the press runs and only for a prompt that waits for idle; without
// it, `wait: false` lets the prompt into a running turn, beside the results of its tool calls.
// The call resolves once the prompt entered, so nobody waits for it.
const submit = ($: EngineInterface, sent: readonly Answer[], consent?: string) => {
  if (sent.length === 0) return
  for (const one of sent) inFlight.add(one)
  const text = sent.map(answerText).join('\n\n')
  sentPrompts.add(text)
  for (const old of sentPrompts) {
    if (sentPrompts.size <= MAX_SENT) break
    sentPrompts.delete(old)
  }
  $.prompt
    .submit(consent === undefined ? { text, asUser: true, wait: false } : { text, asUser: true, consent })
    .then(
      result => (result.drop === undefined ? arrived($, sent) : refused($, sent, result.drop)),
      // A call the running turn does not take is made again when it ends.
      (error: unknown) => (isTurnRunning ? hold($) : refused($, sent, errorText(error))),
    )
    .catch(error => log($, 'after a sent prompt', error))
    .finally(() => {
      for (const one of sent) inFlight.delete(one)
      if (!isTurnRunning) letGo?.()
    })
}

// The engine starts a turn of its own for each prompt still queued when a turn ends, so answers given
// meanwhile wait here and go in as one. A hook the turn stands still for may not make the call, so
// the hook only lets go, and what follows is still the press's own work.
let letGo: (() => void) | undefined
const hold = ($: EngineInterface) => {
  if (letGo !== undefined) return
  void new Promise<void>(resolve => {
    letGo = resolve
  }).then(() => {
    letGo = undefined
    submit($, pending.filter(one => !inFlight.has(one)))
  })
}

// Sends a pick or note as the person's own words: at once when the session is idle, else with
// Claude's next step. Resolves whether it waits for that.
// One from the phone has no press behind it, so it names no consent.
const deliver = async ($: EngineInterface, answer: Answer, isFromPhone = false) => {
  // Claimed before the first wait: a press right behind this one waits for the turn it starts.
  const isIdle = !isTurnRunning && inFlight.size === 0
  if (isIdle) inFlight.add(answer)
  else hold($)
  try {
    await changeWaiting($, list => [...list, answer])
    if (answer.pick !== undefined) await changeDecisions($, removeDecisions([answer.decision.id]))
    // The press comes while the session waits: lift the mark first, then send; never held long.
    if (isIdle) await Promise.race([markCompleted($), $.clock.sleep(CLEAR_NOW_MS)])
  } catch (error) {
    log($, 'answer', error)
  }
  if (!isIdle) return true
  if (isTurnRunning) {
    // A turn began meanwhile (a notification, a typed prompt).
    inFlight.delete(answer)
    hold($)
    return true
  }
  submit($, [answer], isFromPhone ? undefined : consentText(answer))
  return false
}

// Answers a restart or a reload caught on their way go in now. A pick recorded as closed had arrived;
// any other's card may be back, since the conversation was last kept before the press.
const resendWaiting = async ($: EngineInterface) => {
  const kept = await $.store.get(`${WAITING_PREFIX}${await $.session.id()}`)
  if (!Array.isArray(kept)) return
  const left: Answer[] = []
  for (const answer of kept as Answer[]) {
    const { key } = answer.decision
    const isClosed = answer.pick !== undefined && key !== undefined && (await $.store.get(`${CLOSED_PREFIX}${key}`)) !== undefined
    if (!isClosed) left.push(answer)
  }
  await changeWaiting($, list => [...left, ...list])
  await changeDecisions($, removeDecisions(left.filter(one => one.pick !== undefined).map(one => one.decision.id)))
  submit($, left)
}

const withNote = (answer: string, note: string) =>
  note === '' ? answer : answer === '' ? note : `${answer} (note: ${note})`

// Enter in the note field attaches the note, nothing is sent yet: the person then sends it
// alone or picks an option, which takes it along. Typing itself is not followed, so what
// goes out is always a note the pane showed as ready.
const stage = async ($: EngineInterface, id: string, value: string) => {
  const note = value.trim()
  await update($, noting, () => '')
  await update($, staged, current => {
    const { [id]: _dropped, ...rest } = current
    return note === '' ? rest : { ...rest, [id]: note }
  })
}

const takeStaged = async ($: EngineInterface, id: string) => {
  const note = (await read($, staged))[id] ?? ''
  await update($, staged, current => Object.fromEntries(Object.entries(current).filter(([one]) => one !== id)))
  if ((await read($, noting)) === id) await update($, noting, () => '')

  return note
}

// An open AskUserQuestion call the pane may answer in the dialog's place: its questions
// in order, the answers given here so far by index, and how to hand them to the call.
type Asking = { questions: readonly string[]; answers: Map<number, string>; finish: (answers: Record<string, string>) => void }
const asking = new Map<string, Asking>()

// A dialog question answered here leaves the pane; once every question of its call has an
// answer, the call ends with them and the dialog closes. A call with several questions
// takes all its answers from one place: the pane or the dialog.
const answerAsk = async ($: EngineInterface, decision: Decision, answer: string) => {
  const call = decision.call === undefined ? undefined : asking.get(decision.call)
  const at = Number(decision.id.slice(decision.id.lastIndexOf('#') + 1))
  if (call === undefined || !Number.isInteger(at)) return toast($, 'This dialog is closed already.')
  call.answers.set(at, answer)
  await update($, ticked, current => Object.fromEntries(Object.entries(current).filter(([id]) => id !== decision.id)))
  await changeDecisions($, removeDecisions([decision.id]))
  const left = call.questions.length - call.answers.size
  if (left > 0) return toast($, `Answered: ${answer}. ${plural(left, 'more question')} of this dialog to go.`)
  call.finish(Object.fromEntries(call.questions.map((question, n) => [question, call.answers.get(n) ?? ''])))
  toast($, `Answered: ${answer}`)
}

const toggleTick = async ($: EngineInterface, decision: Decision, label: string) => {
  await update($, ticked, current => {
    const now = current[decision.id] ?? []
    return { ...current, [decision.id]: now.includes(label) ? now.filter(one => one !== label) : [...now, label] }
  })
}

// Picking an option answers the decision, with the ready note as its note:
// a recorded one goes into the session as the person's choice, a dialog question to its
// call. Either leaves the pane at once. On a multi-select question a pick ticks.
// One from the phone may bring a quick note, which follows the ready one.
const choose = async ($: EngineInterface, decision: Decision, option: DecisionOption, phone?: { note: string }) => {
  if (decision.source === 'ask' && decision.multiSelect) return toggleTick($, decision, option.label)
  const ready = await takeStaged($, decision.id)
  const note = [ready, phone?.note ?? ''].filter(one => one !== '').join('\n')
  if (decision.source === 'ask') return answerAsk($, decision, withNote(option.label, note))

  // The card stays for a moment after the press: a double click is one answer.
  if (decision.key !== undefined && picked.has(decision.key)) return
  picked.add(decision.key ?? '')
  const pick = bareLabel(option.label)
  const isWaiting = await deliver($, { decision, pick, note, at: Date.now() }, phone !== undefined)
  const what = note === '' ? pick : `${pick} + note`
  toast($, isWaiting ? `Queued: ${what}. Claude gets it with its next step.` : `Sent: ${what}`)
}

const answerTicked = async ($: EngineInterface, decision: Decision) => {
  const labels = (await read($, ticked))[decision.id] ?? []
  const note = await takeStaged($, decision.id)
  if (labels.length === 0 && note === '') return toast($, 'Tick an option or write a note first.')
  await answerAsk($, decision, withNote(labels.join(', '), note))
}

// The phone's mailbox (see mailbox.ts), off until the person turns it on in the plugin's options:
// the open decisions then leave this machine for their own Google Drive.
const MAIL_MS = 20_000
const MAIL_SETTLE_MS = 2 * 60_000
const MAIL_KEEP_MS = 14 * 24 * 60 * 60 * 1000
let mailServer = ''
let mailNotes: readonly string[] = []
let mailer: { cancel: () => void } | undefined
let isMailing = false
let isMailSwept = false
let isMailFailureShown = false
// What this process put there, by the decision's key: Drive may list a new file a moment late.
const posted = new Map<string, { file: string; at: number }>()

const drive = async ($: EngineInterface, tool: string, args: Record<string, unknown>) =>
  resultOf(await $.mcp.call(mailServer, tool, args))

const trashMail = async ($: EngineInterface, mail: Pick<Mail, 'file' | 'key'>) => {
  await drive($, 'trash_file', { fileId: mail.file })
  posted.delete(mail.key)
}

const postMail = async ($: EngineInterface, decision: Decision, body: string, project: string, at: number) => {
  const made = await drive($, 'create_file', {
    title: `${MAILBOX} ${project}`,
    textContent: decision.title,
    contentMimeType: 'text/plain',
    disableConversionToGoogleType: true,
  })
  if (typeof made.id !== 'string') throw new Error('Drive gave no file id')
  posted.set(mailKey(decision), { file: made.id, at })
  await drive($, 'update_file', { fileId: made.id, description: body })
}

// Brings the mailbox in line with the open decisions, and takes the answers the phone left there.
// An answer counts only as one of the options shown, on the question as it stands now, and its note
// only as one of the quick notes: no other text from Drive gets into the session.
const syncMail = async ($: EngineInterface) => {
  if (mailServer === '' || isMailing) return
  const open = Object.values(await read($, decisions)).filter(one => one.source === 'tool' || asking.has(one.call ?? ''))
  if (open.length === 0 && posted.size === 0 && isMailSwept) return
  isMailing = true
  try {
    const now = await $.clock.now()
    const sid = await $.session.id()
    const project = (await $.session.cwd()).split(/[\\/]/).filter(part => part !== '').at(-1) ?? ''
    const mails = mailsOf(
      await drive($, 'search_files', { query: `title contains '${MAILBOX}'`, pageSize: 100, excludeContentSnippets: true }),
    )
    // After an interruption the engine takes no prompt until the person types: the answer waits.
    const taken = new Set<string>()
    const canTake = (await read($, phase)) !== 'aborted'
    for (const decision of open) {
      const key = mailKey(decision)
      const mail = mails.find(one => one.key === key)
      const own = posted.get(key)
      if (mail === undefined && own !== undefined && now - own.at < MAIL_SETTLE_MS) continue
      const card = cardOf(decision, recommendedIndex(decision), { sid, project, at: mail?.at || own?.at || now, notes: mailNotes })
      const body = JSON.stringify(card)
      if (mail === undefined) {
        await postMail($, decision, body, project, now)
        continue
      }
      // A forked session holds the same decision: the one that posted it answers for both, unless it is gone.
      const isMine = mail.sid === sid || (mail.pick !== undefined && now - mail.modified > MAIL_SETTLE_MS)
      if (!isMine) continue
      if (mail.pick === undefined) {
        if (mail.body !== body) await drive($, 'update_file', { fileId: mail.file, description: body })
        continue
      }
      const option = decision.options.find(one => one.label === mail.pick)
      const isNoteKnown = mail.note === undefined || mailNotes.includes(mail.note)
      if (option === undefined || !isNoteKnown || mail.rev !== card.rev || decision.multiSelect === true) {
        await drive($, 'update_file', { fileId: mail.file, description: body })
        toast($, `The answer from the phone no longer fits "${decision.title}": please decide again.`)
        continue
      }
      if (!canTake) continue
      // Out of the mailbox first: whatever happens next, it is not taken twice.
      await trashMail($, mail)
      taken.add(mail.file)
      if ((await read($, decisions))[decision.id] !== undefined) await choose($, decision, option, { note: mail.note ?? '' })
    }
    const keys = new Set(Object.values(await read($, decisions)).map(mailKey))
    for (const mail of mails) {
      if (taken.has(mail.file)) continue
      const isOver = (mail.sid === sid || posted.has(mail.key)) && !keys.has(mail.key)
      const isOld = mail.modified > 0 && now - mail.modified > MAIL_KEEP_MS
      if (isOver || (isOld && !keys.has(mail.key))) {
        await trashMail($, mail).catch((error: unknown) => log($, 'phone mailbox', error))
      }
    }
    for (const [key, own] of [...posted]) {
      // Closed before Drive listed it.
      if (!keys.has(key) && !mails.some(one => one.key === key)) await trashMail($, { file: own.file, key })
    }
    isMailSwept = true
    isMailFailureShown = false
  } catch (error) {
    log($, 'phone mailbox', error)
    if (!isMailFailureShown) toast($, `Phone widget: ${errorText(error)}`)
    isMailFailureShown = true
  } finally {
    isMailing = false
  }
}

const startNote = async ($: EngineInterface, id: string) => {
  await update($, selected, () => id)
  await update($, noting, () => id)
  try {
    await $.ui.focus({ requestId: PANE, key: 'note' })
  } catch {
    // autoFocus takes over when the pane takes the keyboard next
  }
}

// A ready note sent alone. On a recorded decision it goes back into the session as the
// person's own words, and the answer comes in the transcript; the decision stays open and
// keeps the note. On a dialog question it is the answer: the ticked options with the note,
// or the note alone as the dialog's own "Other" would take it.
const sendNote = async ($: EngineInterface, decision: Decision) => {
  if (decision.source === 'ask') return answerTicked($, decision)
  const note = await takeStaged($, decision.id)
  if (note === '') return
  const isWaiting = await deliver($, { decision, note, at: Date.now() })
  toast($, isWaiting ? 'Note queued, decision stays open. Claude gets it with its next step.' : 'Note sent, decision stays open.')
}

// A note keeps its line breaks; each line is drawn under the one before it.
const noteLines = (note: string) => note.split('\n').map((line, n) => `   ${n === 0 ? '✎' : ' '} ${line}`)

const waitingLine = ({ decision, pick, note }: Answer) =>
  `   ${decision.title} ${[...(pick === undefined ? [] : [pick]), ...(note === '' ? [] : [`✎ ${note.split('\n')[0]}`])].join(' + ')}`

const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, max) : undefined

// The model's input is untrusted shape-wise: keep what reads as a decision, drop the rest.
const toDecision = (raw: unknown): Decision | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined
  const record = raw as Record<string, unknown>
  const id = text(record.id, 64)
  const title = text(record.title, 200)
  if (id === undefined || title === undefined) return undefined
  const options = (Array.isArray(record.options) ? record.options : [])
    .map((option): DecisionOption | undefined => {
      const one = (typeof option === 'string' ? { label: option } : option) as Record<string, unknown> | null
      const label = text(one?.label, 120)
      const note = text(one?.note ?? one?.description, 300)

      return label === undefined ? undefined : note === undefined ? { label } : { label, note }
    })
    .filter((option): option is DecisionOption => option !== undefined)
    .slice(0, 8)
  const context = text(record.context, 500)
  const recommendation = text(record.recommendation, 200)

  return {
    id,
    title,
    options,
    source: 'tool',
    ...(context === undefined ? {} : { context }),
    ...(recommendation === undefined ? {} : { recommendation }),
  }
}

// The newest assistant row: a recorded decision without a row learns it at its turn's end.
// Only a row's first drawing counts; a redraw of an old row (a scroll, a resize) is no newer.
let lastRow: string | undefined
const seenRows = new Set<string>()
const MAX_ROWS = 1000
// Mirrors `phase === 'working'` without a state read, which would subscribe every row drawing.
let isTurnRunning = false

// While the main turn runs, the band's clock ticks once a second. Timers stop at a hot
// reload, so session.start starts it again for a turn still running.
// Each start or stop moves `generation` on, so a start overtaken during its awaits never
// leaves a timer behind.
let ticker: { cancel: () => void } | undefined
let generation = 0
// Looks every few seconds whether another session closed one of the open decisions.
let syncer: { cancel: () => void } | undefined

const stopTicker = () => {
  generation += 1
  ticker?.cancel()
  ticker = undefined
}

const startTicker = async ($: EngineInterface) => {
  stopTicker()
  const mine = generation
  const now = await $.clock.now()
  if (mine !== generation) return
  await update($, tick, () => now)
  if (mine !== generation) return
  ticker = $.clock.every(TICK_MS, async () => {
    const at = await $.clock.now()
    await update($, tick, () => at)
  })
}

const trackBackground = async ($: EngineInterface, call: { tool_use_id?: string; agentId?: string }, res: unknown) => {
  try {
    const out = (res as { result?: unknown }).result as
      | { backgroundTaskId?: unknown; backgroundEndsWithFinalResponse?: unknown }
      | undefined
    const id = out?.backgroundTaskId
    // A subagent's command reports to the subagent, and one that ends with its caller's answer sends no notification.
    if (typeof id !== 'string' || id === '' || call.agentId !== undefined || out?.backgroundEndsWithFinalResponse === true) return
    const started = { id, call: call.tool_use_id ?? '' }
    await update($, shells, list => (list.some(one => one.id === id) ? list : [...list, started].slice(-MAX_AGENTS)))
  } catch (error) {
    log($, 'background commands', error)
  }
}

export const register: Register = (on, options) => {
  mailServer = options.phoneWidget === true ? String(options.driveServer ?? '').trim() : ''
  mailNotes = notesOf(String(options.phoneNotes ?? ''))

  on('session.start', async ($, e, next) => {
    try {
      await $.tool.register({
        name: 'decisions',
        description: TOOL_DESCRIPTION,
        isDeferred: false,
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['open', 'close'] },
            decisions: {
              type: 'array',
              description: 'For "open": the decisions to add or update.',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string', description: 'Short stable id, e.g. "scroll-semantics".' },
                  title: {
                    type: 'string',
                    description: 'One line: the question the user decides, naming its subject; readable without the chat.',
                  },
                  context: {
                    type: 'string',
                    description: 'One or two sentences: what the decision is about and what depends on it.',
                  },
                  options: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        label: { type: 'string' },
                        note: { type: 'string', description: 'What picking this option does.' },
                      },
                      required: ['label'],
                    },
                  },
                  recommendation: { type: 'string', description: 'The label of the option you recommend.' },
                },
                required: ['id', 'title', 'context'],
              },
            },
            ids: { type: 'array', items: { type: 'string' }, description: 'For "close": the ids decided.' },
          },
          required: ['action'],
        },
      })
    } catch (error) {
      log($, 'decisions tool', error)
    }
    await syncPane($, 0, false)
    try {
      // Timers stop at a hot reload: settle what an animation left halfway, restart the clock.
      const isShown = await read($, showOutput)
      await update($, reveal, () => (isShown ? 1 : 0))
      await update($, pulse, () => 0)
      isTurnRunning = (await read($, phase)) === 'working'
      if (isTurnRunning) await startTicker($)
    } catch (error) {
      log($, 'status clock', error)
    }
    try {
      syncer?.cancel()
      syncer = $.clock.every(SYNC_MS, () => syncClosed($).catch(error => log($, 'decision sync', error)))
      await pruneClosed($)
      await syncClosed($)
    } catch (error) {
      log($, 'decision sync', error)
    }
    try {
      mailer?.cancel()
      isMailSwept = false
      if (mailServer !== '') mailer = $.clock.every(MAIL_MS, () => syncMail($))
    } catch (error) {
      log($, 'phone mailbox', error)
    }
    try {
      await resendWaiting($)
    } catch (error) {
      log($, 'waiting answers', error)
    }

    return next(e)
  })

  // /clear ends the conversation without a new session.start: what it left open belongs to
  // it, and the new conversation's model could never close it.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      try {
        stopTicker()
        isTurnRunning = false
        asking.clear()
        seenRows.clear()
        lastRow = undefined
        pending = []
        inFlight.clear()
        await update($, waiting, () => [])
        await update($, decisions, () => ({}))
        await update($, staged, () => ({}))
        await update($, ticked, () => ({}))
        await update($, noting, () => '')
        await update($, selected, () => '')
        await update($, agents, () => [])
        await update($, phase, () => 'ready')
        await update($, panelWanted, () => true)
        if (await isPaneOpen($)) await $.ui.close({ id: PANE })
        await $.store.delete(`${WAITING_PREFIX}${e.sessionId}`)
      } catch (error) {
        log($, 'clear', error)
      }
    }

    return next(e)
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)

    return { sections: [...composed.sections, { id: 'open-decisions:decisions', text: GUIDE, scope: 'session' }] }
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    const input = e as unknown as { action?: unknown; decisions?: unknown; ids?: unknown }
    if (input.action === 'open') {
      const added = (Array.isArray(input.decisions) ? input.decisions : [])
        .map(toDecision)
        .filter((decision): decision is Decision => decision !== undefined)
      if (added.length === 0) return { deny: 'Give "decisions" as a list of { id, title, context, options?, recommendation? }.' }
      const bare = added.filter(decision => decision.context === undefined).map(decision => decision.id)
      if (bare.length > 0) {
        return {
          deny: `Each decision needs a "context" (what it is about and what depends on it); missing for: ${bare.join(', ')}. Nothing was recorded.`,
        }
      }
      await changeDecisions($, open => {
        const nextOpen = { ...open }
        for (const decision of added) {
          // The person picked already and Claude has not read it: opened again, they would decide it twice.
          if (pending.some(one => one.pick !== undefined && one.decision.id === decision.id)) continue
          const before = open[decision.id]
          nextOpen[decision.id] = {
            ...decision,
            key: before?.key ?? newKey(),
            // Raised again after a compaction, it takes the row it is raised in now.
            ...(before?.anchor === undefined || before.isCompacted === true ? {} : { anchor: before.anchor }),
            ...(before?.notes === undefined ? {} : { notes: before.notes }),
          }
        }
        return nextOpen
      })
    } else if (input.action === 'close') {
      const ids = (Array.isArray(input.ids) ? input.ids : []).filter((id): id is string => typeof id === 'string')
      const closing = Object.values(await read($, decisions)).filter(one => ids.includes(one.id))
      await changeDecisions($, removeDecisions(ids))
      await markClosed($, closing)
    } else {
      return { deny: 'action must be "open" or "close".' }
    }
    const open = Object.values(await read($, decisions))

    // A plugin tool's result is text (or content blocks) for the model, never an object.
    const listed = open.map(({ id, title }) => `- ${id}: ${title}`).join('\n')
    const answered = pending.map(({ decision: { id, title }, pick }) => `- ${id}: ${title} (${pick === undefined ? 'a note' : 'the choice'})`)

    return {
      result: [
        open.length === 0 ? 'No open decisions.' : `Open decisions:\n${listed}`,
        ...(answered.length === 0 ? [] : [ANSWERED, ...answered]),
      ].join('\n'),
    }
  }).catch((_$, e) => ({
    deny: `The decisions pane failed (${String((e as { action?: unknown }).action)}); ask the user in prose instead.`,
  }))

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') {
      try {
        await update($, panelWanted, () => false)
      } catch (error) {
        log($, 'decisions pane', error)
      }
    }

    return next(e)
  })

  on('ui.render', { component: 'UserMessage' }, ($, e, next) => {
    const { origin } = e.props
    const isMine =
      origin.kind === 'composer' || origin.kind === 'bridge' || (origin.kind === 'plugin' && origin.name === 'open-decisions')
    if (e.props.isExpanded || !isMine) return next(e)

    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box>
        <Text color={USER_GREEN} bold>
          {'> '}
        </Text>
        <Text color={USER_GREEN}>{e.props.text}</Text>
      </Box>
    )
  })

  // A frame rather than a fill: a light fill under the dialog's own light text would be unreadable.
  on('ui.render', { component: 'AskUserQuestion' }, async ($, e, next) => {
    const dialog = await next(e)
    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={ASK_YELLOW}
        paddingX={1}
        hover={{ scope: hoverScope(e.requestId), borderColor: DECISION_AMBER }}
      >
        <Text color={ASK_YELLOW} bold>
          Question for you
        </Text>
        {dialog}
      </Box>
    )
  })

  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    // Failures stay in the engine's own drawing and stay visible.
    if (e.props.isErrored) return next(e)

    const progress = await read($, reveal)
    const { Box, Text } = $.ui.resolve(e)
    const output = toText(e.props.output).replace(ANSI, '').trimEnd()
    const lines = output === '' ? [] : output.split('\n')

    if (progress <= 0 || lines.length === 0) {
      const what = lines.length === 0 ? 'empty' : plural(lines.length, 'line')

      return (
        <Box paddingLeft={2}>
          <Text color={gray(GRAY_DIM)}>{`▸ ${e.props.tool} output hidden (${what})`}</Text>
        </Box>
      )
    }

    const room = Math.min(lines.length, MAX_LINES)
    const visible = Math.max(1, Math.ceil(room * progress))
    const tone = gray(GRAY_DIM + (GRAY_FULL - GRAY_DIM) * progress)
    const rest = lines.length - visible

    return (
      <Box flexDirection="column" paddingLeft={2}>
        {lines.slice(0, visible).map(line => (
          <Text color={tone}>{line === '' ? ' ' : line}</Text>
        ))}
        {rest > 0 && progress >= 1 && <Text color={gray(GRAY_DIM)}>{`… +${plural(rest, 'more line')}`}</Text>}
      </Box>
    )
  })

  // Only rows first drawn while the main turn runs are its answer: an old row drawn for the
  // first time after a reload or a scroll back, between turns, is not.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (!seenRows.has(e.requestId) && isTurnRunning) {
      seenRows.add(e.requestId)
      lastRow = e.requestId
      // A Set iterates in insertion order: drop the oldest past the cap.
      for (const old of seenRows) {
        if (seenRows.size <= MAX_ROWS) break
        seenRows.delete(old)
      }
    }

    // A row with an open recorded decision gets a quiet frame that lights while its decision
    // is hovered in the pane. Reading `decisions` redraws the rows when it changes, which is rare.
    const raised = Object.values(await read($, decisions)).filter(
      decision => decision.source === 'tool' && decision.anchor === e.requestId,
    )
    if (raised.length === 0) return next(e)

    const row = await next(e)
    const { Box, Text } = $.ui.resolve(e)
    const scope = hoverScope(e.requestId)

    return (
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={gray(GRAY_DIM)}
        paddingX={1}
        hover={{ scope, borderColor: DECISION_AMBER }}
      >
        <Text color={DECISION_AMBER} dimColor hover={{ scope, dimColor: false, bold: true }}>
          {`◆ ${raised.length === 1 ? 'open decision' : plural(raised.length, 'open decision')}`}
        </Text>
        {row}
      </Box>
    )
  })

  // The dialog and the pane both take the answer, and the first one counts: a call ended
  // here with the pane's answers, its dialog still up, aborts the dialog. The pane's
  // bookkeeping never stands between the person and the dialog: if it fails, the dialog
  // runs alone.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const id = e.tool_use_id
    if (id === undefined) return next(e)
    const questions = Array.isArray(e.questions) ? e.questions : []
    const asked: Decision[] = questions.map((question, n) => {
      const options = Array.isArray(question.options) ? question.options : []
      const recommended = options.find(option => /\(recommended\)\s*$/i.test(String(option.label)))

      return {
        id: `${id}#${n}`,
        title: String(question.question),
        options: options.map(option => ({ label: String(option.label), ...(option.description ? { note: String(option.description) } : {}) })),
        source: 'ask',
        anchor: id,
        call: id,
        ...(question.multiSelect ? { multiSelect: true } : {}),
        ...(recommended === undefined ? {} : { recommendation: recommended.label }),
      }
    })
    let finish: (answers: Record<string, string>) => void = () => undefined
    const inPane = new Promise<Record<string, string>>(resolve => {
      finish = resolve
    })
    const ids = asked.map(decision => decision.id)
    let isClosed = false
    const close = async () => {
      if (isClosed) return
      isClosed = true
      asking.delete(id)
      try {
        await update($, staged, current => Object.fromEntries(Object.entries(current).filter(([one]) => !ids.includes(one))))
        await update($, ticked, current => Object.fromEntries(Object.entries(current).filter(([one]) => !ids.includes(one))))
        await changeDecisions($, removeDecisions(ids))
      } catch {
        // the session may be ending
      }
    }

    try {
      asking.set(id, { questions: questions.map(question => String(question.question)), answers: new Map(), finish })
      await changeDecisions($, open => ({ ...open, ...Object.fromEntries(asked.map(one => [one.id, one])) }))
      next.signal.addEventListener('abort', () => void close())
    } catch (error) {
      log($, 'question', error)
      await close()
      return next(e)
    }

    try {
      const inDialog = next(e)
      const first = await Promise.race([
        inDialog.then(result => ({ result })),
        inPane.then(answers => ({ answers })),
      ])
      if ('result' in first) return first.result
      // The aborted dialog's own end is of no interest any more.
      inDialog.catch(() => undefined)

      return { result: { questions: e.questions, answers: first.answers } }
    } finally {
      await close()
    }
  })

  // A shell command of the main conversation that went on in the background (asked for, Ctrl+B,
  // or past its timeout) counts as running until its notification comes back or TaskStop ends it.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const res = await next(e)
    await trackBackground($, e, res)

    return res
  })

  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => {
    const res = await next(e)
    await trackBackground($, e, res)

    return res
  })

  on('tool.call', { tool: 'TaskStop' }, async ($, e, next) => {
    const res = await next(e)
    try {
      const input = e as { task_id?: unknown; shell_id?: unknown }
      const id = input.task_id ?? input.shell_id
      if (typeof id === 'string' && res.deny === undefined) await update($, shells, list => list.filter(one => one.id !== id))
    } catch (error) {
      log($, 'background commands', error)
    }

    return res
  })

  // A background task's notification names its task: the command it reports on has ended.
  // A message the user writes in the chat may settle an open decision: the model reads the open
  // ones beside it and closes a settled one first, so the pane does not wait for the turn's end.
  on('prompt.submit', async ($, e, next) => {
    if (FROM_USER.has(e.origin.kind) && e.command === undefined && e.isMeta === undefined && !sentPrompts.has(e.text)) {
      try {
        const open = Object.values(await read($, decisions)).filter(one => one.source === 'tool')
        if (open.length > 0) return next({ ...e, context: [...(e.context ?? []), openReminder(open)] })
      } catch (error) {
        log($, 'decisions reminder', error)
      }
    }
    if (e.origin.kind === 'task-notification') {
      try {
        const ended = new Set(
          (await read($, shells))
            .filter(one => e.text.includes(one.id) || (one.call !== '' && e.text.includes(one.call)))
            .map(one => one.id),
        )
        if (ended.size > 0) await update($, shells, list => list.filter(one => !ended.has(one.id)))
      } catch (error) {
        log($, 'background commands', error)
      }
    }

    return next(e)
  })

  // A step's tool calls are done and the next request is about to be made: what waits goes along with
  // it. The main conversation's alone: a subagent's step carries no message to it.
  on('classic.PostToolBatch', (_$, e, next) => {
    if (e.agent_id === undefined) letGo?.()

    return next(e)
  })

  // The status line follows the main conversation's turns; a subagent's or teammate's turn
  // only counts as an agent running.
  // A compaction may take the rows decisions were raised in from the chat; "Show" then explains.
  on('session.compact', async ($, e, next) => {
    const res = await next(e)
    try {
      if (e.agentId === undefined && e.trigger !== 'precompute' && res.skip === undefined) {
        await changeDecisions($, open =>
          Object.fromEntries(
            Object.entries(open).map(([id, one]) => [id, one.source === 'tool' && one.anchor !== undefined ? { ...one, isCompacted: true } : one]),
          ),
        )
      }
    } catch (error) {
      log($, 'compaction', error)
    }

    return res
  })

  on('turn.start', async ($, e, next) => {
    try {
      if (e.agentId !== undefined) {
        const turn = e.turnId
        await update($, agents, list => (list.includes(turn) ? list : [...list, turn].slice(-MAX_AGENTS)))
      } else {
        isTurnRunning = true
        mainTurns += 1
        isPaneTurn = sentPrompts.delete(e.text)
        const now = await $.clock.now()
        await update($, since, () => now)
        await update($, phase, () => 'working')
        await startTicker($)
      }
    } catch (error) {
      log($, 'status', error)
    }

    return next(e)
  })

  // No dialog outlives its turn, so this clears what an interrupted call left behind; a
  // recorded decision stays and learns the row it was raised in.
  on('turn.complete', async ($, e, next) => {
    try {
      if (e.agentId !== undefined) {
        const turn = e.turnId
        await update($, agents, list => list.filter(one => one !== turn))
      } else {
        stopTicker()
        isTurnRunning = false
        // No step followed: what still waits starts the next turn, all of it in one prompt.
        letGo?.()
        if (isPaneTurn && e.reason === 'answer' && !endsWithQuestion(e.answer)) void clearWaiting($)
        isPaneTurn = false
        const ended: Phase = e.reason === 'answer' ? 'done' : e.reason
        await update($, took, () => e.durationMs)
        await update($, phase, () => ended)
        const open = await read($, decisions)
        const anchor = lastRow
        const isStale = Object.values(open).some(one => one.source === 'ask' || (one.anchor === undefined && anchor !== undefined))
        if (isStale) {
          await changeDecisions($, current =>
            Object.fromEntries(
              Object.entries(current)
                .filter(([, one]) => one.source === 'tool')
                .map(([key, one]) => [key, one.anchor === undefined && anchor !== undefined ? { ...one, anchor } : one]),
            ),
          )
        }
      }
    } catch (error) {
      log($, 'status', error)
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    seats.set(e.surface, e.props.placement)
    const open = Object.values(await read($, decisions))
    const chosen = await read($, selected)
    const writing = await read($, noting)
    const current = await read($, phase)
    const ready = await read($, staged)
    const allTicks = await read($, ticked)
    const running = (await read($, agents)).length
    const sending = await read($, waiting)
    const table = $.ui.resolve(e)
    const { Box, Button, Text } = table
    const isTerminal = e.surface === 'terminal'
    // The mobile app draws no text field yet: there a decision takes no notes.
    const Input = e.surface !== 'mobile' && 'Input' in table ? table.Input : undefined
    const status = describeStatus({
      phase: current,
      isAsking: open.some(decision => decision.source === 'ask'),
      open: open.length,
      agents: running,
      shells: (await read($, shells)).length,
      tookMs: await read($, took),
    })
    const statusLine = <Text color={status.color}>{`${status.icon} ${status.label}`}</Text>
    const onItsWay = `⏳ ${plural(sending.length, 'answer')} on the way to Claude`

    // A minimized pane on the desktop app: what reads at a glance, as clicks may not reach it.
    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column">
          <Text color={open.length > 0 ? DECISION_AMBER : gray(GRAY_QUIET)} bold={open.length > 0}>
            {`◆ ${plural(open.length, 'open decision')}`}
          </Text>
          {open[0] !== undefined && <Text>{open[0].title}</Text>}
          {open.length > 1 && <Text color={gray(GRAY_DIM)}>{`+ ${open.length - 1} more`}</Text>}
          {sending.length > 0 && <Text color={WORK_BLUE}>{onItsWay}</Text>}
          {statusLine}
        </Box>
      )
    }

    const sendingLines = sending.length > 0 && (
      <Box flexDirection="column">
        <Text color={WORK_BLUE}>{`${onItsWay}${current === 'working' ? ', read with its next step' : ''}:`}</Text>
        {sending.map(answer => (
          <Text color={gray(GRAY_FULL)}>{waitingLine(answer)}</Text>
        ))}
      </Box>
    )

    if (open.length === 0) {
      return (
        <Box flexDirection="column">
          <Text color={gray(GRAY_QUIET)}>No open decisions.</Text>
          {sendingLines}
          {statusLine}
        </Box>
      )
    }

    const shown = open.some(decision => decision.id === chosen) ? chosen : open[0]?.id

    return (
      <Box flexDirection="column">
        <Box gap={1}>
          <Text backgroundColor={DECISION_AMBER} color="black" bold>
            {` ◆ ${plural(open.length, 'open decision')} `}
          </Text>
          <Button key="hide" dimColor label="Hide" onPress={() => hidePane($)} />
        </Box>
        {current === 'working' && open.some(decision => decision.source === 'tool') && (
          <Text color={DECISION_AMBER}>{'⏳ Claude is working: a pick or note on a recorded decision reaches it with its next step, and the decision may still change until then.'}</Text>
        )}
        {sendingLines}
        {isTerminal && (
          <Box gap={1}>
            {open.length > 1 && <Button key="prev" plain hotkey="k" label="↑ previous" onPress={() => moveSelection($, -1)} />}
            {open.length > 1 && <Button key="next" plain hotkey="j" label="↓ next" onPress={() => moveSelection($, 1)} />}
            <Text color={gray(GRAY_DIM)}>{`1-9 picks an option of ▶${Input === undefined ? '' : ', n attaches a note a pick takes along'}`}</Text>
          </Box>
        )}
        {open.map(decision => {
          const isCurrent = decision.id === shown
          const isAsk = decision.source === 'ask'
          // A dialog question is answered here only while its call waits for an answer.
          const canPick = !isAsk || (decision.call !== undefined && asking.has(decision.call))
          const readyNote = ready[decision.id]
          const ticks = allTicks[decision.id] ?? []
          const questionCount = decision.call === undefined ? 0 : (asking.get(decision.call)?.questions.length ?? 0)
          const best = recommendedIndex(decision)
          // Hovering the decision lights the transcript row it was raised in, and the title with it.
          const scope = decision.anchor === undefined ? undefined : hoverScope(decision.anchor)

          return (
            <Box flexDirection="column" marginTop={1} {...(scope === undefined ? {} : { hover: { scope } })}>
              <Text
                color={DECISION_AMBER}
                bold
                {...(scope === undefined ? {} : { hover: { scope, color: 'black', backgroundColor: DECISION_AMBER } })}
              >
                {isTerminal ? `${isCurrent ? '▶' : ' '} ${decision.title}` : decision.title}
              </Text>
              {decision.context !== undefined && <Text color={gray(GRAY_FULL)}>{`   ${decision.context}`}</Text>}
              {isAsk && canPick && (
                <Text color={gray(GRAY_DIM)}>
                  {`   From a dialog: answer here or there, the first answer counts${
                    questionCount > 1 ? `; all ${questionCount} of its questions from the same place` : ''
                  }.${decision.multiSelect ? ' Tick options, then ✔ Answer.' : ''}`}
                </Text>
              )}
              {decision.options.map((option, n) => {
                const isBest = n === best
                const box = decision.multiSelect ? (ticks.includes(option.label) ? '☑' : '☐') : isBest ? '★' : '○'
                const mark = <Text color={isBest ? RECOMMEND_GREEN : undefined} bold={isBest}>{`   ${box} `}</Text>
                const note = option.note ? <Text color={gray(GRAY_FULL)}>{` — ${option.note}`}</Text> : undefined
                const takesNote = readyNote !== undefined && !decision.multiSelect
                // The terminal draws a survey-like row; the desktop app its own buttons, the recommended one as primary.
                const look = isTerminal ? { plain: true as const } : isBest ? { variant: 'primary' as const } : {}

                return canPick ? (
                  <Box>
                    {mark}
                    <Button
                      key={`pick-${decision.id}-${n}`}
                      {...look}
                      {...(isCurrent && n < 9 ? { hotkey: String(n + 1) } : {})}
                      label={takesNote ? `${option.label} + ✎ note` : option.label}
                      onPress={() => choose($, decision, option)}
                    />
                    {note}
                  </Box>
                ) : (
                  <Box>
                    {mark}
                    <Text color={isBest ? RECOMMEND_GREEN : undefined} bold={isBest}>{option.label}</Text>
                    {note}
                  </Box>
                )
              })}
              {decision.recommendation !== undefined && (
                <Text color={RECOMMEND_GREEN}>{`   Recommended: ${decision.recommendation}`}</Text>
              )}
              {(decision.notes ?? []).slice(-3).flatMap(noteLines).map(line => (
                <Text color={USER_GREEN}>{line}</Text>
              ))}
              {readyNote !== undefined && writing !== decision.id && (
                <Box flexDirection="column">
                  {noteLines(readyNote).map((line, n) => (
                    <Text color={DECISION_AMBER}>{n === 0 ? line.replace('✎', '✎ ready:') : line}</Text>
                  ))}
                  <Text color={gray(GRAY_DIM)}>
                    {decision.multiSelect
                      ? '   Not sent yet: ✔ Answer sends the ticked options with it.'
                      : `   Not sent yet: pick an option to send it along, or ${isAsk ? 'answer with the note alone' : 'send the note alone'}.`}
                  </Text>
                </Box>
              )}
              {Input !== undefined && writing === decision.id && (
                <Box flexDirection="column" paddingLeft={3}>
                  <Input
                    key="note"
                    label="✎ "
                    rows={NOTE_ROWS}
                    {...(readyNote === undefined ? {} : { value: readyNote })}
                    placeholder={isAsk ? 'Your own answer, or a note to an option' : 'Note or follow-up question'}
                    submitLabel="attach"
                    autoFocus
                    onSubmit={(value: string) => stage($, decision.id, value)}
                  />
                  <Text color={gray(GRAY_DIM)}>Enter attaches the note, nothing is sent yet; empty removes it.</Text>
                </Box>
              )}
              <Box gap={1} paddingLeft={3}>
                {decision.multiSelect && canPick && (
                  <Button
                    key={`answer-${decision.id}`}
                    {...(isCurrent ? { hotkey: 's' } : {})}
                    label={`✔ Answer${ticks.length > 0 ? ` (${ticks.length})` : ''}${readyNote === undefined ? '' : ' + ✎ note'}`}
                    onPress={() => answerTicked($, decision)}
                  />
                )}
                {readyNote !== undefined && canPick && !decision.multiSelect && (
                  <Button
                    key={`send-${decision.id}`}
                    {...(isCurrent ? { hotkey: 's' } : {})}
                    label={isAsk ? '➤ Answer with the note' : '➤ Send note only'}
                    onPress={() => sendNote($, decision)}
                  />
                )}
                {readyNote !== undefined && canPick && (
                  <Button key={`discard-${decision.id}`} label="✕ Remove note" onPress={() => takeStaged($, decision.id)} />
                )}
                {Input !== undefined && canPick && (
                  <Button
                    key={`note-${decision.id}`}
                    {...(isCurrent ? { hotkey: 'n' } : {})}
                    label={readyNote !== undefined ? '✎ Edit note' : isAsk ? '✎ Own answer / note' : '✎ Note'}
                    onPress={() => startNote($, decision.id)}
                  />
                )}
                {decision.anchor !== undefined && decision.isAnchorGone !== true && (
                  <Button key={`show-${decision.id}`} label="↗ Show" onPress={() => showRow($, decision)} />
                )}
                {decision.isAnchorGone === true && <Text dimColor>message no longer in the chat</Text>}
                {decision.source === 'tool' && (
                  <Button
                    key={`dismiss-${decision.id}`}
                    label="✕ Dismiss"
                    onPress={() => dismiss($, decision)}
                  />
                )}
              </Box>
            </Box>
          )
        })}
      </Box>
    )
  })

  // The band: what the session is doing, the open decisions (a press shows the pane), and
  // the tool-output toggle. Only the running main turn reads the clock, once a second.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const open = Object.values(await read($, decisions))
    const count = open.length
    const sending = (await read($, waiting)).length
    const current = await read($, phase)
    const isShown = await read($, showOutput)
    const flashing = await read($, pulse)
    const running = (await read($, agents)).length
    const elapsed = current === 'working' ? Math.max(0, (await read($, tick)) - (await read($, since))) : undefined
    const status = describeStatus({
      phase: current,
      isAsking: open.some(decision => decision.source === 'ask'),
      open: count,
      agents: running,
      shells: (await read($, shells)).length,
      tookMs: await read($, took),
      ...(elapsed === undefined ? {} : { elapsedMs: elapsed }),
    })
    const { Box, Button, Text } = $.ui.resolve(e)

    const badge = count + sending > 0 ? mix(BADGE_SETTLED, BADGE_FLASH, flashing) : gray(GRAY_QUIET)
    const label = `◆ ${plural(count, 'open decision')}${sending > 0 ? ` · ⏳ ${plural(sending, 'answer')} on the way` : ''}`

    return (
      <Box gap={1}>
        <Text color={status.color} bold>
          {`${status.icon} ${status.label}`}
        </Text>
        <Button key="decisions" hotkey="d" label={label} onPress={() => showPane($, e.surface)}>
          <Text color={badge} bold={count > 0}>
            {label}
          </Text>
        </Button>
        <Button
          key="toggle-output"
          hotkey="t"
          label={isShown ? 'Tool output: shown' : 'Tool output: hidden'}
          onPress={() => toggleOutput($)}
        />
      </Box>
    )
  })
}

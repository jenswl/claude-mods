import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { describeStatus, recommendedIndex } from '../hooks/register'

const PLUGIN = 'open-decisions'
const SURFACES = ['terminal', 'desktop'] as const

const TOOL = 'mcp__open-decisions__decisions'

const PANE = {
  title: 'Open decisions',
  isFocused: false,
  bodyColumns: 60,
  placement: 'dock' as const,
  scroll: { offset: 0, bodyRows: 30 },
  view: {},
}

const BAND = {
  hasSurvey: false,
  isCollapsed: false,
  isWorking: false,
  maxRows: 6,
  bodyColumns: 80,
  scroll: { offset: 0, bodyRows: 6 },
  view: {},
}

// The panes the engine holds: the bottom of ui.panes, ui.open and ui.close.
const panes = (on: On, calls: string[] = []) => {
  const open = new Set<string>()
  on('ui.panes', () => ({
    value: [...open].map(id => ({ id, title: id, isShown: true, isFocused: false, isPlaced: true })),
  }))
  on('ui.open', (_$, e) => {
    calls.push(`open ${e.id}`)
    open.add(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_$, e) => {
    calls.push(`close ${e.id}`)
    open.delete(e.id)
    return { value: undefined }
  })
  return open
}

// What the engine itself draws when no plugin does: the bottom of the ui.render chain.
const engineDraws = (on: On) => on('ui.render', () => ({ type: 'engine' as const, ref: 0 }))

const result = (output: unknown, isErrored = false) => ({
  tool_use_id: 'call-1',
  tool: 'Bash',
  output,
  isErrored,
})

describe('user messages', () => {
  test('the person\'s prompt is drawn green, a notification is left to the engine', async ($, on) => {
    engineDraws(on)
    for (const surface of SURFACES) {
      const mine = await $.ui.mount({
        plugin: PLUGIN,
        surface,
        component: 'UserMessage',
        props: { text: 'hello there', origin: { kind: 'composer' }, isExpanded: false },
      })
      expect((await mine.find({ type: 'Text', text: 'hello there' }))?.props.color).toBe('green')

      const note = await $.ui.mount({
        plugin: PLUGIN,
        surface,
        component: 'UserMessage',
        props: { text: 'build done', origin: { kind: 'task-notification' }, isExpanded: false },
      })
      expect(await note.find({ type: 'Text', text: 'build done' })).toBeUndefined()
    }
  })

  test('the expanded transcript keeps the engine\'s row', async ($, on) => {
    engineDraws(on)
    const ui = await $.ui.mount({
      plugin: PLUGIN,
      surface: 'terminal',
      component: 'UserMessage',
      props: { text: 'hello there', origin: { kind: 'composer' }, isExpanded: true },
    })
    expect(await ui.find({ type: 'Text', text: 'hello there' })).toBeUndefined()
  })
})

describe('tool output', () => {
  test('is collapsed to one line by default', async $ => {
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({
        plugin: PLUGIN,
        surface,
        component: 'ToolResult',
        props: result({ stdout: 'one\ntwo\nthree', stderr: '' }),
      })
      expect(await ui.find({ text: /Bash output hidden \(3 lines\)/ })).toBeDefined()
      expect(await ui.find({ text: 'two' })).toBeUndefined()
    }
  })

  test('the toggle reveals it in gray, without ANSI color, and hides it again', async ($, on) => {
    const clock = mock.clock(on)
    const band = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'AbovePrompt', props: BAND })
    const ui = await $.ui.mount({
      plugin: PLUGIN,
      surface: 'terminal',
      component: 'ToolResult',
      props: result({ stdout: '\u001b[31mred\u001b[0m\nplain', stderr: '' }),
    })

    expect(await band.find({ key: 'toggle-output' })).toMatchObject({ props: { label: 'Tool output: hidden' } })

    await band.press({ key: 'toggle-output' })
    await clock.advance(120)
    const midway = await ui.findAll({ type: 'Text' })
    expect(midway.length).toBeGreaterThan(0)

    await clock.advance(400)
    const shown = await ui.findAll({ type: 'Text' })
    expect(shown.map(line => line.text)).toEqual(['red', 'plain'])
    expect(shown.every(line => /^#([0-9a-f]{2})\1\1$/.test(String(line.props.color)))).toBe(true)
    expect(await band.find({ key: 'toggle-output' })).toMatchObject({ props: { label: 'Tool output: shown' } })

    await band.press({ key: 'toggle-output' })
    await clock.advance(400)
    expect(await ui.find({ text: /output hidden/ })).toBeDefined()
  })

  test('a failed call stays in the engine\'s drawing', async ($, on) => {
    engineDraws(on)
    const ui = await $.ui.mount({
      plugin: PLUGIN,
      surface: 'terminal',
      component: 'ToolResult',
      props: result('boom', true),
    })
    expect(await ui.find({ text: /hidden/ })).toBeUndefined()
  })
})

describe('questions', () => {
  test('the dialog is framed light yellow around the engine\'s own', async ($, on) => {
    engineDraws(on)
    const ui = await $.ui.mount({
      plugin: PLUGIN,
      surface: 'terminal',
      component: 'AskUserQuestion',
      props: { tool: 'AskUserQuestion', questions: [] },
    })
    expect(await ui.drawn()).toMatchObject({ type: 'Box', props: { borderColor: '#fff2a8' } })
  })

  test('an open dialog counts as open decisions, with its recommended option', async ($, on) => {
    const clock = mock.clock(on)
    const shown = panes(on)
    let answer!: () => void
    on('tool.call', { tool: 'AskUserQuestion' }, async () => {
      await new Promise<void>(resolve => {
        answer = resolve
      })

      return { result: { answers: {} } }
    })
    const band = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'AbovePrompt', props: BAND })
    expect(await band.find({ text: /0 open decisions/ })).toBeDefined()

    const call = $.tool.call({
      tool: 'AskUserQuestion',
      tool_use_id: 'ask-1',
      questions: [
        {
          question: 'Which source?',
          header: 'Source',
          options: [
            { label: 'Tool (Recommended)', description: 'the model records them' },
            { label: 'Haiku', description: 'extracted per turn' },
          ],
          multiSelect: false,
        },
        { question: 'B?', header: 'B', options: [], multiSelect: false },
      ],
    })
    await clock.settle()
    expect(await band.find({ text: /2 open decisions/ })).toBeDefined()
    expect(shown.has('decisions')).toBe(true)

    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'decisions', props: PANE })
    expect(await pane.find({ type: 'Text', text: /▶ Which source\?/ })).toBeDefined()
    // A waiting dialog's options are buttons in the pane too.
    expect(await pane.find({ key: 'pick-ask-1#0-0' })).toMatchObject({ props: { label: 'Tool (Recommended)', hotkey: '1' } })
    expect((await pane.find({ type: 'Text', text: '   ★ ' }))?.props.color).toBe('#7ee787')
    expect(await pane.find({ type: 'Text', text: ' — extracted per turn' })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /all 2 of its questions from the same place/ })).toBeDefined()

    // Answered in the dialog: the dialog's result stands.
    answer()
    expect(await call).toMatchObject({ result: { answers: {} } })
    await clock.advance(1000)
    expect(await band.find({ text: /0 open decisions/ })).toBeDefined()
    expect(shown.has('decisions')).toBe(false)
  })

  // The engine's dialog, beneath: it never answers, and records being aborted.
  const dialog = (on: On) => {
    const seen = { aborted: false }
    on('tool.call', { tool: 'AskUserQuestion' }, (_$, _e, next) => {
      return new Promise(() => {
        next.signal.addEventListener('abort', () => {
          seen.aborted = true
        })
      })
    })
    return seen
  }

  test('a question answered in the pane ends the call with that answer and aborts the dialog', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    on('ui.toast', () => ({ value: undefined }))
    on('ui.focus', () => ({}))
    const beneath = dialog(on)
    const call = $.tool.call({
      tool: 'AskUserQuestion',
      tool_use_id: 'ask-2',
      questions: [
        { question: 'Which way?', header: 'Way', options: [{ label: 'A', description: '' }, { label: 'B', description: '' }], multiSelect: false },
        { question: 'Free text?', header: 'Free', options: [{ label: 'X', description: '' }, { label: 'Y', description: '' }], multiSelect: false },
      ],
    })
    await clock.settle()
    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'decisions', props: PANE })

    // A pick with an attached note takes the note along.
    await pane.press({ key: 'note-ask-2#0' })
    await pane.input({ key: 'note', text: 'because' })
    await clock.settle()
    expect(await pane.find({ key: 'pick-ask-2#0-1' })).toMatchObject({ props: { label: 'B + ✎ note' } })
    await pane.press({ key: 'pick-ask-2#0-1' })
    await clock.settle()
    expect(await pane.find({ type: 'Text', text: /Which way\?/ })).toBeUndefined()

    // The note field alone is the dialog's "Other".
    await pane.press({ key: 'note-ask-2#1' })
    await pane.input({ key: 'note', text: 'neither' })
    await clock.settle()
    expect(await pane.find({ key: 'send-ask-2#1' })).toMatchObject({ props: { label: '➤ Answer with the note' } })
    await pane.press({ key: 'send-ask-2#1' })
    await clock.settle()

    expect(await call).toEqual({ result: expect.objectContaining({ answers: { 'Which way?': 'B (note: because)', 'Free text?': 'neither' } }) })
    expect(beneath.aborted).toBe(true)
  })

  test('a multi-select question ticks options and answers with all of them', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    on('ui.toast', () => ({ value: undefined }))
    dialog(on)
    const call = $.tool.call({
      tool: 'AskUserQuestion',
      tool_use_id: 'ask-3',
      questions: [
        {
          question: 'Which ones?',
          header: 'Many',
          options: [{ label: 'A', description: '' }, { label: 'B', description: '' }, { label: 'C', description: '' }],
          multiSelect: true,
        },
      ],
    })
    await clock.settle()
    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'decisions', props: PANE })
    await pane.press({ key: 'pick-ask-3#0-0' })
    await pane.press({ key: 'pick-ask-3#0-2' })
    expect(await pane.findAll({ type: 'Text', text: '   ☑ ' })).toHaveLength(2)
    expect(await pane.find({ key: 'answer-ask-3#0' })).toMatchObject({ props: { label: '✔ Answer (2)', hotkey: 's' } })
    await pane.press({ key: 'answer-ask-3#0' })

    expect(await call).toEqual({ result: expect.objectContaining({ answers: { 'Which ones?': 'A, C' } }) })
  })
})

describe('recorded decisions', () => {
  test('the tool opens and closes them, and the pane shows options and the recommendation', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    const band = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'AbovePrompt', props: BAND })

    const opened = await $.tool.call({
      tool: TOOL,
      action: 'open',
      decisions: [
        {
          id: 'scroll',
          title: 'Scroll semantics?',
          context: 'How the pane scrolls.',
          options: [{ label: 'Viewport', note: 'from what is on screen' }, { label: 'Cursor' }],
          recommendation: 'Viewport',
        },
      ],
    })
    await clock.settle()
    // The engine holds a plugin tool's result to text or content blocks; an object fails the call.
    expect(opened).toMatchObject({ result: 'Open decisions:\n- scroll: Scroll semantics?' })
    expect(await band.find({ text: /1 open decision$/ })).toBeDefined()

    for (const surface of SURFACES) {
      const pane = await $.ui.mount({ plugin: PLUGIN, surface, component: 'Pane', requestId: 'decisions', props: PANE })
      expect(await pane.find({ type: 'Text', text: / ◆ 1 open decision / })).toMatchObject({ props: { backgroundColor: '#ffb347' } })
      expect(await pane.find({ key: 'pick-scroll-0' })).toMatchObject({ props: { label: 'Viewport', hotkey: '1' } })
      expect(await pane.find({ key: 'pick-scroll-1' })).toMatchObject({ props: { label: 'Cursor', hotkey: '2' } })
      expect((await pane.find({ type: 'Text', text: '   ★ ' }))?.props.color).toBe('#7ee787')
      expect(await pane.find({ type: 'Text', text: ' — from what is on screen' })).toBeDefined()
      expect(await pane.find({ type: 'Text', text: /Recommended: Viewport/ })).toBeDefined()
      expect(await pane.find({ key: 'dismiss-scroll' })).toBeDefined()
    }

    expect(await $.tool.call({ tool: TOOL, action: 'close', ids: ['scroll'] })).toMatchObject({ result: 'No open decisions.' })
    await clock.settle()
    expect(await band.find({ text: /0 open decisions/ })).toBeDefined()
  })

  test('a malformed call is refused, and dismiss removes a decision', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    expect(await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ title: 'no id' }] })).toHaveProperty('deny')
    expect(await $.tool.call({ tool: TOOL, action: 'nope' })).toHaveProperty('deny')

    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'x', title: 'X?', context: 'Why it matters.' }] })
    await clock.settle()
    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'decisions', props: PANE })
    await pane.press({ key: 'dismiss-x' })
    await clock.settle()
    expect(await pane.find({ type: 'Text', text: /No open decisions/ })).toBeDefined()
  })

  test('the badge opens the pane, Hide closes it, and a new decision shows it again', async ($, on) => {
    const clock = mock.clock(on)
    const shown = panes(on)
    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'x', title: 'X?', context: 'Why it matters.' }] })
    await clock.settle()
    expect(shown.has('decisions')).toBe(true)

    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'decisions', props: PANE })
    await pane.press({ key: 'hide' })
    await clock.settle()
    expect(shown.has('decisions')).toBe(false)

    // An update of the same decision leaves it hidden.
    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'x', title: 'X, revised?', context: 'Why it matters.' }] })
    await clock.settle()
    expect(shown.has('decisions')).toBe(false)

    const band = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: BAND })
    expect(await band.find({ key: 'decisions' })).toMatchObject({ props: { label: '◆ 1 open decision', hotkey: 'd' } })
    await band.press({ key: 'decisions' })
    await clock.settle()
    expect(shown.has('decisions')).toBe(true)

    await pane.press({ key: 'hide' })
    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'y', title: 'Y?', context: 'Why it matters.' }] })
    await clock.settle()
    expect(shown.has('decisions')).toBe(true)
  })

  test('the badge places a pane the engine kept open but undrawn', async ($, on) => {
    const clock = mock.clock(on)
    on('ui.toast', () => ({ value: undefined }))
    // Unasked, the engine keeps the pane open but unplaced on a narrow window; a press places it.
    const open = new Map<string, boolean>()
    const opens: string[] = []
    on('ui.panes', () => ({
      value: [...open].map(([id, isPlaced]) => ({ id, title: id, isShown: isPlaced, isFocused: false, isPlaced })),
    }))
    on('ui.open', (_$, e) => {
      const isPlaced = opens.length > 0
      opens.push(e.id)
      open.set(e.id, isPlaced)
      return { value: isPlaced ? { isPlaced: true as const } : { isPlaced: false as const, reason: 'narrow window' } }
    })
    on('ui.close', (_$, e) => {
      open.delete(e.id)
      return { value: undefined }
    })

    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'x', title: 'X?', context: 'Why it matters.' }] })
    await clock.settle()
    expect(open.get('decisions')).toBe(false)
    // Another decision does not open it a second time on its own.
    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'y', title: 'Y?', context: 'Why it matters.' }] })
    await clock.settle()
    expect(opens).toHaveLength(1)

    const band = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'AbovePrompt', props: BAND })
    await band.press({ key: 'decisions' })
    await clock.settle()
    expect(opens).toHaveLength(2)
    expect(open.get('decisions')).toBe(true)
  })

  test('a pane minimized to a widget on the desktop app draws a glance, and the badge brings it back', async ($, on) => {
    const clock = mock.clock(on)
    const calls: string[] = []
    const shown = panes(on, calls)
    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'x', title: 'X?', context: 'Why it matters.', options: [{ label: 'a' }] }, { id: 'y', title: 'Y?', context: 'Why it matters.' }] })
    await clock.settle()

    const widget = await $.ui.mount({
      plugin: PLUGIN,
      surface: 'desktop',
      component: 'Pane',
      requestId: 'decisions',
      props: { ...PANE, placement: 'widget' as const, anchoredEdges: ['bottom', 'right'] as const },
    })
    expect(await widget.find({ type: 'Text', text: '◆ 2 open decisions' })).toBeDefined()
    expect(await widget.find({ type: 'Text', text: 'X?' })).toBeDefined()
    expect(await widget.find({ type: 'Text', text: '+ 1 more' })).toBeDefined()
    expect(await widget.find({ key: 'pick-x-0' })).toBeUndefined()

    calls.length = 0
    const band = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: BAND })
    await band.press({ key: 'decisions' })
    await clock.settle()
    expect(calls).toEqual(['close decisions', 'open decisions'])
    expect(shown.has('decisions')).toBe(true)
  })

  test('after a reload forgot where the pane sits, the badge reopens it instead of leaving it as it was', async ($, on) => {
    const clock = mock.clock(on)
    const calls: string[] = []
    const shown = panes(on, calls)
    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'x', title: 'X?', context: 'Why it matters.' }] })
    await clock.settle()
    expect(shown.has('decisions')).toBe(true)

    // No Pane render since the module loaded: its seat is unknown.
    calls.length = 0
    const band = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: BAND })
    await band.press({ key: 'decisions' })
    await clock.settle()
    expect(calls).toEqual(['close decisions', 'open decisions'])

    // Drawn docked: the badge only opens it again.
    await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'decisions', props: PANE })
    calls.length = 0
    await band.press({ key: 'decisions' })
    await clock.settle()
    expect(calls).toEqual(['open decisions'])
  })

  test('the desktop app draws options as its own buttons, the recommended one as primary, without terminal hints', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    await $.tool.call({
      tool: TOOL,
      action: 'open',
      decisions: [{ id: 'x', title: 'X?', context: 'Why it matters.', options: [{ label: 'a' }, { label: 'b' }], recommendation: 'b' }, { id: 'y', title: 'Y?', context: 'Why it matters.' }],
    })
    await clock.settle()
    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'decisions', props: PANE })
    expect((await pane.find({ key: 'pick-x-1' }))?.props).toMatchObject({ variant: 'primary' })
    expect((await pane.find({ key: 'pick-x-0' }))?.props.plain).toBeUndefined()
    expect(await pane.find({ key: 'next' })).toBeUndefined()
    expect(await pane.find({ type: 'Text', text: /1-9 picks/ })).toBeUndefined()
    expect(await pane.find({ type: 'Text', text: 'X?' })).toBeDefined()
  })

  test('a decision closed in another session (a fork, its parent) closes here too, and one closed here tells the others', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    // The store the sessions share, and the decisions as the plugin last wrote them.
    const store = new Map<string, unknown>()
    on('store.get', (_$, e) => ({ value: store.get(e.key) }))
    on('store.set', (_$, e) => {
      store.set(e.key, e.value)
      return { value: undefined }
    })
    on('store.delete', (_$, e) => {
      store.delete(e.key)
      return { value: undefined }
    })
    on('store.keys', () => ({ value: [...store.keys()] }))
    // The sync runs on the session's clock: start the session on the mocked one.
    on('session.start', (_$, e) => ({ cwd: e.cwd }))
    on('ui.log', () => ({ value: undefined }))
    let held: Record<string, { key?: string }> = {}
    on('state.set', (_$, e, next) => {
      if (e.plugin === PLUGIN && e.key === 'decisions') held = e.value as typeof held
      return next(e)
    })
    await $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true } as never)
    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'x', title: 'X?', context: 'Why it matters.' }, { id: 'y', title: 'Y?', context: 'Why it matters.' }] })
    await clock.settle()
    const keyX = held.x?.key ?? ''
    const keyY = held.y?.key ?? ''
    expect(keyX).not.toBe('')
    expect(keyX).not.toBe(keyY)

    // Another session closes x: this one drops it at its next look.
    store.set(`closed:${keyX}`, 1)
    await clock.advance(6000)
    expect(await $.tool.call({ tool: TOOL, action: 'close', ids: [] })).toMatchObject({ result: 'Open decisions:\n- y: Y?' })

    // Closing y here leaves its record for the others.
    await $.tool.call({ tool: TOOL, action: 'close', ids: ['y'] })
    await clock.settle()
    expect(store.has(`closed:${keyY}`)).toBe(true)
  })

  test('a decision without a context is refused, and nothing of the call is recorded', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    const denied = await $.tool.call({
      tool: TOOL,
      action: 'open',
      decisions: [{ id: 'x', title: 'X?', context: 'Why it matters.' }, { id: 'y', title: 'Y?' }],
    })
    expect(String((denied as { deny?: unknown }).deny)).toContain('missing for: y')
    await clock.settle()
    expect(await $.tool.call({ tool: TOOL, action: 'close', ids: [] })).toMatchObject({ result: 'No open decisions.' })
  })

  test('the reply a decision was raised in is framed, and lights with the decision in the pane', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    engineDraws(on)
    on('turn.start', (_$, e) => ({ turnId: e.turnId }))
    on('turn.complete', () => ({ text: '' }))
    const reply = { plugin: PLUGIN, surface: 'desktop' as const, component: 'AssistantMessage' as const, requestId: 'row-1' }
    const props = { text: 'Which one?', isFirstOfReply: true }

    await $.turn.start({ turnId: 't1', text: 'go' } as never)
    const row = await $.ui.mount({ ...reply, props })
    expect(await row.drawn()).toMatchObject({ type: 'engine' })
    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'x', title: 'X?', context: 'Why it matters.' }] })
    await $.turn.complete({ turnId: 't1', reason: 'answer', durationMs: 1, answer: '', isAborted: false } as never)
    await clock.settle()

    // The row learned its decision at the turn's end and redraws framed.
    const scope = 'decision:row-1'
    expect(await row.drawn()).toMatchObject({ type: 'Box', props: { borderStyle: 'round' }, hover: { scope, borderColor: '#ffb347' } })
    expect(await row.find({ type: 'Text', text: '◆ open decision' })).toBeDefined()

    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'decisions', props: PANE })
    // `find` leaves out `hover`: look for the title in the drawn tree.
    type Drawn = { type?: string; children?: unknown[]; hover?: unknown }
    const nodes = (node: unknown): Drawn[] =>
      typeof node === 'object' && node !== null ? [node as Drawn, ...((node as Drawn).children ?? []).flatMap(nodes)] : []
    const title = nodes(await pane.drawn()).find(node => node.type === 'Text' && node.children?.[0] === 'X?')
    expect(title).toMatchObject({ hover: { scope, backgroundColor: '#ffb347' } })

    await $.tool.call({ tool: TOOL, action: 'close', ids: ['x'] })
    await clock.settle()
    expect(await row.drawn()).toMatchObject({ type: 'engine' })
  })

  test('after a compaction took its row, "Show" says so, and raising the decision again anchors it anew', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    engineDraws(on)
    on('turn.start', (_$, e) => ({ turnId: e.turnId }))
    on('turn.complete', () => ({ text: '' }))
    on('session.compact', () => ({ messages: [{ role: 'user', text: 'Summary.', toolUses: [] }] as never }))
    on('ui.scroll', () => ({ deny: 'no such row' }))
    const toasts: string[] = []
    on('ui.toast', (_$, e) => {
      toasts.push(String(e.text))
      return { value: undefined }
    })
    const reply = { plugin: PLUGIN, surface: 'desktop' as const, component: 'AssistantMessage' as const, requestId: 'row-1' }

    await $.turn.start({ turnId: 't1', text: 'go' } as never)
    await $.ui.mount({ ...reply, props: { text: 'Which one?', isFirstOfReply: true } })
    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'x', title: 'X?', context: 'Why it matters.' }] })
    await $.turn.complete({ turnId: 't1', reason: 'answer', durationMs: 1, answer: '', isAborted: false } as never)
    await clock.settle()
    await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'Summary.', toolUses: [] }] } as never)
    await clock.settle()

    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'decisions', props: PANE })
    await pane.press({ key: 'show-x' })
    await clock.settle()
    expect(toasts.at(-1)).toBe('The message this decision came from is no longer in the chat: a compaction removed it.')
    expect(await pane.find({ key: 'show-x' })).toBeUndefined()
    expect(await pane.find({ type: 'Text', text: 'message no longer in the chat' })).toBeDefined()

    // Raised again: the old row is let go, so it takes the next row it is drawn in.
    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'x', title: 'X now?', context: 'Why it matters.' }] })
    await clock.settle()
    expect(await pane.find({ type: 'Text', text: 'message no longer in the chat' })).toBeUndefined()
    expect(await pane.find({ key: 'show-x' })).toBeUndefined()
  })
})

describe('robustness', () => {
  test('a pick whose prompt is refused comes back with its note', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    const toasts: string[] = []
    on('ui.toast', (_$, e) => {
      toasts.push(String(e.text))
      return { value: undefined }
    })
    on('ui.focus', () => ({}))
    on('prompt.submit', () => ({ drop: 'blocked by a hook' }))
    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'x', title: 'X?', context: 'Why it matters.', options: [{ label: 'a' }] }] })
    await clock.settle()
    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'decisions', props: PANE })
    await pane.press({ key: 'note-x' })
    await pane.input({ key: 'note', text: 'why' })
    await pane.press({ key: 'pick-x-0' })
    await clock.settle()
    expect(toasts).toContain('Not sent: blocked by a hook')
    expect(await pane.find({ key: 'pick-x-0' })).toMatchObject({ props: { label: 'a + ✎ note' } })

    // A refused note stays ready instead of showing as sent.
    await pane.press({ key: 'send-x' })
    await clock.settle()
    expect(await pane.find({ type: 'Text', text: '   ✎ ready: why' })).toBeDefined()
  })

  test('/clear drops what the cleared conversation left open and closes the pane', async ($, on) => {
    const clock = mock.clock(on)
    const shown = panes(on)
    on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'x', title: 'X?', context: 'Why it matters.' }] })
    await clock.settle()
    expect(shown.has('decisions')).toBe(true)
    const band = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: BAND })
    await $.session.end({ reason: 'clear', sessionId: 's1' } as never)
    await clock.settle()
    expect(shown.has('decisions')).toBe(false)
    expect(await band.find({ type: 'Text', text: '◆ 0 open decisions' })).toBeDefined()
    expect(await band.find({ type: 'Text', text: '○ ready' })).toBeDefined()
  })
})

describe('recommendation', () => {
  const options = (...labels: string[]) => labels.map(label => ({ label }))

  test('matches the named option exactly, or the longest label up to a word boundary', () => {
    expect(recommendedIndex({ options: options('Viewport', 'Cursor'), recommendation: 'viewport' })).toBe(0)
    expect(recommendedIndex({ options: options('Tool (Recommended)', 'Haiku'), recommendation: 'Tool (Recommended)' })).toBe(0)
    expect(recommendedIndex({ options: options('Viewport', 'Cursor'), recommendation: 'Cursor, since it is simpler' })).toBe(1)
    expect(recommendedIndex({ options: options('A', 'All of them'), recommendation: 'All of them' })).toBe(1)
    expect(recommendedIndex({ options: options('A', 'B'), recommendation: 'All of them' })).toBe(-1)
    expect(recommendedIndex({ options: options('Fix', 'Fix and test'), recommendation: 'Fix and test now' })).toBe(1)
    expect(recommendedIndex({ options: options('A') })).toBe(-1)
  })
})

describe('status', () => {
  const base = { phase: 'ready' as const, isAsking: false, open: 0, agents: 0, shells: 0, tookMs: 0 }

  test('says what the session is doing, a waiting question first', () => {
    expect(describeStatus(base).label).toBe('ready')
    expect(describeStatus({ ...base, phase: 'working', elapsedMs: 65_000 }).label).toBe('working 1:05')
    expect(describeStatus({ ...base, phase: 'working', elapsedMs: 3_725_000 }).label).toBe('working 1:02:05')
    expect(describeStatus({ ...base, phase: 'working', isAsking: true, open: 1 }).label).toBe('waiting for you: question')
    expect(describeStatus({ ...base, phase: 'done', open: 2 }).label).toBe('waiting for you')
    expect(describeStatus({ ...base, phase: 'done', tookMs: 130_000 }).label).toBe('done in 2:10')
    expect(describeStatus({ ...base, phase: 'done', agents: 2 }).label).toBe('2 agents running')
    expect(describeStatus({ ...base, phase: 'working', agents: 1 }).label).toBe('working · 1 agent running')
    expect(describeStatus({ ...base, phase: 'done', shells: 2 }).label).toBe('2 background commands running')
    expect(describeStatus({ ...base, phase: 'working', agents: 1, shells: 1 }).label).toBe('working · 1 agent, 1 background command running')
    expect(describeStatus({ ...base, phase: 'aborted' }).label).toBe('interrupted')
    expect(describeStatus({ ...base, phase: 'error' }).label).toBe('stopped by an error')
    expect(describeStatus({ ...base, phase: 'refusal' }).label).toBe('refused')
  })

  test('the band follows the main turn with a running clock, and agents apart from it', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    on('turn.start', (_$, e) => ({ turnId: e.turnId }))
    on('turn.complete', () => ({ text: '' }))
    const band = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: BAND })
    expect(await band.find({ type: 'Text', text: '○ ready' })).toBeDefined()

    await $.turn.start({ turnId: 't1', text: 'go' } as never)
    await clock.advance(65_000)
    expect(await band.find({ type: 'Text', text: /^. working 1:05$/ })).toBeDefined()

    await $.turn.start({ turnId: 'a1', text: '', agentId: 'sub-1' } as never)
    expect(await band.find({ type: 'Text', text: /working 1:0\d · 1 agent running$/ })).toBeDefined()

    await $.turn.complete({ turnId: 't1', reason: 'answer', durationMs: 70_000, answer: '', isAborted: false } as never)
    expect(await band.find({ type: 'Text', text: '● 1 agent running' })).toBeDefined()
    await $.turn.complete({ turnId: 'a1', agentId: 'sub-1', reason: 'answer', durationMs: 1, answer: '', isAborted: false } as never)
    expect(await band.find({ type: 'Text', text: '✓ done in 1:10' })).toBeDefined()

    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'x', title: 'X?', context: 'Why it matters.' }] })
    await clock.settle()
    expect(await band.find({ type: 'Text', text: '● waiting for you' })).toBeDefined()

    await $.turn.start({ turnId: 't2', text: 'stop' } as never)
    await $.turn.complete({ turnId: 't2', reason: 'aborted', durationMs: 5, answer: '', isAborted: true } as never)
    await $.tool.call({ tool: TOOL, action: 'close', ids: ['x'] })
    await clock.settle()
    expect(await band.find({ type: 'Text', text: '■ interrupted' })).toBeDefined()
  })

  test('a shell command in the background counts as running until TaskStop ends it', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    on('turn.start', (_$, e) => ({ turnId: e.turnId }))
    on('turn.complete', () => ({ text: '' }))
    on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg-7' } }) as never)
    on('tool.call', { tool: 'TaskStop' }, () => ({ result: { message: 'stopped', task_id: 'bg-7', task_type: 'local_bash' } }) as never)
    const band = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: BAND })

    await $.turn.start({ turnId: 't1', text: 'go' } as never)
    await $.tool.call({ tool: 'Bash', tool_use_id: 'call-7', command: 'sleep 100', run_in_background: true } as never)
    await $.turn.complete({ turnId: 't1', reason: 'answer', durationMs: 25_000, answer: '', isAborted: false } as never)
    await clock.settle()
    expect(await band.find({ type: 'Text', text: '● 1 background command running' })).toBeDefined()

    await $.tool.call({ tool: 'TaskStop', task_id: 'bg-7' } as never)
    await clock.settle()
    expect(await band.find({ type: 'Text', text: '✓ done in 0:25' })).toBeDefined()
  })

  test('an open dialog shows as a question waiting for the person', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    on('tool.call', { tool: 'AskUserQuestion' }, () => new Promise(() => undefined))
    const band = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'AbovePrompt', props: BAND })
    void $.tool.call({
      tool: 'AskUserQuestion',
      tool_use_id: 'ask-9',
      questions: [{ question: 'Q?', header: 'Q', options: [{ label: 'a', description: '' }], multiSelect: false }],
    })
    await clock.settle()
    expect(await band.find({ type: 'Text', text: '? waiting for you: question' })).toBeDefined()
  })
})

describe('notes on decisions', () => {
  const twoDecisions = [
    { id: 'x', title: 'X?', context: 'Why it matters.', options: [{ label: 'a' }] },
    { id: 'y', title: 'Y?', context: 'Why it matters.', options: [{ label: 'b' }] },
  ]

  test('n writes a note on the selected decision and sends it into the session as the person', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    const sent: { text: string; asUser?: true }[] = []
    on('prompt.submit', (_$, e) => {
      sent.push({ text: e.text, asUser: e.origin.kind === 'plugin' ? e.origin.asUser : undefined })

      return { text: e.text }
    })
    on('ui.focus', () => ({}))
    on('ui.toast', () => ({ value: undefined }))
    await $.tool.call({ tool: TOOL, action: 'open', decisions: twoDecisions })
    await clock.settle()

    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'decisions', props: PANE })
    expect(await pane.find({ key: 'note-x' })).toMatchObject({ props: { hotkey: 'n' } })
    expect((await pane.find({ key: 'note-y' }))?.props.hotkey).toBeUndefined()

    await pane.press({ key: 'next' })
    expect((await pane.find({ key: 'note-x' }))?.props.hotkey).toBeUndefined()
    expect(await pane.find({ key: 'note-y' })).toMatchObject({ props: { hotkey: 'n' } })

    expect(await pane.find({ key: 'note' })).toBeUndefined()
    await pane.press({ key: 'note-y' })
    expect(await pane.find({ key: 'note' })).toBeDefined()

    await pane.input({ key: 'note', text: 'Was kostet b?' })
    await clock.settle()
    // Enter attaches the note; nothing goes out until it is sent or a pick takes it.
    expect(sent).toEqual([])
    expect(await pane.find({ key: 'note' })).toBeUndefined()
    expect(await pane.find({ type: 'Text', text: '   ✎ ready: Was kostet b?' })).toBeDefined()
    expect(await pane.find({ key: 'pick-y-0' })).toMatchObject({ props: { label: 'b + ✎ note' } })
    await pane.press({ key: 'send-y' })
    await clock.settle()
    expect(sent).toEqual([{ text: 'Re decision "Y?" (y): Was kostet b?', asUser: true }])
    expect(await pane.find({ type: 'Text', text: /ready:/ })).toBeUndefined()
    expect(await pane.find({ type: 'Text', text: /✎ Was kostet b\?/ })).toBeDefined()

    // The model updating the decision keeps the note.
    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'y', title: 'Y, revised?', context: 'Why it matters.' }] })
    await clock.settle()
    expect(await pane.find({ type: 'Text', text: /✎ Was kostet b\?/ })).toBeDefined()
  })

  test('j/k move the selection, and only the selected decision\'s options carry digits', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    await $.tool.call({ tool: TOOL, action: 'open', decisions: twoDecisions })
    await clock.settle()
    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'decisions', props: PANE })

    expect(await pane.find({ key: 'pick-x-0' })).toMatchObject({ props: { hotkey: '1' } })
    expect((await pane.find({ key: 'pick-y-0' }))?.props.hotkey).toBeUndefined()
    await pane.press({ key: 'next' })
    expect((await pane.find({ key: 'pick-x-0' }))?.props.hotkey).toBeUndefined()
    expect(await pane.find({ key: 'pick-y-0' })).toMatchObject({ props: { hotkey: '1' } })
    expect(await pane.find({ type: 'Text', text: '▶ Y?' })).toBeDefined()
    // Wraps around at either end.
    await pane.press({ key: 'next' })
    expect(await pane.find({ type: 'Text', text: '▶ X?' })).toBeDefined()
    await pane.press({ key: 'prev' })
    expect(await pane.find({ type: 'Text', text: '▶ Y?' })).toBeDefined()
  })

  test('picking an option sends it as the person\'s choice and closes the decision', async ($, on) => {
    const clock = mock.clock(on)
    const shown = panes(on)
    const sent: { text: string; asUser?: true }[] = []
    on('prompt.submit', (_$, e) => {
      sent.push({ text: e.text, asUser: e.origin.kind === 'plugin' ? e.origin.asUser : undefined })

      return { text: e.text }
    })
    on('ui.toast', () => ({ value: undefined }))
    await $.tool.call({ tool: TOOL, action: 'open', decisions: twoDecisions })
    await clock.settle()
    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'decisions', props: PANE })

    await pane.press({ key: 'pick-y-0' })
    await clock.settle()
    expect(sent).toEqual([{ text: 'Decided "Y?" (y): b', asUser: true }])
    expect(await pane.find({ type: 'Text', text: /Y\?/ })).toBeUndefined()
    expect(await pane.find({ type: 'Text', text: /X\?/ })).toBeDefined()

    await pane.press({ key: 'pick-x-0' })
    await clock.settle()
    expect(sent.at(-1)).toEqual({ text: 'Decided "X?" (x): a', asUser: true })
    expect(shown.has('decisions')).toBe(false)
  })

  test('a pick lifts the desktop\'s waiting mark before it is sent, and again after a turn without a new question', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    const marks: string[] = []
    on('prompt.submit', (_$, e) => {
      marks.push('submit')
      return { text: e.text }
    })
    on('ui.toast', () => ({ value: undefined }))
    on('turn.start', (_$, e) => ({ turnId: e.turnId }))
    on('turn.complete', () => ({ text: '' }))
    on('mcp.call', (_$, e) => {
      marks.push(`${e.server}/${e.tool}/${String(e.args.session_id)}`)
      return { value: { content: [], isError: false } }
    })
    await $.tool.call({ tool: TOOL, action: 'open', decisions: twoDecisions })
    await clock.settle()
    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'decisions', props: PANE })

    // The press: the mark goes first, the prompt after it.
    const mark = 'ccd_sidebar/mark_completed/self'
    await pane.press({ key: 'pick-y-0' })
    await clock.settle()
    expect(marks).toEqual([mark, 'submit'])

    // The pick's turn ends with a statement: lifted again once the app sees the session idle.
    await $.turn.start({ turnId: 't1', text: 'Decided "Y?" (y): b' } as never)
    await $.turn.complete({ turnId: 't1', reason: 'answer', durationMs: 1, answer: 'Done.\n\nNothing left.', isAborted: false } as never)
    await clock.advance(2000)
    expect(marks).toEqual([mark, 'submit', mark])

    // It ends with a new question: the waiting mark stays.
    await pane.press({ key: 'pick-x-0' })
    await clock.settle()
    await $.turn.start({ turnId: 't2', text: 'Decided "X?" (x): a' } as never)
    await $.turn.complete({ turnId: 't2', reason: 'answer', durationMs: 1, answer: 'Done.\n\nShall I push?', isAborted: false } as never)
    await clock.advance(5000)
    expect(marks).toEqual([mark, 'submit', mark, mark, 'submit'])

    // A typed prompt's turn is the app's own to settle.
    await $.turn.start({ turnId: 't3', text: 'typed' } as never)
    await $.turn.complete({ turnId: 't3', reason: 'answer', durationMs: 1, answer: 'Done.', isAborted: false } as never)
    await clock.advance(5000)
    expect(marks).toHaveLength(5)
  })

  test('a pick takes the attached note along, and a note keeps its lines', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    const sent: string[] = []
    const toasts: string[] = []
    on('prompt.submit', (_$, e) => {
      sent.push(e.text)

      return { text: e.text }
    })
    on('ui.toast', (_$, e) => {
      toasts.push(String(e.text))
      return { value: undefined }
    })
    on('ui.focus', () => ({}))
    await $.tool.call({ tool: TOOL, action: 'open', decisions: twoDecisions })
    await clock.settle()
    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'decisions', props: PANE })

    await pane.press({ key: 'note-x' })
    expect(await pane.find({ key: 'note' })).toMatchObject({ props: { rows: 3, submitLabel: 'attach' } })
    await pane.input({ key: 'note', text: 'first\nsecond' })
    await clock.settle()
    expect(await pane.find({ type: 'Text', text: '   ✎ ready: first' })).toBeDefined()
    // Editing shows the attached note in the field again.
    await pane.press({ key: 'note-x' })
    expect(await pane.find({ key: 'note' })).toMatchObject({ props: { value: 'first\nsecond' } })
    await pane.input({ key: 'note', text: 'first\nsecond' })
    await pane.press({ key: 'send-x' })
    await clock.settle()
    expect(sent).toEqual(['Re decision "X?" (x): first\nsecond'])
    expect(toasts.at(-1)).toBe('Note sent, decision stays open.')
    expect(await pane.find({ type: 'Text', text: '   ✎ first' })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: '     second' })).toBeDefined()

    await pane.press({ key: 'note-y' })
    await pane.input({ key: 'note', text: 'only if cheap' })
    await clock.settle()
    expect(await pane.find({ key: 'note-y' })).toMatchObject({ props: { label: '✎ Edit note' } })
    await pane.press({ key: 'pick-y-0' })
    await clock.settle()
    expect(sent.at(-1)).toBe('Decided "Y?" (y): b\nNote: only if cheap')
    expect(toasts.at(-1)).toBe('Sent: b + note')
  })

  test('while a turn runs the pane says a pick waits for its next step, and a subagent\'s turn does not count', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    const toasts: string[] = []
    on('ui.toast', (_$, e) => {
      toasts.push(String(e.text))
      return { value: undefined }
    })
    on('prompt.submit', (_$, e) => ({ text: e.text }))
    on('turn.start', (_$, e) => ({ turnId: e.turnId }))
    on('turn.complete', () => ({ text: '' }))
    await $.tool.call({ tool: TOOL, action: 'open', decisions: twoDecisions })
    await clock.settle()
    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'decisions', props: PANE })
    expect(await pane.find({ type: 'Text', text: /Claude is working/ })).toBeUndefined()

    await $.turn.start({ turnId: 'a1', text: '', agentId: 'sub-1' } as never)
    expect(await pane.find({ type: 'Text', text: /Claude is working/ })).toBeUndefined()

    await $.turn.start({ turnId: 't1', text: '' } as never)
    expect(await pane.find({ type: 'Text', text: /⏳ Claude is working/ })).toBeDefined()
    await pane.press({ key: 'pick-x-0' })
    expect(toasts.at(-1)).toBe('Queued: a. Claude gets it with its next step.')

    // A subagent ending leaves the main turn running.
    await $.turn.complete({ turnId: 'a1', agentId: 'sub-1', reason: 'answer', durationMs: 1, answer: '', isAborted: false } as never)
    expect(await pane.find({ type: 'Text', text: /Claude is working/ })).toBeDefined()

    await $.turn.complete({ turnId: 't1', reason: 'answer', durationMs: 1, answer: '', isAborted: false } as never)
    expect(await pane.find({ type: 'Text', text: /Claude is working/ })).toBeUndefined()
    await pane.press({ key: 'pick-y-0' })
    expect(toasts.at(-1)).toBe('Sent: b')
  })

  test('an empty note cancels, and the mobile app draws no note field', async ($, on) => {
    const clock = mock.clock(on)
    panes(on)
    const sent: string[] = []
    on('prompt.submit', (_$, e) => {
      sent.push(e.text)

      return { text: e.text }
    })
    on('ui.focus', () => ({}))
    await $.tool.call({ tool: TOOL, action: 'open', decisions: twoDecisions })
    await clock.settle()

    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'decisions', props: PANE })
    await pane.press({ key: 'note-x' })
    await pane.input({ key: 'note', text: '   ' })
    expect(sent).toEqual([])
    expect(await pane.find({ key: 'note' })).toBeUndefined()

    const phone = await $.ui.mount({ plugin: PLUGIN, surface: 'mobile', component: 'Pane', requestId: 'decisions', props: PANE })
    expect(await phone.find({ key: 'note-x' })).toBeUndefined()
  })

  test('a sent note is drawn green like a typed prompt', async ($, on) => {
    engineDraws(on)
    const ui = await $.ui.mount({
      plugin: PLUGIN,
      surface: 'terminal',
      component: 'UserMessage',
      props: { text: 'Re decision', origin: { kind: 'plugin', name: 'open-decisions', asUser: true }, isExpanded: false },
    })
    expect((await ui.find({ type: 'Text', text: 'Re decision' }))?.props.color).toBe('green')
  })
})

describe('answers given while Claude works', () => {
  const X = { id: 'x', title: 'X?', context: 'Why it matters.', options: [{ label: 'a' }] }
  const Y = { id: 'y', title: 'Y?', context: 'Why it matters.', options: [{ label: 'b' }] }
  const WAITS = /on the way to Claude/

  // Both decisions open in the pane; `enter` answers each prompt of the plugin's as the engine would.
  const session = async ($: Engine, on: On, enter: (text: string) => unknown = text => ({ text })) => {
    const clock = mock.clock(on)
    const shown = panes(on)
    const store = new Map<string, unknown>()
    const sent: { text: string; asUser?: true }[] = []
    const toasts: string[] = []
    on('store.get', (_$, e) => ({ value: store.get(e.key) }))
    on('store.set', (_$, e) => {
      store.set(e.key, e.value)
      return { value: undefined }
    })
    on('store.delete', (_$, e) => {
      store.delete(e.key)
      return { value: undefined }
    })
    on('store.keys', () => ({ value: [...store.keys()] }))
    on('session.id', () => ({ value: 's1' }))
    on('session.start', (_$, e) => ({ cwd: e.cwd }))
    on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
    on('turn.start', (_$, e) => ({ turnId: e.turnId }))
    on('turn.complete', () => ({ text: '' }))
    on('classic.PostToolBatch', () => ({}))
    on('prompt.submit', (_$, e) => {
      sent.push({ text: e.text, asUser: e.origin.kind === 'plugin' ? e.origin.asUser : undefined })
      return enter(e.text) as { text: string }
    })
    on('ui.toast', (_$, e) => {
      toasts.push(String(e.text))
      return { value: undefined }
    })
    on('ui.focus', () => ({}))
    await $.tool.call({ tool: TOOL, action: 'open', decisions: [X, Y] })
    await clock.settle()
    const pane = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'decisions', props: PANE })
    const note = async (id: string, text: string) => {
      await pane.press({ key: `note-${id}` })
      await pane.input({ key: 'note', text })
    }

    return { clock, shown, store, sent, toasts, pane, note }
  }

  const begin = ($: Engine, text = 'typed') => $.turn.start({ turnId: 't1', text } as never)
  const finish = ($: Engine, reason = 'answer') =>
    $.turn.complete({ turnId: 't1', reason, durationMs: 1, answer: 'Done.', isAborted: reason === 'aborted' } as never)
  // The calls of one step are done, the main conversation's or those of the subagent named.
  const step = ($: Engine, agent?: string) =>
    $.classic.PostToolBatch({ tool_calls: [], ...(agent === undefined ? {} : { agent_id: agent }) } as never)

  test('a pick goes in with the main conversation\'s next step, and shows as waiting until then', async ($, on) => {
    const { clock, store, sent, pane } = await session($, on)
    const band = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', requestId: 'band', props: BAND })
    await begin($)
    await pane.press({ key: 'pick-y-0' })
    await clock.settle()
    expect(sent).toEqual([])
    expect(await pane.find({ type: 'Text', text: WAITS })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: '   Y? b' })).toBeDefined()
    expect(await band.find({ key: 'decisions' })).toMatchObject({ props: { label: '◆ 1 open decision · ⏳ 1 answer on the way' } })
    expect(store.has('waiting:s1')).toBe(true)

    // A subagent's step carries nothing to the main conversation.
    await step($, 'sub-1')
    await clock.settle()
    expect(sent).toEqual([])

    await step($)
    await clock.settle()
    expect(sent).toEqual([{ text: 'Decided "Y?" (y): b', asUser: true }])
    expect(await pane.find({ type: 'Text', text: WAITS })).toBeUndefined()
    expect(await band.find({ key: 'decisions' })).toMatchObject({ props: { label: '◆ 1 open decision' } })
    expect([...store.keys()]).toEqual([expect.stringMatching(/^closed:/)])

    // Neither a later step nor the turn's end sends it again.
    await step($)
    await finish($)
    await clock.advance(5000)
    expect(sent).toHaveLength(1)
  })

  test('a turn that ends before its next step sends all that waits in one prompt', async ($, on) => {
    const { clock, shown, sent, pane, note } = await session($, on)
    await begin($)
    await note('x', 'Why not both?')
    await pane.press({ key: 'send-x' })
    await note('y', 'only if cheap')
    await pane.press({ key: 'pick-y-0' })
    await pane.press({ key: 'pick-x-0' })
    await clock.settle()
    expect(sent).toEqual([])
    // Nothing is open any more, yet the pane stays for what waits.
    expect(shown.has('decisions')).toBe(true)

    await finish($)
    await clock.settle()
    const text = 'Re decision "X?" (x): Why not both?\n\nDecided "Y?" (y): b\nNote: only if cheap\n\nDecided "X?" (x): a'
    expect(sent).toEqual([{ text, asUser: true }])
    expect(shown.has('decisions')).toBe(false)
  })

  test('a pick at the very moment the turn ends goes in once', async ($, on) => {
    const { clock, sent, pane } = await session($, on)
    await begin($)
    await Promise.all([pane.press({ key: 'pick-y-0' }), finish($)])
    await clock.settle()
    expect(sent.map(one => one.text)).toEqual(['Decided "Y?" (y): b'])

    await begin($)
    await Promise.all([finish($), pane.press({ key: 'pick-x-0' })])
    await clock.settle()
    expect(sent.map(one => one.text)).toEqual(['Decided "Y?" (y): b', 'Decided "X?" (x): a'])
  })

  test('a sent note joins its decision once Claude got it', async ($, on) => {
    const { clock, sent, toasts, pane, note } = await session($, on)
    await begin($)
    await note('x', 'What does a cost?\nRoughly.')
    await pane.press({ key: 'send-x' })
    await clock.settle()
    expect(toasts.at(-1)).toBe('Note queued, decision stays open. Claude gets it with its next step.')
    expect(await pane.find({ type: 'Text', text: '   X? ✎ What does a cost?' })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: '   ✎ What does a cost?' })).toBeUndefined()

    await step($)
    await clock.settle()
    expect(sent).toEqual([{ text: 'Re decision "X?" (x): What does a cost?\nRoughly.', asUser: true }])
    expect(await pane.find({ type: 'Text', text: WAITS })).toBeUndefined()
    expect(await pane.find({ type: 'Text', text: '   ✎ What does a cost?' })).toBeDefined()
    expect(await pane.find({ key: 'pick-x-0' })).toBeDefined()
  })

  test('the tool names what is answered already, and does not open it again until Claude got it', async ($, on) => {
    const { clock, pane, note } = await session($, on)
    const again = { ...Y, title: 'Y, once more?' }
    await begin($)
    await pane.press({ key: 'pick-y-0' })
    await note('x', 'Why?')
    await pane.press({ key: 'send-x' })
    const answered = 'Answered by the user, on its way to the main conversation as a message; do not ask again:'
    expect((await $.tool.call({ tool: TOOL, action: 'open', decisions: [again] })).result).toBe(
      `Open decisions:\n- x: X?\n${answered}\n- y: Y? (the choice)\n- x: X? (a note)`,
    )
    expect(await pane.find({ key: 'pick-y-0' })).toBeUndefined()

    await step($)
    await clock.settle()
    expect((await $.tool.call({ tool: TOOL, action: 'open', decisions: [again] })).result).toBe('Open decisions:\n- x: X?\n- y: Y, once more?')
    expect(await pane.find({ key: 'pick-y-0' })).toBeDefined()
  })

  test('a stopped turn brings the pick back with its note, to be picked again', async ($, on) => {
    let isStopped = true
    const { clock, store, sent, toasts, pane, note } = await session($, on, text => (isStopped ? { drop: 'the session was stopped' } : { text }))
    await begin($)
    await note('y', 'only if cheap')
    await pane.press({ key: 'pick-y-0' })
    await finish($, 'aborted')
    await clock.settle()
    expect(toasts.at(-1)).toBe('Not sent: the session was stopped')
    expect(await pane.find({ type: 'Text', text: WAITS })).toBeUndefined()
    expect(await pane.find({ type: 'Text', text: '   ✎ ready: only if cheap' })).toBeDefined()
    expect([...store.keys()]).toEqual([])

    isStopped = false
    await pane.press({ key: 'pick-y-0' })
    await clock.settle()
    expect(sent.at(-1)?.text).toBe('Decided "Y?" (y): b\nNote: only if cheap')
    expect(await pane.find({ key: 'pick-y-0' })).toBeUndefined()
  })

  test('a prompt the running turn does not take is made again when it ends', async ($, on) => {
    let isRefused = true
    const { clock, sent, pane } = await session($, on, text => {
      if (isRefused) throw new Error('not now')
      return { text }
    })
    await begin($)
    await pane.press({ key: 'pick-y-0' })
    await step($)
    await clock.settle()
    expect(sent).toHaveLength(1)
    expect(await pane.find({ type: 'Text', text: WAITS })).toBeDefined()

    isRefused = false
    await finish($)
    await clock.settle()
    expect(sent).toHaveLength(2)
    expect(await pane.find({ type: 'Text', text: WAITS })).toBeUndefined()
  })

  test('quick picks in an idle session: the first starts the turn, the others go in with its first step', async ($, on) => {
    const entering: (() => void)[] = []
    const { clock, sent, toasts, pane, note } = await session($, on, text => new Promise(resolve => entering.push(() => resolve({ text }))))
    void pane.press({ key: 'pick-y-0' })
    await clock.settle()
    await note('x', 'Why?')
    await pane.press({ key: 'send-x' })
    await pane.press({ key: 'pick-x-0' })
    expect(toasts.at(-1)).toBe('Queued: a. Claude gets it with its next step.')
    expect(sent.map(one => one.text)).toEqual(['Decided "Y?" (y): b'])

    await begin($, 'Decided "Y?" (y): b')
    entering[0]?.()
    await clock.settle()
    expect(sent).toHaveLength(1)
    await step($)
    await clock.settle()
    expect(sent.at(-1)?.text).toBe('Re decision "X?" (x): Why?\n\nDecided "X?" (x): a')
    entering[1]?.()
    await clock.settle()
    expect(await pane.find({ type: 'Text', text: WAITS })).toBeUndefined()
  })

  test('a double click is one answer', async ($, on) => {
    const { clock, sent, pane } = await session($, on)
    await Promise.all([pane.press({ key: 'pick-y-0' }), pane.press({ key: 'pick-y-0' })])
    await clock.settle()
    expect(sent).toHaveLength(1)
  })

  test('answers still waiting when the process ended go in once after a restart', async ($, on) => {
    const { clock, store, sent, pane } = await session($, on)
    const kept = (one: typeof X, key: string) => ({ ...one, source: 'tool', key })
    const others = [{ decision: kept(X, 'k-other'), pick: 'a', note: '', at: 0 }]
    store.set('waiting:s1', [
      { decision: kept(Y, 'k-y'), pick: 'b', note: 'only if cheap', at: 0 },
      { decision: kept({ ...X, id: 'z' }, 'k-z'), pick: 'a', note: '', at: 0 },
      { decision: kept(X, 'k-x'), note: 'Why?', at: 0 },
    ])
    // This one had arrived, and another session's are not this one's to send.
    store.set('closed:k-z', 0)
    store.set('waiting:s2', others)
    const start = () => $.session.start({ cwd: '.', surface: 'desktop', isInteractive: true } as never)
    await start()
    await clock.settle()
    expect(sent).toEqual([{ text: 'Decided "Y?" (y): b\nNote: only if cheap\n\nRe decision "X?" (x): Why?', asUser: true }])
    expect(await pane.find({ key: 'pick-y-0' })).toBeUndefined()
    expect(await pane.find({ key: 'pick-x-0' })).toBeDefined()
    expect(store.has('waiting:s1')).toBe(false)
    expect(store.get('waiting:s2')).toEqual(others)
    expect(store.has('closed:k-y')).toBe(true)

    await start()
    await clock.settle()
    expect(sent).toHaveLength(1)
  })

  test('/clear drops what waits', async ($, on) => {
    const { clock, store, sent, pane } = await session($, on)
    await begin($)
    await pane.press({ key: 'pick-y-0' })
    await $.session.end({ reason: 'clear', sessionId: 's1' } as never)
    await begin($)
    await finish($)
    await clock.settle()
    expect(sent).toEqual([])
    expect(store.has('waiting:s1')).toBe(false)
  })

  // The engine takes the press for the person's own turn only while it runs.
  test('an idle pick goes in before its press is over, however long the desktop takes to lift its mark', async ($, on) => {
    const order: string[] = []
    const lift: (() => void)[] = []
    on('mcp.call', () => new Promise(resolve => lift.push(() => resolve({ value: { content: [], isError: false } }))))
    const { clock, toasts, pane } = await session($, on, text => {
      order.push(`${text.slice(-1)} after ${toasts.length} toasts`)
      return { text }
    })
    const first = pane.press({ key: 'pick-y-0' })
    await clock.settle()
    expect(order).toEqual([])
    lift[0]?.()
    await first
    expect(order).toEqual(['b after 0 toasts'])
    expect(toasts).toEqual(['Sent: b'])

    // The mark's call hangs: the pick does not wait for it.
    const second = pane.press({ key: 'pick-x-0' })
    await clock.advance(1000)
    await second
    expect(order).toEqual(['b after 0 toasts', 'a after 1 toasts'])
  })

  test('the turn that took an answer lifts the desktop\'s waiting mark when it ends', async ($, on) => {
    let marks = 0
    on('mcp.call', () => {
      marks += 1
      return { value: { content: [], isError: false } }
    })
    const { clock, pane } = await session($, on)
    await begin($)
    await pane.press({ key: 'pick-y-0' })
    await step($)
    await clock.settle()
    expect(marks).toBe(0)
    await finish($)
    await clock.advance(2000)
    expect(marks).toBe(1)
  })
})

describe('decisions answered in the chat', () => {
  test('a message the user writes carries the open decisions for the model; a notification does not', async ($, on) => {
    const seen: { text: string; context?: readonly string[] }[] = []
    on('prompt.submit', (_$, e) => {
      seen.push({ text: e.text, ...(e.context === undefined ? {} : { context: e.context }) })
      return { text: e.text }
    })
    await $.prompt.submit({ text: 'nothing open', origin: { kind: 'composer' }, wait: false } as never)
    await $.tool.call({ tool: TOOL, action: 'open', decisions: [{ id: 'x', title: 'X?', context: 'Why it matters.', options: [{ label: 'a' }, { label: 'b' }] }] })
    await $.prompt.submit({ text: 'Nimm b', origin: { kind: 'composer' }, wait: false } as never)
    await $.prompt.submit({ text: 'build done', origin: { kind: 'task-notification' }, wait: false } as never)

    expect(seen[0]).toEqual({ text: 'nothing open' })
    expect(seen[1]?.context?.[0]).toContain('- x: X? Options: "a", "b".')
    expect(seen[1]?.context?.[0]).toContain('very first tool call')
    expect(seen[2]).toEqual({ text: 'build done' })
  })
})

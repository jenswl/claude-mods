export type DecisionOption = { label: string; note?: string }

/** A shell command of the main conversation running in the background: its task id and the call that started it. */
export type BackgroundShell = { id: string; call: string }

/** One decision left to the person: recorded by the model's tool call, or an open AskUserQuestion. */
export type Decision = {
  id: string
  title: string
  context?: string
  options: DecisionOption[]
  recommendation?: string
  source: 'tool' | 'ask'
  /** A dialog question: the AskUserQuestion call (tool_use_id) it belongs to. */
  call?: string
  /** A dialog question that takes several options. */
  multiSelect?: boolean
  /** The transcript row (requestId) the decision was raised in, once known. */
  anchor?: string
  /** A compaction of the conversation ran after the decision was raised: its row may be gone from the chat. */
  isCompacted?: boolean
  /** "Show" found its row no longer in the chat: the card says so instead of offering it. */
  isAnchorGone?: boolean
  /** The person's notes on it, oldest first, as sent back into the session. */
  notes?: string[]
  /** A recorded decision's token, shared with its copies in forked sessions: closed in one, it closes in all. */
  key?: string
}

/** Open decisions by id, in the order they were opened. */
export type OpenDecisions = Record<string, Decision>

/** A pick or note the person gave on a recorded decision, kept until the prompt carrying it is in the conversation. */
export type Answer = {
  /** The decision as it stood at the press: a pick that is refused opens it again. */
  decision: Decision
  /** The label of the picked option; absent on a note sent alone. */
  pick?: string
  /** The note sent with the pick, or alone; '' for none. */
  note: string
  /** When it was given, in ms since the epoch. */
  at: number
}

/** Where the main conversation stands: before its first turn, in a turn, or how its last turn ended. */
export type Phase = 'ready' | 'working' | 'done' | 'aborted' | 'error' | 'refusal'

declare module 'claude-code' {
  interface PluginState {
    'open-decisions': {
      /** Whether the person asked to see tool output (the toggle's target). */
      showOutput: boolean
      /** Animated 0..1 visibility of tool output; 0 is collapsed to one line. */
      reveal: number
      /** Animated 1..0 flash of the open-decision badge after its count changed. */
      pulse: number
      decisions: OpenDecisions
      /** Whether the decisions pane is wanted while decisions are open; a new decision wants it again. */
      panelWanted: boolean
      /** The decision the pane's `n` writes a note on; '' for the first one. */
      selected: string
      /** The decision whose note field is open; '' for none. */
      noting: string
      /** Notes entered but not sent yet, by decision id: a pick takes its note along. */
      staged: Record<string, string>
      /** Picks and notes on their way to Claude, oldest first; one given while it works waits for its next step. */
      waiting: Answer[]
      /** The options ticked so far on a multi-select dialog question, by decision id. */
      ticked: Record<string, string[]>
      /** The main conversation's phase; 'working' while its model turn runs, so a pick or note waits for its next step. */
      phase: Phase
      /** When the running main turn started, in ms since the epoch. */
      since: number
      /** The clock's latest reading while the main turn runs, once a second. */
      tick: number
      /** How long the last main turn took, in ms. */
      took: number
      /** The turn ids of the subagent and teammate turns running now. */
      agents: string[]
      /** The main conversation's shell commands running in the background, until their notification or TaskStop. */
      shells: BackgroundShell[]
    }
  }
}

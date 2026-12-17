# chat-highlighter

A Claude Code mod: colors your messages green and question dialogs light yellow, grays out tool output (hidden by default, toggle in the band above the prompt), and tracks open decisions in a pane where you can answer recorded decisions and waiting AskUserQuestion dialogs, with notes.

The band above the prompt shows:

- **Status**: `○ ready`, `◐ working 1:23` (clock ticks while Claude works), `? waiting for you: question` (a dialog is open), `● waiting for you` (open decisions after the turn), `✓ done in 2:10`, `■ interrupted`, `✕ stopped by an error`, `✕ refused`, plus `· N agents, N background commands running` for subagents and shell commands that run on in the background (until their completion notice or TaskStop).
- **`◆ N open decisions`**: click (or `d` while the band is focused) to show the decisions pane, also when Claude Desktop kept it undrawn or minimized it to a widget. Hide it with its **Hide** button; a new decision shows it again.
- **Tool output** toggle (`t`).

Decisions in the pane:

- Claude must give each recorded decision a **context** (what it is about, what depends on it) and a title that reads without the chat; a call without a context is refused.
- The reply a decision was raised in gets a quiet frame (`◆ open decision`). Hovering the decision in the pane lights that frame and the decision's title, and hovering the frame lights the decision. **↗ Show** scrolls to the reply when it is off screen.
- Open decisions stay with the conversation: a resume brings them back, and a forked session starts with its parent's. Decided, closed or dismissed in one session, a decision leaves the others within a few seconds (through the plugin's store, which sessions share). A session started fresh, without the parent's conversation, has no copy to close.

After a compaction the row a decision was raised in may be gone from the chat: "↗ Show" then says so, and the card shows "message no longer in the chat" in its place. A decision raised again after a compaction anchors at the row it is raised in now.

A decision may also be settled in the chat: a typed reply, or a button the app offers under the answer. While decisions are open, every message you write carries them for Claude (unseen in the chat), with the request to close one it settles as its first step, so the pane does not keep offering it until the turn ends.

Claude Desktop: the app marks a session "waiting" in its sidebar when an answer ends with a question, and lifts the mark only for a prompt typed in its own box. So the mod lifts the mark itself, as the row menu's "Mark as completed" does: at the press, before the pick or note is sent, and again when the turn it started ends without a new question. A failed attempt is logged once (debug log).

Not shown: a permission prompt that waits for you still reads as `working` (the engine gives mods no reliable signal for it on Claude Desktop).

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install chat-highlighter --marketplace jenswl/claude-mods
```

Answer `Add marketplace?` with `y`, then press Enter for the user scope. The mod is active right away.

From a shell instead:

```
claude plugin install chat-highlighter --marketplace jenswl/claude-mods
```

Desktop app (where `/plugin` does not run): click + next to the prompt box, then Plugins, Add marketplace with `jenswl/claude-mods`, then Add plugin.

## Update

```
claude plugin marketplace update jenswl-mods
claude plugin update chat-highlighter@jenswl-mods
```

Then restart the session or run `/reload-plugins`.

## License

MIT, see [LICENSE](../LICENSE).

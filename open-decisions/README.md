# open-decisions

A Claude Code mod that keeps track of what Claude is waiting on you for.

When Claude ends an answer with a decision for you, it records the decision in an **Open decisions** pane beside the chat: a title that reads on its own, the context, the options with what each one does, and Claude's recommendation. You answer with one click, attach a note, or ask a follow-up, even hours later and long after the question scrolled out of view.

![Claude Desktop with the Open decisions pane beside the chat: two decisions, each with context, options, notes and a starred recommendation; the band above the prompt reads "waiting for you" and "2 open decisions"](docs/screenshot.png)

## What you get

**The decisions pane**

- One card per open decision, with numbered options and the recommended one starred. Pick with a click or the digit keys, move between decisions with `j`/`k`, and write a note with `n`.
- You can answer while Claude is still working. The pick or note reaches it in the running turn, as soon as the tool calls under way are done; if the turn ends first, everything you answered goes in as one message. Until then the pane and the band show `⏳ N answers on the way`, Claude knows not to ask again, and a restart does not lose it.
- Claude has to give every decision a context and a title that names its subject. A decision without context is refused, so nothing reads as "Go with variant B?".
- Questions Claude asks through its own question dialog land in the pane too, and you can answer them from either place.
- The reply a decision came from gets a quiet frame. Hovering a card lights its reply, hovering the reply lights its card, and **↗ Show** scrolls to it.
- A decision you settle in the chat, by a typed reply or a suggested-answer button, is closed by Claude as its first step, so the pane does not keep offering it.
- Decisions stay with the conversation. A resume brings them back, a forked session starts with its parent's, and a decision closed in one session leaves the others within seconds.

**The band above the prompt**

- Status: `◐ working 1:23` with a running clock, `? waiting for you`, `✓ done in 2:10`, `■ interrupted`, `✕ stopped by an error`, plus how many subagents and background commands are still running.
- `◆ N open decisions` opens the pane (click, or `d`). The pane's **Hide** button puts it away until the next decision.
- A toggle for tool output (`t`), which is hidden by default.

**Highlighting**

Your own messages are drawn green and question dialogs get a light-yellow frame, so the turns you took stand out from Claude's output.

## Phone widget

Off by default. Turned on, every open decision is also a small file in your own Google Drive (`open-decisions-mailbox …`), where the Claude Home Screen widget "Offene Entscheidungen" shows it and writes your pick back.

1. Connect Google Drive in Claude's settings; `/mcp` then lists it as `claude.ai Google Drive`.
2. Run `/plugin configure open-decisions@jenswl-mods` and turn on **Phone widget**, then `/reload-plugins`.

- **What leaves the machine:** title, context, options with notes, and the name of the project folder. Leave it off where decisions must not go to your Drive.
- The mod looks every 20 seconds, and only while decisions are open. A pick is taken only if it names an option of the question as it stands now.
- The session has to be running. An answer given while it is closed waits in Drive and is taken when you resume it; one given after you stopped a turn waits until you type something.
- **Quick notes:** set up to 4 short notes under **Quick notes** (`one; two; three`); the widget offers them, and the one you tap goes along with your pick. Only these notes are taken from Drive, no other text.
- Notes of your own words and questions that take several options stay in the pane.
- Answered and closed decisions go to Drive's trash. Files left behind by lost sessions follow after 14 days.

## Claude Desktop

- The pane opens beside the chat. When the app kept it closed or shrank it to a widget, the badge brings it back.
- The app marks a session "waiting" in its sidebar when an answer ends with a question, and clears the mark only for a prompt typed in its own box. The mod clears it when you answer from the pane, as the row menu's "Mark as completed" does.
- After a compaction the reply a decision came from may be gone from the chat. **↗ Show** then says so, and the card says "message no longer in the chat".

## Limits

- A long command, or a subagent Claude waits for, holds back an answer given meanwhile until it is done. If you stop the turn, what was still on the way is not sent: the decision opens again, with your note.
- Only an answer given while Claude is idle counts as a turn of your own. One given while it works does not, so Claude Desktop may refuse what needs your own turn, such as starting a new session.
- A permission prompt waiting for you still shows as `working`, because the plugin API gives mods no reliable signal for it on Claude Desktop.
- The mod uses Claude Code's function-hooks plugin API, which is in early access and may change between releases.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install open-decisions --marketplace jenswl/claude-mods
```

Answer `Add marketplace?` with `y`, then press Enter for the user scope. The mod is active right away.

From a shell instead:

```
claude plugin install open-decisions --marketplace jenswl/claude-mods
```

Desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `jenswl/claude-mods`, then **Add plugin**.

## Update

```
claude plugin marketplace update jenswl-mods
claude plugin update open-decisions@jenswl-mods
```

Then restart the session or run `/reload-plugins`.

### Coming from chat-highlighter

This mod was called `chat-highlighter` up to version 0.13. Remove the old one, then install this one:

```
claude plugin uninstall chat-highlighter@jenswl-mods
claude plugin marketplace update jenswl-mods
claude plugin install open-decisions@jenswl-mods
```

Decisions still open in a running session are not carried over.

## License

MIT, see [LICENSE](../LICENSE).

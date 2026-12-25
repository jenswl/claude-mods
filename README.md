# claude-mods

Mods for [Claude Code](https://claude.com/claude-code): changes to Claude's own interface and behaviour. This repository is a plugin marketplace (`jenswl-mods`); each mod lives in its own folder.

| Mod | What it does |
| --- | --- |
| [open-decisions](open-decisions/) | Tracks the decisions Claude leaves to you in a pane beside the chat, with context, options and a recommendation, answered with one click; plus a status band above the prompt and highlighted user messages. |
| [sitzungen](sitzungen/) | A "Sitzungen" pane (German) that keeps the status files `.analysis/sitzungen/*.md` of all sessions of a project in view as cards: traffic light, progress, next step, what each waits for, sub-sessions inside their parent, and a click that opens the session beside the chat. |

[![open-decisions in Claude Desktop: the Open decisions pane beside the chat, with two decisions, their options and a starred recommendation](open-decisions/docs/screenshot.png)](open-decisions/)

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install open-decisions --marketplace jenswl/claude-mods
```

Answer `Add marketplace?` with `y`, then press Enter for the user scope.

From a shell instead:

```
claude plugin install open-decisions --marketplace jenswl/claude-mods
```

Desktop app (where `/plugin` does not run): click + next to the prompt box, then Plugins, Add marketplace with `jenswl/claude-mods`, then Add plugin.

Once the marketplace is added, the other mods in it install by name, e.g. `/plugin install <mod>@jenswl-mods`.

## Note

The mods use Claude Code's function-hooks plugin API, which is in early access and may change between releases.

## License

MIT, see [LICENSE](LICENSE).

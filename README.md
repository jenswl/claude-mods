# claude-mods

Mods for [Claude Code](https://claude.com/claude-code): changes to Claude's own interface and behaviour. This repository is a plugin marketplace (`jenswl-mods`); each mod lives in its own folder.

| Mod | What it does |
| --- | --- |
| [chat-highlighter](chat-highlighter/) | Colors your messages, grays out tool output, and tracks open decisions in a pane you can answer from, with a status band above the prompt. |

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install chat-highlighter --marketplace jenswl/claude-mods
```

Answer `Add marketplace?` with `y`, then press Enter for the user scope.

From a shell instead:

```
claude plugin install chat-highlighter --marketplace jenswl/claude-mods
```

Desktop app (where `/plugin` does not run): click + next to the prompt box, then Plugins, Add marketplace with `jenswl/claude-mods`, then Add plugin.

Once the marketplace is added, the other mods in it install by name, e.g. `/plugin install <mod>@jenswl-mods`.

## Note

The mods use Claude Code's function-hooks plugin API, which is in early access and may change between releases.

## License

MIT, see [LICENSE](LICENSE).

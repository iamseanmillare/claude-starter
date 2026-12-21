# qa/config — harness configuration specs

The config spec, split by area because one file was too big to read whole. Each piece is a spec
of its own with the sections `qa/INDEX.md` defines; its **Key Files** decide which files it owns.
This file routes only and holds no rules.

## Modules

- [console](console.md) — The Console mod: its panel and tabs, the band above the prompt, To-Do and Health, and the live checks it runs.
- [agents](agents.md) — The user-scope subagents in `agents/`: each one's model, tools and limits, and the audit and video boards they serve.
- [instructions](instructions.md) — `CLAUDE.md` and `README.md`: what the always-on rules say, why, and what decides whether a rule earns its place.
- [settings](settings.md) — `settings.json` and `.gitignore`: hook and permission wiring, env keys, effort and context, update and remote settings, and what stays out of git. Holds every config rule no other piece owns.

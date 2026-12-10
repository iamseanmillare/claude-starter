# qa/rinnegan — knowledge brain specs

The rinnegan spec, split by area because one file was too big to read whole. Each piece is a spec
of its own with the sections `qa/INDEX.md` defines; its **Key Files** decide which code it owns.
This file routes only and holds no rules.

## Modules

- [recall](recall.md) — Auto-recall on each prompt: trigger matching, the Haiku check and closeness gate, the prompt journal, and the benchmark that measures recall.
- [search](search.md) — Search on request: lookup.js keyword search, its semantic fallback, and the embeddings behind it.
- [sessions](sessions.md) — Sessions: digests, how tag-digest.js files them, and the session-start handoff list.
- [data](data.md) — The data files, their indexes, lint, project tagging and the shared helpers; catch-all for every rinnegan/ file no other piece names.
- [qa-tooling](qa-tooling.md) — The qa staleness checker, qa-update.js: file-to-spec mapping, staleness, scaffolding, audit and the size alarm.

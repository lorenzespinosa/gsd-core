---
type: Fixed
pr: 6248
---
**`/gsd-verify-work` checks each path in a multi-file backtick span on its own** — a claimed-files span like `` `src/a.py src/b.py` `` (or the comma-separated form) is now probed per path, so files that exist are no longer reported missing and the check budget is no longer consumed by a joined string that can never resolve. The split decision is made by the filesystem, not the text: when the whole span resolves to one existing file it stays a single candidate however path-shaped its tokens look — a name with a space (`docs/My File.md`), a directory with a dot and a space (`docs/v1.0 plan/a.md`) and a literal comma-plus-space inside a filename (`docs/a.md, b/c.md`) are probed as the one path they name. Scope of the split: same-line spans separated by spaces, commas or semicolons; other separators (a trailing `:` or `.`, the word `and`) leave the span one joined candidate, exactly as before.

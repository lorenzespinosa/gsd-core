---
type: Fixed
pr: 6344
---
**The workflow guard now examines every statement of a compound command** — `git add -f` (and other force forms) is blocked wherever it appears in a Bash command: glued to any unquoted statement separator (`;`, `&&`, `||`, `|`, `|&`, a single `&`), on a new line (LF, CR, CRLF), after a collapsed run of operators (`&&&`, `;;`), or behind an escaped quote (`echo \"; git add -f x; echo \"`), instead of being silently allowed. Operators inside quotes stay within their word, an unterminated quote keeps the rest of the command in one statement, and escaped operators (`echo a\;git …`) correctly stay one statement. The quote-aware statement split now lives once in the shared token scanner (`splitShellStatements`, exported beside `tokenizeShellLike` and re-exported through `hooks/lib/git-cmd.js`) instead of a second hand-written scanner inside the hook, with property and parity tests pinning its behavior.

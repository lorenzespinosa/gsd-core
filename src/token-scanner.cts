/**
 * token-scanner.cts — the tokenizer-first seam for stateful grammars (ADR-3212
 * §4, epic #3212 Phase 3, #3414).
 *
 * Source in src/token-scanner.cts, compiled to gsd-core/bin/lib/token-scanner.cjs
 * (gitignored), per the repo's ADR-457 build-at-publish convention.
 *
 * Generalizes the proven `hooks/lib/git-cmd.js` token-walk (#3129 — "has not
 * re-opened") into a primitive other stateful-grammar consumers can share.
 * `git-cmd.js` migrates onto `tokenizeShellLike` with zero behavior change
 * (ADR §6); its own env-prefix/flag/subcommand walk logic stays put — only
 * the character-level tokenizer moves here.
 *
 * `indentWidth` is the primitive `src/decisions.cts`'s #3169 fix needs: a
 * decision-bullet list can NEST (a bullet elaborating on an already-open
 * decision, indented deeper than it), and a per-line regex cannot see that
 * nesting — only tracking indentation relative to the currently-open
 * decision can (ADR §4 criterion 1). See
 * .gsd/phase/chore-3414-tokenizer-first-seam/40-design.md §1.3 for the
 * disproven bold-run-content-classification alternative and why nesting
 * depth, not bullet content, is the actual distinguishing signal.
 *
 * `splitShellStatements` (#6242) is the seam's operator awareness: the same
 * quote grammar as `tokenizeShellLike`, extended with an outside-quotes
 * escape arm, splitting at unquoted statement separators so guard-style
 * consumers examine every statement of a compound command. One owner for the
 * quote-aware scan — the guard no longer carries a hand-written twin.
 */

/**
 * Tokenize a shell-like command string: whitespace-split, with single- and
 * double-quoted spans taken as one token each. No escape handling, no
 * brace/variable expansion — matches `hooks/lib/git-cmd.js`'s original
 * `tokenize()` exactly (parity-asserted in tests/token-scanner.test.cjs).
 *
 * NOTE (#6242 review, Minor 3): "no escape handling" applies EVERYWHERE here,
 * including inside double quotes — `"a\"b"` closes the quote at the `"` after
 * the backslash and starts a new (unterminated) span at `b"`. Bash itself
 * keeps the string open (`\"` is an escaped quote in double quotes); this
 * documented divergence is shared byte-for-byte by `splitShellStatements`
 * below (Minor 6's parity test fails if the two surfaces ever disagree), so
 * callers get one quote grammar, not two. Changing it here is a
 * behavior-changing migration under ADR-3212 §6, not a fix to slip into #6242.
 */
export function tokenizeShellLike(cmd: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  const len = cmd.length;

  while (i < len) {
    while (i < len && /\s/.test(cmd[i])) i++;
    if (i >= len) break;

    let token = '';
    while (i < len && !/\s/.test(cmd[i])) {
      if (cmd[i] === "'") {
        i++;
        while (i < len && cmd[i] !== "'") token += cmd[i++];
        if (i < len) i++;
      } else if (cmd[i] === '"') {
        i++;
        while (i < len && cmd[i] !== '"') token += cmd[i++];
        if (i < len) i++;
      } else {
        token += cmd[i++];
      }
    }
    if (token) tokens.push(token);
  }

  return tokens;
}

/**
 * Statement-separator characters for `splitShellStatements`: `;`, `&`, `|`
 * (covering `;` `&&` `||` `|` `|&` and a single `&`) plus the line
 * terminators `\n` and `\r` (covering LF, CR and CRLF). Module-private.
 */
function isStatementOperatorChar(ch: string): boolean {
  return ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '\r';
}

// Why a run collapses (review of PR 6344, Major 1): `echo hi&&&git …` is ONE
// boundary between two statements, not three. Bash rejects `&&&`/`;;` as
// syntax errors and reads a bare CR as word text, so splitting a run
// examines MORE statements than bash would run — the conservative
// (over-examine) direction for a guard, never the bypass direction. CRLF is
// the realistic multi-line shape and separates at its LF in bash too.

// Quote handling mirrors `tokenizeShellLike`'s EXACTLY (Minor 6's parity
// test fails if the two surfaces diverge): a quote char opens a span that
// runs to the next occurrence of the same char — no escapes inside — and an
// operator inside a CLOSED quote is never a split point. An UNTERMINATED
// quote swallows the remainder of the input into the current statement
// (Postel-reading of untrusted input: one over-long statement, not a
// phantom split). The one recorded divergence from real bash, shared with
// `tokenizeShellLike`'s documented no-escape behavior: `\"` inside double
// quotes CLOSES the quote here, where bash would extend the string.

// Escape arm (review Minor 3), OUTSIDE quotes only — where shell semantics
// are unambiguous: a backslash makes the NEXT character literal. Both
// characters stay in the statement; the escaped character cannot open a
// quote or separate. `echo a\;git add -f x` is ONE statement (in bash,
// `a\;git` is one word and no git runs), while `echo \";git add -f x; echo
// \"` splits after each escaped quote exactly like bash, which runs the
// middle statement. Inside quotes a backslash is literal text (single-quote
// bash semantics, and `tokenizeShellLike` parity for double quotes).

/**
 * Split a shell command string into statements at UNQUOTED statement
 * separators (#6242; review of PR 6344, Majors 1-2): `;`, `&&`, `||`, `|`,
 * `|&`, a single `&`, `\n`, `\r` — and runs of them collapsed to one
 * boundary (`&&&`, `;;`, `\r\n`). Returns the statements (operator text
 * removed) and the exact separator text at each boundary, with the invariant
 * `statements.length === separators.length + 1` and: interleaving the two
 * reproduces the input byte-for-byte (property-tested in
 * tests/token-scanner.test.cjs). Quote/escape/run semantics: the comment
 * runs above. ADR-3212 §6: this export ADDS operator awareness beside
 * `tokenizeShellLike` without changing its documented output.
 */
export function splitShellStatements(cmd: string): { statements: string[]; separators: string[] } {
  const statements: string[] = [];
  const separators: string[] = [];
  let current = '';
  let i = 0;
  const len = cmd.length;

  while (i < len) {
    const ch = cmd[i];
    if (ch === "'" || ch === '"') {
      // Quote span: copied verbatim (quotes included) into the statement; an
      // operator inside it is never a boundary. Mirrors tokenizeShellLike's
      // quote arms exactly — see the parity property in the test suite.
      current += ch;
      i++;
      while (i < len && cmd[i] !== ch) current += cmd[i++];
      if (i < len) current += cmd[i++];
      continue;
    }
    if (ch === '\\') {
      // Escape arm (outside quotes only): the backslash and the next
      // character are literal statement text; the next character cannot
      // open a quote or separate. A trailing backslash (end of input) is
      // kept as-is.
      current += ch;
      i++;
      if (i < len) current += cmd[i++];
      continue;
    }
    if (isStatementOperatorChar(ch)) {
      // A maximal run of separator characters is ONE boundary; its exact
      // text is recorded so interleaving reproduces the input.
      let j = i;
      while (j < len && isStatementOperatorChar(cmd[j])) j++;
      statements.push(current);
      current = '';
      separators.push(cmd.slice(i, j));
      i = j;
      continue;
    }
    current += ch;
    i++;
  }
  statements.push(current);
  return { statements, separators };
}

/**
 * Count a line's leading whitespace width. Tabs count as one column each
 * (not expanded) — matches `src/decisions.cts`'s existing continuation-line
 * check (`/^[ \t]/`), which never expanded tabs either; this function does
 * not introduce a new tab-width policy.
 */
export function indentWidth(line: string): number {
  const match = line.match(/^[ \t]*/);
  return match ? match[0].length : 0;
}

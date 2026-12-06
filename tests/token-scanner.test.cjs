'use strict';

/**
 * Tests for `src/token-scanner.cts` — the tokenizer-first seam (#3212 Phase 3, #3414).
 *
 * Design:       .gsd/phase/chore-3414-tokenizer-first-seam/40-design.md
 * Test matrix:  .gsd/phase/chore-3414-tokenizer-first-seam/50-test-matrix.md
 * ADR:          docs/adr/3212-lexical-seam-consolidation.md §4, §6, §7
 *
 * TDD RED: `src/token-scanner.cts` does not exist yet — this file's
 * `require('../gsd-core/bin/lib/token-scanner.cjs')` throws MODULE_NOT_FOUND until
 * the implementing phase adds it (mirrors tests/pattern.test.cjs / tests/text-lines.test.cjs's
 * RED convention from Phases 1-2).
 *
 * Covers test-matrix rows 1-10: tokenizeShellLike (1-5), indentWidth (6-10).
 * extractBranchArgument (rows 11-17) lives in git-cmd.js, tested in
 * tests/worktree-safety.test.cjs's folded bug-3129 block, not here.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
// Seeded fast-check convention: require the shared setup helper (NOT
// 'fast-check' directly) so numRuns/seed are configured globally before any
// fc.assert() call — mirrors tests/pattern.test.cjs / tests/text-lines.test.cjs.
// seed: 42, overridable via GSD_FC_SEED. Required by TESTING-STANDARDS.md:169
// ("modules that implement parsing... must include at least one fast-check
// property test asserting a domain invariant") — a review finding this phase
// missed on first pass; both invariants below are added in response to it.
const fc = require('./helpers/fast-check-setup.cjs');

const { tokenizeShellLike, splitShellStatements, indentWidth } = require('../gsd-core/bin/lib/token-scanner.cjs');
const { tokenize: gitCmdTokenize } = require(path.join(__dirname, '..', 'hooks', 'lib', 'git-cmd.js'));

// ─── tokenizeShellLike — rows 1-5 ──────────────────────────────────────────

describe('tokenizeShellLike', () => {
  test('row 1: bare git commit, double-quoted message', () => {
    assert.deepStrictEqual(
      tokenizeShellLike('git commit -m "msg"'),
      ['git', 'commit', '-m', 'msg'],
    );
  });

  test('row 2: single-quoted message', () => {
    assert.deepStrictEqual(
      tokenizeShellLike("git commit -m 'my message'"),
      ['git', 'commit', '-m', 'my message'],
    );
  });

  test('row 3: env-prefix assignment token preserved', () => {
    assert.deepStrictEqual(
      tokenizeShellLike('GIT_AUTHOR_NAME=x git commit'),
      ['GIT_AUTHOR_NAME=x', 'git', 'commit'],
    );
  });

  test('row 4: empty string yields no tokens', () => {
    assert.deepStrictEqual(tokenizeShellLike(''), []);
  });

  test('row 5: parity with git-cmd.js\'s current tokenize() on every existing #3129 fixture', () => {
    const fixtures = [
      'git commit -m "feat: add thing"',
      "git commit -m 'fix: typo'",
      'git commit --no-verify -m "wip"',
      'git -C /some/path commit -m "fix: x"',
      'GIT_AUTHOR_NAME=Alice git commit -m "fix"',
      '/usr/bin/git commit -m "feat: y"',
      'GIT_AUTHOR_NAME=A GIT_AUTHOR_EMAIL=b@c git commit -m "x"',
      'git --git-dir=.git commit -m "x"',
      'git --git-dir .git commit -m "x"',
      'git --no-pager commit -m "x"',
      '/usr/bin/git -C /proj commit -m "x"',
      'git -p commit -m "x"',
      'git push origin main',
      'git status',
      'git add .',
      'git log --oneline',
      'npm install',
      '',
      'git checkout main',
      'git -C /path push',
    ];
    for (const cmd of fixtures) {
      assert.deepStrictEqual(
        tokenizeShellLike(cmd),
        gitCmdTokenize(cmd),
        `tokenizeShellLike must match git-cmd.js's tokenize() for: ${JSON.stringify(cmd)}`,
      );
    }
  });
});

// ─── splitShellStatements — #6242 (review of PR 6344, Majors 1-2, Minor 3) ──

describe('splitShellStatements', () => {
  // Exact-statement + exact-separator assertions: the separators array records
  // the precise operator text consumed at each boundary (runs like `&&&` and
  // `\r\n` verbatim, one boundary each), which is what the round-trip
  // property below reproduces the input from.
  for (const [label, cmd, statements, separators] of [
    ['empty string is one empty statement', '', [''], []],
    ['single statement, no operators', 'git status', ['git status'], []],
    ['spaced ;', 'echo hi ; git status', ['echo hi ', ' git status'], [';']],
    ['glued ; (the #6242 report)', 'echo hi; git add -f x', ['echo hi', ' git add -f x'], [';']],
    ['glued &&', 'true&&git add -f x', ['true', 'git add -f x'], ['&&']],
    ['glued ||', 'false||git add -f x', ['false', 'git add -f x'], ['||']],
    ['glued |', 'a|git add -f x', ['a', 'git add -f x'], ['|']],
    ['|& (bash stderr pipe)', 'echo hi|&git add -f x', ['echo hi', 'git add -f x'], ['|&']],
    ['single & (background terminator, spaced)', 'echo hi & git add -f x', ['echo hi ', ' git add -f x'], ['&']],
    ['single & glued to the next statement', 'echo hi &git add -f x', ['echo hi ', 'git add -f x'], ['&']],
    ['LF newline separator', 'echo hi\ngit add -f x', ['echo hi', 'git add -f x'], ['\n']],
    ['CRLF is ONE separator (run collapse)', 'echo hi\r\ngit add -f x', ['echo hi', 'git add -f x'], ['\r\n']],
    ['bare CR separator', 'echo hi\rgit add -f x', ['echo hi', 'git add -f x'], ['\r']],
    ['operator run &&& collapses to one boundary', 'echo hi&&&git add -f x', ['echo hi', 'git add -f x'], ['&&&']],
    ['operator run ;; collapses to one boundary', 'echo hi;; git status', ['echo hi', ' git status'], [';;']],
    ['leading separator (empty first statement)', '; git add -f x', ['', ' git add -f x'], [';']],
    ['trailing separator (empty last statement)', 'echo hi;', ['echo hi', ''], [';']],
    ['operators-only input is one empty-statement pair', ';;;', ['', ''], [';;;']],
    ['double-quoted operator stays inside its statement', 'echo "a;b"; git status', ['echo "a;b"', ' git status'], [';']],
    ['single-quoted operator stays inside its statement', "echo 'a;b' hi", ["echo 'a;b' hi"], []],
    ['quote opened and closed inside a word', 'ec"h"o hi;git add -f x', ['ec"h"o hi', 'git add -f x'], [';']],
    ['unterminated quote swallows the rest (Postel)', 'echo "a; git add -f x', ['echo "a; git add -f x'], []],
    ['escaped ; outside quotes is literal (one statement)', 'echo a\\;git add -f x', ['echo a\\;git add -f x'], []],
    ['escaped | outside quotes is literal (one statement)', 'echo a\\|git add -f x', ['echo a\\|git add -f x'], []],
    [
      'escaped quote does NOT open a phantom quote — the following ; splits like bash',
      'echo \\";git add -f x; echo \\"',
      ['echo \\"', 'git add -f x', ' echo \\"'],
      [';', ';'],
    ],
    ['escaped separator then a real one', 'echo a\\\\; git add -f x', ['echo a\\\\', ' git add -f x'], [';']],
    ['trailing backslash is kept, never crashes', 'echo a\\', ['echo a\\'], []],
    [
      'backslash inside double quotes is literal (tokenizeShellLike parity, recorded bash divergence)',
      'echo "a\\"b"; git status',
      ['echo "a\\"b"; git status'],
      [],
    ],
  ]) {
    test(`splits at unquoted separators: ${label}`, () => {
      assert.deepStrictEqual(splitShellStatements(cmd), { statements, separators });
    });
  }
});

// ─── indentWidth — rows 6-10 ────────────────────────────────────────────────

describe('indentWidth', () => {
  test('row 6: no leading whitespace', () => {
    assert.strictEqual(indentWidth('- **D-01:** text'), 0);
  });

  test('row 7: counts leading spaces', () => {
    assert.strictEqual(indentWidth("  - **D-06's fix does not close this.** text"), 2);
  });

  test('row 8: a tab counts as one column, not expanded', () => {
    assert.strictEqual(indentWidth('\t- text'), 1);
  });

  test('row 9: empty string and no-leading-whitespace both return 0', () => {
    assert.strictEqual(indentWidth(''), 0);
    assert.strictEqual(indentWidth('no leading space'), 0);
  });

  test('row 10: all-whitespace line returns its full length', () => {
    assert.strictEqual(indentWidth('   '), 3);
  });
});

// ─── Property tests (TESTING-STANDARDS.md:169) ─────────────────────────────

describe('property: indentWidth counts exactly the generated leading-space run', () => {
  test('indentWidth(spaces + non-space content) === spaces.length', () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 30 }),
        fc.string({ minLength: 1, maxLength: 20 }).filter((s) => !/^[ \t]/.test(s)),
        (n, content) => {
          const line = ' '.repeat(n) + content;
          assert.strictEqual(indentWidth(line), n);
        },
      ),
    );
  });
});

describe('property: tokenizeShellLike is the inverse of joining whitespace-free words with single spaces', () => {
  test('tokenizeShellLike(words.join(" ")) deepStrictEqual words', () => {
    // A "word" here is any non-empty run with no whitespace and no quote
    // characters — the shape that round-trips through the tokenizer without
    // needing quoting to survive the join (quoting is exercised separately
    // by rows 1-2/5; this property covers the bijective unquoted case
    // TESTING-STANDARDS.md:169 asks for).
    const wordArb = fc
      .string({ minLength: 1, maxLength: 12 })
      .filter((s) => s.length > 0 && !/[\s'"]/.test(s));
    fc.assert(
      fc.property(fc.array(wordArb, { minLength: 0, maxLength: 10 }), (words) => {
        assert.deepStrictEqual(tokenizeShellLike(words.join(' ')), words);
      }),
    );
  });
});

// ─── splitShellStatements properties (review of PR 6344, Minor 5) ───────────
// Shared generators: benign words carry none of the separator/quote/escape
// alphabet; quoted words carry separators ONLY inside a closed quote span —
// so any phantom split or swallowed operator breaks deep-equality below.
// A statement is carried as { text, words } so the parity test can compare
// tokens against the WORD list (splitting `text` on spaces would cut quoted
// words that contain spaces — exactly the span parity is about).

const SPLIT_SAFE_CHARS = 'abcXYZ019._/-='.split('');
const SPLIT_OP_CHARS = [';', '&', '|', '\n', '\r'];

const benignWordArb = fc
  .array(fc.constantFrom(...SPLIT_SAFE_CHARS), { minLength: 1, maxLength: 10 })
  .map((cs) => cs.join(''));

const quotedWordArb = fc
  .tuple(
    fc.constantFrom("'", '"'),
    fc.array(fc.constantFrom(...SPLIT_SAFE_CHARS, ...SPLIT_OP_CHARS, ' '), { minLength: 0, maxLength: 8 }),
  )
  .map(([q, cs]) => q + cs.join('') + q);

// At least one word per statement, so a statement's text is never empty: an
// empty statement between two operators would let them merge into ONE run
// (`&&\n` between empty statements is a single boundary — pinned by the
// fixed `;;;` unit row instead, where the merge is the behavior under test).
const statementArb = fc
  .array(fc.oneof(benignWordArb, quotedWordArb), { minLength: 1, maxLength: 6 })
  .map((words) => ({ text: words.join(' '), words }));

const operatorArb = fc.constantFrom(';', '&&', '||', '|', '|&', '&', '\n', '\r\n', '\r', '&&&', ';;', '&|');

// ops.length === statements.length - 1, interleaved to build the command.
const compoundArb = fc.array(operatorArb, { minLength: 0, maxLength: 4 }).chain((ops) =>
  fc.array(statementArb, { minLength: ops.length + 1, maxLength: ops.length + 1 })
    .map((statements) => ({ ops, statements })));

describe('property: joining the statements with their separators reproduces the input', () => {
  test('interleave(statements, separators) === input for ARBITRARY strings', () => {
    // Strongest form: byte-for-byte reconstruction holds for any input —
    // unterminated quotes, escapes, lone operators, unicode — because every
    // character is either copied into a statement or recorded verbatim in a
    // separator run.
    fc.assert(
      fc.property(fc.string(), (cmd) => {
        const { statements, separators } = splitShellStatements(cmd);
        assert.equal(statements.length, separators.length + 1);
        let rejoined = '';
        for (let k = 0; k < statements.length; k++) {
          rejoined += statements[k];
          if (k < separators.length) rejoined += separators[k];
        }
        assert.equal(rejoined, cmd);
      }),
    );
  });

  test('split(join(statements, ops)) deep-equals { statements, ops }', () => {
    fc.assert(
      fc.property(compoundArb, ({ ops, statements }) => {
        const cmd = statements.map((s, i) => s.text + (ops[i] ?? '')).join('');
        assert.deepStrictEqual(
          splitShellStatements(cmd),
          { statements: statements.map((s) => s.text), separators: ops },
        );
      }),
    );
  });
});

describe('property: no unquoted operator survives inside a statement', () => {
  test('every statement of a generated compound is exactly its benign source statement', () => {
    // The generated statements contain operators only inside closed quotes;
    // deep-equality with the source statements therefore proves no unquoted
    // operator survived into any statement (a surviving one would have
    // split, and a swallowed one would have merged statements).
    fc.assert(
      fc.property(compoundArb, ({ ops, statements }) => {
        const cmd = statements.map((s, i) => s.text + (ops[i] ?? '')).join('');
        const split = splitShellStatements(cmd);
        assert.deepStrictEqual(split.statements, statements.map((s) => s.text));
        for (const statement of split.statements) {
          // Direct scan, independent of the deep-equality above: track quote
          // state only; a separator char outside it fails. Valid without an
          // escape arm because the generator's alphabet has no backslashes —
          // escaped separators are pinned by the fixed unit rows instead.
          let inQuote = null;
          for (const ch of statement) {
            if (inQuote) {
              if (ch === inQuote) inQuote = null;
            } else if (ch === "'" || ch === '"') {
              inQuote = ch;
            } else {
              assert.ok(!SPLIT_OP_CHARS.includes(ch), `unquoted operator ${JSON.stringify(ch)} survived inside ${JSON.stringify(statement)}`);
            }
          }
        }
      }),
    );
  });
});

describe('property: an operator inside a closed quote is never a split point', () => {
  test('quoted words carrying separators reappear intact inside their own statement', () => {
    fc.assert(
      fc.property(compoundArb, ({ ops, statements }) => {
        const cmd = statements.map((s, i) => s.text + (ops[i] ?? '')).join('');
        const split = splitShellStatements(cmd);
        assert.deepStrictEqual(split.statements, statements.map((s) => s.text));
        statements.forEach((s, i) => {
          for (const w of s.words) {
            if (!w.startsWith("'") && !w.startsWith('"')) continue;
            // The quoted word (with its quotes) survives verbatim, wholly
            // inside ITS OWN statement — a split at its inner operator would
            // cut it across two statements or drop the fragment entirely.
            assert.ok(
              split.statements[i].includes(w),
              `quoted word ${JSON.stringify(w)} must survive intact inside its statement ${JSON.stringify(split.statements[i])}`,
            );
          }
        });
      }),
    );
  });
});

// ─── Parity: splitShellStatements ↔ tokenizeShellLike (review Minor 6) ──────
// CLAUDE.md: when two surfaces share a parser, a parity test fails if they
// diverge. Both must read the SAME quote grammar — a quote char opens to the
// next same char, no escapes inside — or the guard's split-then-tokenize
// pipeline and the tokenizer would disagree about where words end.

describe('parity: splitShellStatements and tokenizeShellLike agree on quote handling', () => {
  test('tokenize of each split statement yields the generated words (quoted span = one token)', () => {
    fc.assert(
      fc.property(compoundArb, ({ ops, statements }) => {
        const cmd = statements.map((s, i) => s.text + (ops[i] ?? '')).join('');
        const split = splitShellStatements(cmd);
        assert.deepStrictEqual(split.statements, statements.map((s) => s.text));
        statements.forEach((s, idx) => {
          // A quoted word's token is its content (quotes stripped by the
          // tokenizer, whitespace inside the span preserved); a benign word
          // is its own token. An empty quoted word ('' / "") yields NO token
          // — the tokenizer's documented `if (token)` drop, kept here. If
          // EITHER surface's quote rules changed, the two sides diverge.
          const expected = s.words
            .map((w) => (w.startsWith("'") || w.startsWith('"')) && w.endsWith(w[0]) && w.length >= 2
              ? w.slice(1, -1)
              : w)
            .filter((t) => t !== '');
          assert.deepStrictEqual(
            tokenizeShellLike(split.statements[idx]),
            expected,
            `tokenize must see the same quote spans the splitter saw in ${JSON.stringify(s.text)}`,
          );
        });
      }),
    );
  });

  // Fixed corpus of the shapes where a quote-grammar divergence would hide:
  // quotes glued to operators, escaped quotes OUTSIDE quotes (splitter-only
  // arm — the tokenizer must still see the backslash as plain text), the
  // recorded inside-double-quotes divergence from bash shared by BOTH, and
  // unterminated quotes.
  test('fixed corpus: each statement tokenizes exactly as the shared quote grammar dictates', () => {
    for (const [cmd, expectedStatements, expectedTokensPerStatement] of [
      ['ec"h"o hi;git add -f x', ['ec"h"o hi', 'git add -f x'], [['echo', 'hi'], ['git', 'add', '-f', 'x']]],
      ['echo "a;b"; git status', ['echo "a;b"', ' git status'], [['echo', 'a;b'], ['git', 'status']]],
      ["echo 'a;b' hi", ["echo 'a;b' hi"], [['echo', 'a;b', 'hi']]],
      ['echo "a b";git status', ['echo "a b"', 'git status'], [['echo', 'a b'], ['git', 'status']]],
      ['echo \\";git status', ['echo \\"', 'git status'], [['echo', '\\'], ['git', 'status']]],
      ['echo "a\\"b"; git status', ['echo "a\\"b"; git status'], [['echo', 'a\\b; git status']]],
      ['echo "a; git add -f x', ['echo "a; git add -f x'], [['echo', 'a; git add -f x']]],
      ["echo 'a\\;b' hi", ["echo 'a\\;b' hi"], [['echo', 'a\\;b', 'hi']]],
    ]) {
      const split = splitShellStatements(cmd);
      assert.deepStrictEqual(split.statements, expectedStatements, `statements for ${JSON.stringify(cmd)}`);
      assert.equal(split.separators.length, expectedStatements.length - 1);
      split.statements.forEach((s, i) => {
        assert.deepStrictEqual(tokenizeShellLike(s), expectedTokensPerStatement[i], `tokens of statement ${JSON.stringify(s)}`);
      });
    }
  });
});

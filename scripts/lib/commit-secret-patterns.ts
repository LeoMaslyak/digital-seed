/**
 * The ONE source for commit-time secret patterns.
 *
 * Used by the git pre-commit hook that `seed hooks install` and `setup.sh`
 * write (see renderPreCommitHook) and by scripts/pre-commit-check.ts.
 *
 * Every `ere` sticks to the subset that means the same thing in POSIX ERE
 * (GNU and BSD `grep -E`) and in a JavaScript RegExp: literal characters,
 * bracket classes with explicit characters and ranges, `{n,}` / `{n,m}`, `?`,
 * `*`, `+`, alternation in parentheses, `^` and `$`. No `\b`, `\d`, `\s`,
 * `\w`, POSIX `[[:class:]]`, lookaround, backreferences or lazy quantifiers.
 *
 * Deliberately NOT shared: the file-at-rest privacy scan (seed.ts privacyScan),
 * core/src/collaboration.ts PERSONAL_DATA_PATTERNS and scripts/lib/secret-scan.ts
 * scan other things (personal data, outbound content) and keep their own lists.
 */

export const HOOK_MARKER = "Digital Seed pre-commit secret-scan hook";

/** Characters of an assigned key value (no quotes, no `$`, no angle brackets). */
const VALUE_CHARS = "[A-Za-z0-9_./+-]";

/**
 * A value of 16 or more key characters that contains at least one digit,
 * written without lookahead: the digit sits at one of the first 16 positions
 * (with enough characters after it), or somewhere after the first 16.
 */
function valueWithDigit(): string {
  const alts: string[] = [];
  for (let i = 0; i < 16; i++) {
    alts.push(`${VALUE_CHARS}{${i}}[0-9]${VALUE_CHARS}{${15 - i},}`);
  }
  alts.push(`${VALUE_CHARS}{16,}[0-9]`);
  return `(${alts.join("|")})`;
}

const NOT_ALNUM_BEFORE = "(^|[^A-Za-z0-9])";

export const COMMIT_SECRET_PATTERNS: ReadonlyArray<{ label: string; ere: string }> = [
  { label: "Anthropic API key (sk-ant-)", ere: `${NOT_ALNUM_BEFORE}sk-ant-[A-Za-z0-9_-]{20,}` },
  { label: "OpenAI API key (sk-, sk-proj-)", ere: `${NOT_ALNUM_BEFORE}sk-(proj-)?[A-Za-z0-9_-]{20,}` },
  { label: "Google API key (AIza)", ere: "AIza[0-9A-Za-z_-]{30,}" },
  { label: "GitHub token (ghp_, gho_, ghu_, ghs_, ghr_)", ere: "gh[pousr]_[A-Za-z0-9]{30,}" },
  { label: "GitHub fine-grained token (github_pat_)", ere: "github_pat_[A-Za-z0-9_]{20,}" },
  { label: "Stripe key (sk_live_, sk_test_, rk_live_, rk_test_)", ere: "(sk|rk)_(live|test)_[A-Za-z0-9]{16,}" },
  { label: "Slack token (xox)", ere: "xox[baprs]-[A-Za-z0-9-]{10,}" },
  { label: "AWS access key id (AKIA)", ere: "AKIA[0-9A-Z]{16}" },
  { label: "Telegram bot token", ere: "[0-9]{6,}:[A-Za-z0-9_-]{30,}" },
  { label: "URL with embedded credentials", ere: "[A-Za-z][A-Za-z0-9+.-]*://[^ \t:@/]+:[^ \t@/]+@" },
  { label: "OAuth client_secret in JSON", ere: '"client_secret"[ \t]*:[ \t]*"[^"]+"' },
  { label: "PEM private key", ere: "-----BEGIN [A-Z ]*PRIVATE KEY-----" },
  {
    label: "API key assignment (NAME_API_KEY=value)",
    ere: `API_KEY[ \t]*[=:][ \t]*["']?${valueWithDigit()}`,
  },
];

export function commitSecretRegExps(): RegExp[] {
  return COMMIT_SECRET_PATTERNS.map((p) => new RegExp(p.ere));
}

function bashSingleQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The bash pre-commit hook. Fail-closed: any scan error blocks the commit. Bash 3.2 compatible. */
export function renderPreCommitHook(): string {
  const patterns = COMMIT_SECRET_PATTERNS.map((p) => `  ${bashSingleQuote(p.ere)}`).join("\n");
  const labels = COMMIT_SECRET_PATTERNS.map((p) => `  ${bashSingleQuote(p.label)}`).join("\n");
  return `#!/usr/bin/env bash
# ${HOOK_MARKER}.
# Installed by: bun run seed hooks install (also run by ./setup.sh)
# Best-effort scan of staged additions for likely API keys and private keys.
# Fail-closed: if the scan cannot run, the commit is blocked.
# Generated from scripts/lib/commit-secret-patterns.ts; do not edit by hand.

block_error() {
  echo "" >&2
  echo "BLOCKED by Digital Seed pre-commit hook: $1" >&2
  echo "   To commit anyway on purpose: git commit --no-verify" >&2
  echo "" >&2
  exit 1
}

# Only +-added lines are scanned; both greps use -E so '\\+' is a literal plus.
DIFF=$(set -o pipefail; git diff --cached --no-color --no-ext-diff --no-textconv --diff-filter=ACMR | tr -d '\\000') || block_error "secret scan could not run (git diff failed); commit blocked to be safe."

PLUS=$(printf '%s\\n' "$DIFF" | grep -Ea '^\\+')
rc=$?
if [ "$rc" -eq 1 ]; then exit 0; fi
if [ "$rc" -ne 0 ]; then block_error "secret scan could not run (grep exit $rc); commit blocked to be safe."; fi

ADDED=$(printf '%s\\n' "$PLUS" | grep -Eva '^\\+\\+\\+')
rc=$?
if [ "$rc" -eq 1 ]; then exit 0; fi
if [ "$rc" -ne 0 ]; then block_error "secret scan could not run (grep exit $rc); commit blocked to be safe."; fi

# POSIX ERE, one per class; LABELS has the same order.
PATTERNS=(
${patterns}
)
LABELS=(
${labels}
)

i=0
while [ "$i" -lt "\${#PATTERNS[@]}" ]; do
  printf '%s\\n' "$ADDED" | grep -Eqa -e "\${PATTERNS[$i]}"
  rc=$?
  if [ "$rc" -eq 0 ]; then
    block_error "a staged addition looks like a secret: \${LABELS[$i]}. Move it to .env (git-ignored) and commit again."
  elif [ "$rc" -ne 1 ]; then
    block_error "secret scan could not run (grep exit $rc); commit blocked to be safe."
  fi
  i=$((i + 1))
done

exit 0
`;
}

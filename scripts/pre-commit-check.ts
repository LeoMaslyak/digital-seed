#!/usr/bin/env bun
/**
 * Digital Seed Pre-Commit Boundary Check
 *
 * Called automatically by .git/hooks/pre-commit.
 * Validates that staged files don't contain personal data or violate the
 * collab/personal separation boundary.
 *
 * Install: bun run collab hook install
 * Manual:  bun run scripts/pre-commit-check.ts
 */

import { execSync } from "child_process";
import { join } from "path";
import { validateShareBoundary } from "../core/src/collaboration.ts";
import { COMMIT_SECRET_PATTERNS } from "./lib/commit-secret-patterns.ts";

const root = process.cwd();

// Get staged file list from git
function getStagedFiles(): string[] {
  try {
    const output = execSync("git diff --cached --name-only --diff-filter=ACM", {
      encoding: "utf-8",
      cwd: root,
    }).trim();
    return output ? output.split("\n").filter(Boolean) : [];
  } catch {
    // Not in a git repo or no staged files — allow commit
    return [];
  }
}

const staged = getStagedFiles();

if (staged.length === 0) {
  // Nothing staged — nothing to check
  process.exit(0);
}

// Secret checks come from the shared list in scripts/lib/commit-secret-patterns.ts,
// the same list the bash pre-commit hook is generated from.
const SECRET_PATTERNS: Array<[string, RegExp]> = COMMIT_SECRET_PATTERNS.map(
  (p): [string, RegExp] => [p.label, new RegExp(p.ere)],
);

// Read only +-added lines from the staged diff so that deletions or
// documentation that merely mentions a prefix do not trigger a block.
function getStagedAdditions(): string {
  try {
    const diff = execSync("git diff --cached --diff-filter=ACM", {
      encoding: "utf-8",
      cwd: root,
      maxBuffer: 64 * 1024 * 1024,
    });
    return diff
      .split("\n")
      .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
      .join("\n");
  } catch {
    return "";
  }
}

const additions = getStagedAdditions();
const secretHits: string[] = [];
for (const [label, rx] of SECRET_PATTERNS) {
  if (rx.test(additions)) secretHits.push(label);
}

const result = validateShareBoundary(staged, root);
console.log(result.summary);

if (secretHits.length > 0) {
  console.error("");
  console.error("❌ BLOCKED: staged changes contain likely secret(s):");
  for (const label of secretHits) console.error(`   - ${label}`);
  console.error("   Move the secret to .env (git-ignored) and commit again.");
  console.error("   To override (not recommended): git commit --no-verify ...");
}

process.exit(result.safe && secretHits.length === 0 ? 0 : 1);

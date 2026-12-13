#!/usr/bin/env bun
/**
 * Digital Seed — Unified CLI entry point.
 *
 * One command to rule them all. Delegates to the appropriate sub-CLI.
 *
 * Usage:
 *   bun run seed <command> [args...]
 *
 * Commands:
 *   install  <id>        Install a pattern or pack  (→ marketplace install)
 *   publish  <dir>       Publish a pattern to community (→ marketplace publish)
 *   rate     <id> <n>    Rate a pattern 1–5        (→ marketplace rate)
 *   patterns             List all patterns         (→ marketplace list)
 *   packs                List all skill packs     (→ marketplace list --tag professional)
 *
 *   collab   [...]       All collaboration commands (→ collab)
 *   digest   [flags]     Daily digest              (→ digest)
 *   status               Activity state + offline mode
 *
 *   learn    <owner/repo> Index a GitHub repo       (→ repo-bot learn)
 *   search   <query>     Search your local indexed notes/docs (→ localSearch)
 *
 *   task     <name>      Run an autonomous task    (→ run-task)
 *   tokens               Token usage report        (→ token-report)
 *   health               System health check       (→ health-check)
 */

import { fileURLToPath } from "url";
import { spawnSync } from "child_process";
import { join, dirname } from "path";
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdirSync, copyFileSync, constants as fsConstants } from "fs";
import { detectActivityState, describeState } from "../core/src/activity-state.ts";
import { describeOfflineMode } from "../core/src/offline-mode.ts";
import { loadJourney, loadGuidanceMap, nextStep, PHASES, syncMyPlanText, park, completeStep, refreshJourney, phaseProgress, whyForPhase, unblockPrompt } from "./lib/journey.ts";
import { welcomeBackForGuide, journeyDigestSection, saveWelcomeDigest } from "./lib/welcome-back.ts";
import { installSchedule, uninstallSchedule, planText, sendNotification } from "./lib/digest-schedule.ts";
import { loadExamples, filterByCategory, formatExample, CATEGORIES } from "./lib/examples.ts";
import { buildTrustReport, renderTrustReport } from "./lib/trust-surface.ts";
import { loadGlossary, lookup, suggest, formatTerm } from "./lib/glossary.ts";
import { routeSpecialist, buildAskPrompt, normalizeQuestion } from "./lib/ask.ts";
import { safeExec, commandExists } from "./lib/safe-exec.ts";
import { HOOK_MARKER, renderPreCommitHook } from "./lib/commit-secret-patterns.ts";
import { loadCatalog, matchNeed, formatEntry, tierBadge } from "./lib/catalog.ts";

const ROOT   = join(dirname(fileURLToPath(import.meta.url)), "..");
const args   = process.argv.slice(2);
const cmd    = args[0];
const rest   = args.slice(1);

function run(script: string, scriptArgs: string[]): void {
  const result = spawnSync("bun", ["run", script, ...scriptArgs], {
    stdio: "inherit",
    cwd: ROOT,
  });
  process.exit(result.status ?? 0);
}

const USE_ANSI = Boolean(process.stdout.isTTY || process.env.FORCE_COLOR);

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  clear: "\x1b[2J\x1b[H",
  hide: "\x1b[?25l",
  show: "\x1b[?25h",
  mint: "\x1b[38;5;121m",
  aqua: "\x1b[38;5;81m",
  gold: "\x1b[38;5;222m",
  violet: "\x1b[38;5;141m",
  muted: "\x1b[38;5;240m",
  text: "\x1b[38;5;250m",
};

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
}

function terminalSeedFrame(frame: number, total: number): string {
  const width = 54;
  const height = 14;
  const phase = (frame % total) / total;
  const grid = Array.from({ length: height }, () => Array.from({ length: width }, () => " "));
  const color = Array.from({ length: height }, () => Array.from({ length: width }, () => ANSI.muted));
  const cx = Math.floor(width / 2);
  const cy = 8;
  const reset = Math.max(0, Math.min(1, (phase - 0.78) / 0.22));
  const grow = Math.sin(Math.PI * Math.min(1, phase / 0.78));

  function put(x: number, y: number, ch: string, c = ANSI.mint) {
    if (x >= 0 && x < width && y >= 0 && y < height) { grid[y][x] = ch; color[y][x] = c; }
  }

  // GitHub-dark friendly terminal artifact: subtle orbit, seed, then data-tree.
  for (let i = 0; i < 44; i++) {
    const a = i / 44 * Math.PI * 2 + phase * Math.PI * 2;
    const rx = 18 + 2 * Math.sin(phase * Math.PI * 2);
    const ry = 4;
    const x = Math.round(cx + Math.cos(a) * rx);
    const y = Math.round(cy - 1 + Math.sin(a) * ry);
    if (i % 3 === 0) put(x, y, i % 2 ? "·" : "•", i % 4 ? ANSI.aqua : ANSI.gold);
  }

  const trunk = Math.max(0, Math.min(1, (phase - 0.22) / 0.34)) * (1 - reset);
  const canopy = Math.max(0, Math.min(1, (phase - 0.42) / 0.28)) * (1 - reset);
  const roots = Math.max(0, Math.min(1, (phase - 0.12) / 0.24)) * (1 - reset);

  for (let y = 0; y < Math.round(5 * trunk); y++) {
    const sway = y > 2 ? Math.round(Math.sin(phase * Math.PI * 2 + y * 0.7)) : 0;
    put(cx + sway, cy - y, y % 2 ? "╽" : "│", ANSI.mint);
  }

  // Curved leaves/branches, so the terminal form reads as a plant rather than
  // a vertical stick. The tree still remains simple enough for plain terminals.
  const leafPairs = [
    { t: 0.18, y: -2, left: "╰─✦", right: "✦─╮", c: ANSI.gold },
    { t: 0.36, y: -3, left: "╭──✧", right: "✧──╮", c: ANSI.mint },
    { t: 0.54, y: -4, left: "╰──✦", right: "✦──╯", c: ANSI.aqua },
    { t: 0.72, y: -5, left: "  ✧", right: "✧  ", c: ANSI.gold },
  ];
  for (const leaf of leafPairs) {
    if (canopy < leaf.t) continue;
    const y = cy + leaf.y;
    for (let i = 0; i < leaf.left.length; i++) put(cx - 1 - leaf.left.length + i, y, leaf.left[i], leaf.c);
    for (let i = 0; i < leaf.right.length; i++) put(cx + 2 + i, y, leaf.right[i], leaf.c);
  }
  if (canopy > 0.82) {
    put(cx - 1, cy - 6, "✧", ANSI.mint);
    put(cx, cy - 6, "✦", ANSI.gold);
    put(cx + 1, cy - 6, "✧", ANSI.mint);
  }

  const rootRows = Math.round(4 * roots);
  for (let r = 1; r <= rootRows; r++) {
    put(cx - r * 2, cy + r, "╲", ANSI.aqua);
    put(cx + r * 2, cy + r, "╱", ANSI.aqua);
    if (r > 1) {
      put(cx - r * 2 - 1, cy + r, "·", ANSI.mint);
      put(cx + r * 2 + 1, cy + r, "·", ANSI.mint);
    }
  }

  const seedPulse = phase < 0.18 || phase > 0.82 ? "◉" : "✺";
  put(cx, cy, seedPulse, ANSI.gold);
  put(cx - 1, cy, "(", ANSI.gold);
  put(cx + 1, cy, ")", ANSI.gold);

  const lines = grid.map((row, y) => row.map((ch, x) => `${color[y][x]}${ch}`).join("") + ANSI.reset);
  return [
    `${ANSI.bold}${ANSI.mint}🌱 Digital Seed${ANSI.reset} ${ANSI.dim}— grow your personal AI context${ANSI.reset}`,
    "",
    ...lines,
    "",
    `${ANSI.text}local-first · agent-neutral · privacy-aware${ANSI.reset}`,
  ].join("\n");
}

function printTerminalSeedIntro(options: { animate?: boolean; frames?: number; delayMs?: number } = {}): void {
  const frames = options.frames ?? 54;
  const delayMs = options.delayMs ?? 55;
  const animate = options.animate ?? (process.stdout.isTTY && !process.env.CI);
  if (!animate) {
    const frame = terminalSeedFrame(Math.floor(frames * 0.55), frames);
    console.log(USE_ANSI ? frame : stripAnsi(frame));
    return;
  }
  process.stdout.write(ANSI.hide);
  try {
    for (let i = 0; i < frames; i++) {
      process.stdout.write(ANSI.clear + terminalSeedFrame(i, frames));
      sleep(delayMs);
    }
    process.stdout.write("\n");
  } finally {
    process.stdout.write(ANSI.show + ANSI.reset);
  }
}


function walkFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if ([".git", "node_modules", "exports", "data", "logs"].includes(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, out);
    else if (st.isFile()) out.push(full);
  }
  return out;
}


function printOnboard(options: { plain?: boolean } = {}): void {
  const plain = options.plain ?? false;
  if (!plain) {
    printTerminalSeedIntro({ animate: process.stdout.isTTY && !process.env.CI, frames: 48, delayMs: 45 });
    console.log("");
  }
  const h = (text: string) => (plain || !USE_ANSI ? text : `${ANSI.bold}${ANSI.mint}${text}${ANSI.reset}`);
  const cmd = (text: string) => (plain || !USE_ANSI ? text : `${ANSI.gold}${text}${ANSI.reset}`);
  const dim = (text: string) => (plain || !USE_ANSI ? text : `${ANSI.dim}${text}${ANSI.reset}`);
  const lines = [
    h("Digital Seed — first 15 minutes"),
    dim("The five-step canonical path. Stop after step 5 until something is actually useful."),
    "",
    h("1. Check setup"),
    `   ${cmd("bun run seed doctor")}`,
    "",
    h("2. Open the three core context files"),
    "   user/USER.md      who you are",
    "   user/COMPASS.md   direction, values, priorities",
    "   user/GOALS.md     what you are trying to accomplish",
    "",
    dim("   How to open these:"),
    dim("   - In your editor (recommended): open the digital-seed folder in VS Code,"),
    dim("     Cursor, Windsurf, or any editor, then click each file under user/."),
    dim("   - From the terminal: `open user/USER.md` (macOS) or"),
    dim("     `xdg-open user/USER.md` (Linux). On any system, `code user/USER.md`"),
    dim("     works if VS Code or Cursor is on PATH."),
    dim("   Rough notes are fine. You can come back and edit any time."),
    "",
    h("3. Open your agent in this folder and paste the first prompt"),
    dim("   Need to install an agent first?"),
    dim("   • Claude Code (easiest): docs/install-claude-code.md   claude.ai account required"),
    dim("   • Codex CLI (OpenAI):   npm install -g @openai/codex   OpenAI account required"),
    dim("   • Gemini CLI (Google):  npm install -g @google/gemini-cli, then run gemini   Google account required"),
    dim("   • Ollama (local/free):  https://ollama.ai   no account, no cloud"),
    dim("   Full comparison: docs/agent-chooser.md"),
    `   ${cmd("claude")}  ${dim("# or: cursor .  · windsurf .  · another terminal-capable agent")}`,
    `   ${cmd("bun run seed first-prompt")}`,
    "",
    dim("   Two-pane / copy-paste flow:"),
    dim("   - Pane A (this shell): run `bun run seed first-prompt`. The full prompt prints."),
    dim("   - Pane B (your agent): in a second terminal tab (or split pane), run"),
    dim("     `claude` (or `cursor .` / `windsurf .`) from inside this folder."),
    dim("   - Copy the printed prompt from Pane A, paste it into the agent in Pane B,"),
    dim("     and let it interview you. No keyboard tricks required — just select the"),
    dim("     text in your terminal and copy/paste."),
    "",
    h("4. Optional — index one notes folder for local search"),
    `   ${cmd("bun run seed index ~/Documents/Notes")}`,
    `   ${cmd('bun run seed search "what do my notes say about my goals?"')}`,
    "",
    h("5. Pick one recipe and stop"),
    `   ${cmd("bun run seed recipe list")}`,
    "",
    h("Optional — write a first-win prompt"),
    `   ${cmd("bun run seed onboard --write-first-win")}  ${dim("# creates user/FIRST-WIN.md if missing")}`,
    "",
    dim("Rule: do not connect email, messaging, or cloud automation until the local workflow is useful."),
    dim("Stuck? Run: bun run seed feedback"),
    dim("Done with Phase 1? Run: bun run seed what-next"),
    dim("Full guide: docs/first-15-minutes.md · Examples: docs/examples/README.md"),
  ];
  const text = lines.join("\n");
  console.log(plain || !USE_ANSI ? stripAnsi(text) : text);
}

function firstWinTemplate(): string {
  return `# First Win

> Goal: one boring, real first win this week. Edit this file freely — your assistant will read it.

Pick **one** outcome you can finish in under an hour. Resist scope creep.

## The win

_What is the smallest useful thing your assistant can help with this week?_

Examples (delete the ones that do not apply, replace the rest):

- Draft a one-page weekly plan for myself.
- Summarize three documents I have not had time to read.
- Turn rough meeting notes into a clean recap.
- Outline a draft of <thing I keep putting off>.

## Why this one

_One or two sentences. The "why" is what stops the assistant from over-engineering._

## What "done" looks like

_A specific, recognizable end state. If you cannot describe "done", the win is still too vague._

## Constraints

- Time budget: under an hour of my time.
- No new tools, no new accounts, no new automations.
- Stay inside this repo and any local folders I already have.

## Notes after attempting it

_Fill this in after. What worked, what did not, what to try next._
`;
}

function writeFirstWin(options: { force?: boolean } = {}): void {
  const target = join(ROOT, "user", "FIRST-WIN.md");
  if (existsSync(target) && !options.force) {
    console.log(`user/FIRST-WIN.md already exists — leaving it alone.`);
    console.log(`Use --force to overwrite (this replaces your edits).`);
    return;
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, firstWinTemplate(), "utf-8");
  console.log(`✅ Wrote user/FIRST-WIN.md`);
  console.log(`   Open it, pick one boring real win, then run: bun run seed first-prompt`);
}

/**
 * Copy text to the OS clipboard using the shell-free safeExec helper, feeding
 * the text on stdin. Returns true if a clipboard tool ran successfully.
 * Tools by platform: darwin=pbcopy, win32=clip, linux=xclip|wl-copy.
 */
function copyToClipboard(text: string): boolean {
  type Tool = { cmd: string; argv: string[] };
  let candidates: Tool[] = [];
  if (process.platform === "darwin") {
    candidates = [{ cmd: "pbcopy", argv: [] }];
  } else if (process.platform === "win32") {
    candidates = [{ cmd: "clip", argv: [] }];
  } else {
    // Linux / other: prefer xclip (X11), fall back to wl-copy (Wayland).
    candidates = [
      { cmd: "xclip", argv: ["-selection", "clipboard"] },
      { cmd: "wl-copy", argv: [] },
    ];
  }
  for (const tool of candidates) {
    if (!commandExists(tool.cmd)) continue;
    try {
      const res = safeExec(tool.cmd, tool.argv, { input: text });
      if (res.exitCode === 0) return true;
    } catch { /* try the next tool */ }
  }
  return false;
}

/**
 * Detect which terminal AI agents are installed and return the EXACT command to
 * launch each in this folder — so a beginner is told "run `claude` here" rather
 * than the vague "open your agent."
 */
function detectAgents(): Array<{ name: string; label: string; launch: string }> {
  const agents = [
    { name: "claude", label: "Claude Code", launch: "claude" },
    { name: "codex", label: "Codex CLI", launch: "codex" },
    { name: "gemini", label: "Gemini CLI", launch: "gemini" },
    { name: "cursor", label: "Cursor", launch: "cursor ." },
    { name: "windsurf", label: "Windsurf", launch: "windsurf ." },
  ];
  return agents.filter((a) => commandExists(a.name));
}

/**
 * `seed vet` — the teach-them-to-fish safety check for ANY open-source tool a
 * user is considering (catalog or not). Offline by default (npm-existence +
 * static heuristics — the checks that catch the typosquat/non-existent-package
 * class); `--online` adds live repo signals via gh when available.
 */
function vetTarget(target: string, opts: { online?: boolean } = {}): void {
  const bold = (t: string) => (USE_ANSI ? `${ANSI.bold}${ANSI.mint}${t}${ANSI.reset}` : t);
  const dim = (t: string) => (USE_ANSI ? `${ANSI.dim}${t}${ANSI.reset}` : t);
  console.log(bold(`Vetting: ${target}\n`));

  // 1. Is it already in our curated catalog?
  const { entries } = loadCatalog(ROOT);
  const pkgBase = (s: string) => (s.startsWith("@") ? "@" + s.slice(1).split("@")[0] : s.split("@")[0]).toLowerCase();
  const targetPkg = pkgBase(target);
  const known = entries.find((e) => {
    if (e.id.toLowerCase() === target.toLowerCase()) return true;
    if (target.length > 3 && e.repo.toLowerCase().includes(target.toLowerCase())) return true;
    const ep = e.install ? String(e.install.package || "") : "";
    return ep.length > 0 && pkgBase(ep) === targetPkg && targetPkg.length > 0;
  });
  if (known) {
    console.log(`📋 In the Digital Seed catalog: ${known.name}  [${tierBadge(known.trust.tier)}]`);
    if (known.trust.reviewed) console.log(dim(`   ${known.trust.reviewed}`));
    if (known.caution) console.log(`   ⚠ ${known.caution}`);
    console.log("");
  } else {
    console.log(dim("Not in the Digital Seed catalog — so treat it as unreviewed and check it yourself below.\n"));
  }

  const isUrl = /^https?:\/\//i.test(target);
  const isScopedNpm = target.startsWith("@") && target.includes("/");
  const isBareNpm = !isUrl && !target.includes("/");
  const isRepo = !isUrl && !isScopedNpm && /^[^/\s]+\/[^/\s]+$/.test(target);

  // 2. npm existence + vendor-impersonation (the C2 lesson: fictional / look-alike packages).
  if (isScopedNpm || isBareNpm) {
    const pkg = target.split("@").filter(Boolean)[0] ? (target.startsWith("@") ? "@" + target.slice(1).split("@")[0] : target.split("@")[0]) : target;
    let exists = false, err = "";
    try {
      const res = safeExec("npm", ["view", pkg, "version"], { timeout: 20000 });
      exists = res.exitCode === 0 && res.stdout.trim().length > 0;
      if (!exists) err = (res.stderr || "").includes("E404") ? "does NOT exist on npm (E404)" : (res.stderr.trim().split("\n")[0] || "not found");
    } catch { err = "could not run `npm view` (is npm installed?)"; }
    console.log(exists
      ? `  ✅ npm: \`${pkg}\` exists.`
      : `  ⛔ npm: \`${pkg}\` ${err}.  A non-existent name is the #1 supply-chain trap — do NOT \`npx -y\` it.`);

    // Vendor-impersonation scope heuristic.
    const OFFICIAL: Record<string, string> = { anthropic: "@anthropic-ai", openai: "@openai", google: "@google", modelcontextprotocol: "@modelcontextprotocol" };
    if (target.startsWith("@")) {
      const scope = target.slice(1).split("/")[0].toLowerCase();
      for (const [vendor, official] of Object.entries(OFFICIAL)) {
        if (scope.includes(vendor) && "@" + scope !== official) {
          console.log(`  ⚠ scope @${scope} resembles ${vendor} but the official scope is ${official} — possible impersonation. Confirm the publisher.`);
        }
      }
    }
    if (!target.includes("@", 1) && !isScopedNpm) console.log(dim("  ⚠ no version pinned — always install an exact version, never a floating tag."));
  }

  // 3. Live repo signals (opt-in, best-effort via gh).
  if ((isRepo || isUrl) && opts.online) {
    const slug = isUrl ? target.replace(/^https?:\/\/[^/]+\//, "").replace(/\.git$/, "").split("/").slice(0, 2).join("/") : target;
    if (commandExists("gh")) {
      try {
        const res = safeExec("gh", ["api", `repos/${slug}`, "--jq", '{stars: .stargazers_count, pushed: .pushed_at, archived: .archived, license: .license.spdx_id}'], { timeout: 20000 });
        if (res.exitCode === 0) console.log(`  🔎 repo ${slug}: ${res.stdout.trim()}`);
        else console.log(dim(`  (could not fetch repo signals for ${slug})`));
      } catch { console.log(dim("  (gh lookup failed)")); }
    } else {
      console.log(dim("  (install `gh` for live repo signals, or check the repo page manually)"));
    }
  } else if (isRepo || isUrl) {
    console.log(dim("  (run with --online to fetch live repo signals via gh)"));
  }

  // 4. The universal checklist — the durable skill.
  console.log("\n" + bold("Before you install or connect it, check:"));
  for (const line of [
    "Is the repo real, recently updated, and reasonably popular (not abandoned)?",
    "Is the publisher who you think it is? (official scope vs a look-alike)",
    "What can it ACCESS — your files, email, shell, network, credentials? Least privilege only.",
    "Does it run install/postinstall scripts? Prefer `--ignore-scripts` where possible.",
    "Pin an exact version. Read the code (or a release) before trusting it.",
    "Connect it with a scoped/read-only token first — never your full credentials.",
  ]) console.log("  • " + line);
  console.log(dim("\nDigital Seed never auto-installs. You decide — this just helps you decide safely."));
}

function printFirstPrompt(opts: { copy?: boolean } = {}): void {
  const firstWinPath = join(ROOT, "user", "FIRST-WIN.md");
  const hasFirstWin = existsSync(firstWinPath);
  const base = [
    "Read my Digital Seed context files.",
    "Interview me for missing context, explain anything I do not understand, and help me produce one concrete useful artifact before this session ends.",
    "Default artifact if I have not chosen one: a one-page weekly plan or next-action list based on user/USER.md, user/COMPASS.md, and user/GOALS.md.",
    "Do not suggest new tools, accounts, automations, or integrations until that artifact exists."
  ].join(" ");
  const prompt = hasFirstWin
    ? `${base} Start from user/FIRST-WIN.md — help me finish that specific win before suggesting anything else.`
    : base;

  const header = USE_ANSI ? `${ANSI.bold}${ANSI.mint}# Copy the prompt below and paste it into your AI agent${ANSI.reset}` : "# Copy the prompt below and paste it into your AI agent";
  const subHeader = USE_ANSI ? `${ANSI.dim}# (open a terminal in this folder and run \`claude\`, or \`cursor .\`, or \`windsurf .\` — then paste.)${ANSI.reset}` : "# (open a terminal in this folder and run `claude`, or `cursor .`, or `windsurf .` — then paste.)";
  const ruler = USE_ANSI ? `${ANSI.dim}----- copy from below this line -----${ANSI.reset}` : "----- copy from below this line -----";
  const endRuler = USE_ANSI ? `${ANSI.dim}----- copy from above this line -----${ANSI.reset}` : "----- copy from above this line -----";
  const footer = USE_ANSI ? `${ANSI.dim}After your first useful output, run: bun run seed feedback${ANSI.reset}` : "After your first useful output, run: bun run seed feedback";

  console.log(header);
  console.log(subHeader);
  console.log(ruler);
  console.log(prompt);
  console.log(endRuler);
  console.log(footer);

  if (opts.copy) {
    if (copyToClipboard(prompt)) {
      console.log(USE_ANSI ? `${ANSI.mint}✅ Copied to clipboard — just paste it into your agent.${ANSI.reset}` : "✅ Copied to clipboard — just paste it into your agent.");
    } else {
      console.log(USE_ANSI ? `${ANSI.dim}(No clipboard tool found — copy the prompt above manually. On Linux, install xclip or wl-copy to enable --copy.)${ANSI.reset}` : "(No clipboard tool found — copy the prompt above manually. On Linux, install xclip or wl-copy to enable --copy.)");
    }
  }
}

const USER_CONTEXT_FILES = [
  "USER", "GOALS", "MEMORY", "PREFERENCES", "COMPASS", "DOMAINS", "ANTI-GOALS",
];

/**
 * Materialize the personal context files a fresh clone needs. The whole user/
 * tree is git-ignored, so on a new checkout user/*.md do not exist; copy each
 * from its pristine template in docs/data-room/templates/ when missing. Never
 * overwrites an existing (possibly edited) file.
 */
function materializeUserContext(): {
  created: string[];
  existing: string[];
  problems: { file: string; reason: string }[];
} {
  const created: string[] = [];
  const existing: string[] = [];
  const problems: { file: string; reason: string }[] = [];
  for (const name of USER_CONTEXT_FILES) {
    const file = `user/${name}.md`;
    const dest = join(ROOT, "user", `${name}.md`);
    if (existsSync(dest)) { existing.push(file); continue; }
    const tplRel = `docs/data-room/templates/${name}.template.md`;
    const tpl = join(ROOT, "docs", "data-room", "templates", `${name}.template.md`);
    if (!existsSync(tpl)) { problems.push({ file, reason: `template not found: ${tplRel}` }); continue; }
    try {
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, readFileSync(tpl, "utf-8"), "utf-8");
      created.push(file);
    } catch (e) {
      problems.push({ file, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return { created, existing, problems };
}

/** Print which context files could not be created and exit 1. */
function failContextSetup(problems: { file: string; reason: string }[]): never {
  console.error("Could not create your personal context files:");
  for (const p of problems) console.error(`  - ${p.file}: ${p.reason}`);
  console.error(`Folder used: ${ROOT}`);
  console.error("Check that this is a complete checkout and that the folder is writable.");
  process.exit(1);
}

/**
 * Reduce a matched secret to a safe, recognizable snippet: keep the first 6
 * characters (enough to identify which kind of secret it is — `sk-ant`, `ghp_`,
 * `postgr`…) then "…". Collapse internal whitespace so multi-line PEM matches
 * print on one line. Never prints the full secret to the terminal/logs.
 */
function redactSecret(match: string): string {
  const flat = match.replace(/\s+/g, " ").trim();
  const head = flat.slice(0, 6);
  return flat.length > 6 ? `${head}…` : `${head}`;
}

function privacyScan(): void {
  // File-at-rest secret-shape set (its own list; the commit hook's list lives in
  // scripts/lib/commit-secret-patterns.ts). These match secret SHAPES, not the repo author's
  // personal identity — a user's name/employer/school can never be hardcoded
  // here, so the previous author deny-list was removed entirely.
  const risky = [
    /passport\s*[:=]/i,
    /(?:email|mail)\s*[:=]\s*[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
    /(?:phone|mobile|tel)\s*[:=]\s*\+?\d[\d\s().-]{8,}\d/i,
    // provider keys
    /sk-ant-[A-Za-z0-9-]{20,}/,
    /sk-[A-Za-z0-9_-]{20,}/,
    /AIza[0-9A-Za-z_-]{30,}/,
    /ghp_[A-Za-z0-9_]+/,
    /gho_[A-Za-z0-9_]+/,
    /github_pat_[A-Za-z0-9_]{20,}/,
    /sk_(?:live|test)_[A-Za-z0-9]{16,}/,
    // DB / connection strings with inline credentials
    /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s:@/]+:[^\s@/]+@/i,
    // OAuth client secret JSON
    /"client_secret"\s*:\s*"[^"]+"/,
    // Slack tokens
    /xox[baprs]-[A-Za-z0-9-]{10,}/,
    // AWS access key id
    /AKIA[0-9A-Z]{16}/,
    // Telegram bot token
    /[0-9]{6,}:[A-Za-z0-9_-]{30,}/,
    // PEM private keys
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /(api[_-]?key|secret|token)\s*[:=]\s*[\'"][^\'"]{8,}/i,
  ];
  // Skip a match when the captured value is an obvious example/placeholder — the
  // kit's own docs and *.example files legitimately show forms like
  // `postgresql://user:pass@host` or `<password>`; those are not leaks. We only
  // flag a file when a pattern has at least one NON-placeholder match.
  const PLACEHOLDER =
    /<[^>]*>|\{\{|\byour[-_ ]?(?:user|name|pass|password|secret|token|key|api)\b|user:pass|username:password|\bUSERNAME\b|\bPASSWORD\b|change[-_ ]?me|replace[-_ ]?me|example\.com|\bxxx+\b|\.\.\./i;
  const allow = ["docs/hostile-audit-2026-05-10.md"];
  const hits: string[] = [];
  for (const file of walkFiles(ROOT)) {
    const rel = file.slice(ROOT.length + 1);
    if (allow.includes(rel) || /\.(png|jpg|jpeg|gif|webp|pdf|lock)$/i.test(rel)) continue;
    let text = "";
    try { text = readFileSync(file, "utf-8"); } catch { continue; }
    // Precompute line-start offsets so a match index maps to a line number.
    const lineStarts: number[] = [0];
    for (let i = 0; i < text.length; i++) if (text[i] === "\n") lineStarts.push(i + 1);
    const lineAt = (idx: number): number => {
      // Binary search: last lineStart <= idx.
      let lo = 0, hi = lineStarts.length - 1, ans = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (lineStarts[mid] <= idx) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
      }
      return ans + 1;
    };
    // Collect EVERY non-placeholder match from EVERY pattern (no early break)
    // so a user fixing one secret sees all the rest in one pass. De-dupe on
    // line+redacted-snippet so the same leak under multiple patterns is one hit.
    const seen = new Set<string>();
    for (const rx of risky) {
      const g = new RegExp(rx.source, rx.flags.includes("g") ? rx.flags : rx.flags + "g");
      for (const m of text.matchAll(g)) {
        if (PLACEHOLDER.test(m[0])) continue;
        const line = lineAt(m.index ?? 0);
        const redacted = redactSecret(m[0]);
        const key = `${line} ${redacted}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push(`${rel}:${line}: ${redacted}`);
      }
    }
  }

  // Personal context files (USER/GOALS/MEMORY/PREFERENCES/COMPASS/DOMAINS/
  // ANTI-GOALS) are git-ignored and must NEVER be committed — they are
  // materialized from templates into the ignored user/ tree. If one was
  // force-added to the index (`git add -f`), .gitignore no longer protects it
  // and it would be published on push. Detect that directly instead of trusting
  // .gitignore alone. (This replaces the old shape-based heuristic that only
  // matched "Name:/Email:/Phone:" lines and so missed strategy/goals/project
  // content entirely.)
  const personalFiles = USER_CONTEXT_FILES.map((n) => `user/${n}.md`);
  const templateChanges: string[] = [];
  const ls = spawnSync("git", ["ls-files", "--", "user/"], { cwd: ROOT, encoding: "utf-8" });
  if (ls.status === 0 && typeof ls.stdout === "string") {
    const tracked = new Set(ls.stdout.split("\n").map((s) => s.trim()).filter(Boolean));
    for (const rel of personalFiles) if (tracked.has(rel)) templateChanges.push(rel);
  }

  if (hits.length === 0 && templateChanges.length === 0) {
    console.log("✅ Privacy scan clean: no common private leftovers found.");
    return;
  }
  if (hits.length > 0) {
    console.log("⚠️  Privacy scan found items to review:\n");
    for (const h of hits.slice(0, 50)) console.log(`  - ${h}`);
    if (hits.length > 50) console.log(`  …and ${hits.length - 50} more`);
  }
  if (templateChanges.length > 0) {
    console.log("");
    console.log("❌ Personal context files are tracked by git (they must stay ignored):");
    for (const c of templateChanges) console.log(`  - ${c}`);
    console.log("");
    console.log("   These hold your private data and would be published on push.");
    console.log("   Remove them from the index (the file stays on disk):");
    console.log("     git rm --cached <file>");
  }
  if (hits.length > 0 || templateChanges.length > 0) process.exit(1);
}



function printWhatNext(): void {
  const j = loadJourney(ROOT, new Date().toISOString());
  const ns = nextStep(j, loadGuidanceMap(ROOT));
  console.log(`Next: ${ns.focus}`);
}

function localSearch(query: string): void {
  const q = query.trim().toLowerCase();
  if (!q) {
    console.error('Usage: bun run seed search "what do I know about X?"');
    process.exit(1);
  }
  const fallbackPath = join(ROOT, "data", "rag", "vectors.json");
  if (!existsSync(fallbackPath)) {
    console.log("No local index found yet.");
    console.log("Create one with: bun run seed index <folder>");
    return;
  }
  let docs: Array<{content: string; source: string; indexedAt?: string}> = [];
  try {
    const store = JSON.parse(readFileSync(fallbackPath, "utf-8"));
    docs = Array.isArray(store.documents) ? store.documents : [];
  } catch {
    console.error("Could not read data/rag/vectors.json. Rebuild with: bun run seed index <folder>");
    process.exit(1);
  }
  const terms = q.split(/\s+/).filter(Boolean);
  const scored = docs.map(d => {
    const text = `${d.source}\n${d.content}`.toLowerCase();
    let score = 0;
    for (const term of terms) {
      const matches = text.split(term).length - 1;
      score += matches;
    }
    if (text.includes(q)) score += 10;
    return { ...d, score };
  }).filter(d => d.score > 0).sort((a, b) => b.score - a.score).slice(0, 8);

  if (scored.length === 0) {
    console.log(`No local matches for: ${query}`);
    console.log("Try fewer words, or run: bun run seed index <folder>");
    return;
  }

  console.log(`\nLocal search results for: ${query}\n`);
  for (const [i, d] of scored.entries()) {
    const rel = d.source.startsWith(ROOT) ? d.source.slice(ROOT.length + 1) : d.source;
    const snippet = d.content.replace(/\s+/g, " ").slice(0, 260);
    console.log(`${i + 1}. ${rel}`);
    console.log(`   ${snippet}${d.content.length > 260 ? "…" : ""}`);
    console.log("");
  }
}

function preCommitHookBody(): string {
  // One hook for both installers (`seed hooks install` and setup.sh): the body
  // and its pattern list come from scripts/lib/commit-secret-patterns.ts. Only
  // +-added lines are scanned, so a deletion never re-flags a removed reference.
  // (privacyScan below is a separate file-at-rest scan with its own list.)
  return renderPreCommitHook();
}

type HookState = "none" | "current" | "outdated" | "foreign";

/** Classify .git/hooks/pre-commit: absent, byte-identical to ours, ours but older, or someone else's. */
function preCommitHookState(): HookState {
  const target = join(ROOT, ".git", "hooks", "pre-commit");
  if (!existsSync(target)) return "none";
  let current = "";
  try { current = readFileSync(target, "utf-8"); } catch { return "foreign"; }
  if (!current.includes(HOOK_MARKER)) return "foreign";
  return current === preCommitHookBody() ? "current" : "outdated";
}

/** Copy the hook to `pre-commit.bak.<YYYYMMDDHHMMSS>` beside it, never replacing a file; returns the backup's file name. */
function backupHook(target: string): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const ts = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  for (let n = 0; n <= 100; n++) {
    const name = n === 0 ? `pre-commit.bak.${ts}` : `pre-commit.bak.${ts}-${n}`;
    try {
      copyFileSync(target, join(dirname(target), name), fsConstants.COPYFILE_EXCL);
      return name;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  throw new Error("no free backup name after 100 tries");
}

function hooksInstall(options: { force?: boolean } = {}): void {
  const gitDir = join(ROOT, ".git");
  if (!existsSync(gitDir)) {
    console.error("❌ This folder is not a git working tree (no .git directory found).");
    console.error("   Clone the repo with git before installing hooks.");
    process.exit(1);
  }
  const hooksDir = join(gitDir, "hooks");
  mkdirSync(hooksDir, { recursive: true });
  const target = join(hooksDir, "pre-commit");
  let updated = false;
  let backupName = "";
  if (existsSync(target) && !options.force) {
    const state = preCommitHookState();
    if (state === "current") {
      console.log("✅ Digital Seed pre-commit hook already installed at .git/hooks/pre-commit");
      return;
    }
    if (state === "outdated") {
      // Keep the old file: the user may have added their own lines to it.
      try {
        backupName = backupHook(target);
      } catch (err) {
        console.error(`❌ Could not keep a backup of the existing hook, so it was not replaced: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
      updated = true;
    } else {
      console.log("⚠️  A non-Digital-Seed pre-commit hook is already installed.");
      console.log(`   Path: ${target}`);
      console.log("   Re-run with --force to replace it (your existing hook will be overwritten).");
      process.exit(1);
    }
  }
  writeFileSync(target, preCommitHookBody(), "utf-8");
  try {
    const { chmodSync } = require("fs");
    chmodSync(target, 0o755);
  } catch (err) {
    console.error(`⚠️  Wrote the hook but could not chmod +x: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (updated) {
    console.log("✅ Updated the Digital Seed pre-commit hook to the current version.");
    console.log(`   Your previous hook was saved as .git/hooks/${backupName}`);
    console.log(`   Location: .git/hooks/pre-commit`);
    return;
  }
  console.log("✅ Installed Digital Seed pre-commit secret-scan hook.");
  console.log(`   Location: .git/hooks/pre-commit`);
  console.log("   It will refuse commits that contain obvious API-key patterns.");
  console.log("   Remove anytime with: rm .git/hooks/pre-commit");
}

function preCommitHookInstalled(): boolean {
  // Accept any existing pre-commit hook (including one the user wrote) as
  // "installed" for the onboard/doctor warning. `seed hooks install --force` still uses the
  // Digital-Seed-specific marker to decide whether to overwrite safely.
  const target = join(ROOT, ".git/hooks/pre-commit");
  return existsSync(target);
}

function recipeDescription(entry: string): string {
  // Extract a one-line description from the first non-heading paragraph of the
  // recipe's README. Falls back to a generic label if the file is missing.
  const readme = join(ROOT, "recipes", entry, "README.md");
  if (!existsSync(readme)) return "(no README — adapt yourself)";
  let text = "";
  try { text = readFileSync(readme, "utf-8"); } catch { return "(could not read README)"; }
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("#")) continue;
    if (trimmed.startsWith(">")) continue;
    if (trimmed.startsWith("```")) continue;
    // First narrative line — return its first sentence, capped at 90 chars.
    const sentenceMatch = trimmed.match(/^(.{1,200}?[\.!?])(\s|$)/);
    const sentence = (sentenceMatch ? sentenceMatch[1] : trimmed).replace(/\*+/g, "");
    return sentence.length > 90 ? sentence.slice(0, 87) + "..." : sentence;
  }
  return "(no description in README)";
}

function recipe(args: string[]): void {
  const recipesDir = join(ROOT, "recipes");
  if (args[0] === "list" || !args[0]) {
    console.log("Digital Seed recipes:\n");
    const entries = readdirSync(recipesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .filter((name) => !name.startsWith("_") && !name.startsWith("."))
      .sort();
    const maxLen = entries.reduce((acc, e) => Math.max(acc, e.length), 0);
    for (const entry of entries) {
      const padded = entry.padEnd(maxLen, " ");
      console.log(`  - ${padded}  ${recipeDescription(entry)}`);
    }
    console.log("\nRead one with: open recipes/<name>/README.md");
    console.log("Each recipe explains what it connects to, what stays local, and what to do first.");
    console.log("Recipe template (for contributors): recipes/_template/README.md");
    return;
  }
  const name = args[0];
  const action = args[1];
  if ((name === "openclaw" || name === "hermes") && action === "init") {
    const outDir = join(ROOT, "user", "agent-drafts");
    mkdirSync(outDir, { recursive: true });
    const out = join(outDir, `${name}-context.md`);
    writeFileSync(out, `# ${name[0].toUpperCase() + name.slice(1)} Digital Seed Context Draft\n\nUse this as a starting point. Review before connecting external accounts.\n\n- Project root: ${ROOT}\n- First prompt: Read my Digital Seed context files. Interview me for missing context, explain anything I do not understand, and help me make this useful this week.\n- Default safety: draft/confirm before sending, publishing, uploading, or deleting.\n- Local-first retrieval: start with local folders before hosted vector databases.\n`, "utf-8");
    console.log(`✅ Wrote ${out}`);
    return;
  }
  // If the first arg names an actual recipe folder (e.g. `seed recipe obsidian`),
  // point at its README rather than erroring — that is what the user meant.
  const recipeDir = join(recipesDir, name);
  if (
    !name.startsWith("_") && !name.startsWith(".") &&
    existsSync(recipeDir) && statSync(recipeDir).isDirectory()
  ) {
    const readme = join("recipes", name, "README.md");
    if (existsSync(join(ROOT, readme))) {
      console.log(`📖 Recipe "${name}":`);
      console.log(`   ${readme}`);
    } else {
      console.log(`Recipe "${name}" exists but has no README.md yet (recipes/${name}/).`);
    }
    // If a matching integration ships a setup guide, surface it too.
    const setup = join("integrations", name, "setup.md");
    if (existsSync(join(ROOT, setup))) {
      console.log(`   Setup steps: ${setup}`);
    }
    console.log(`\nOpen it with: open ${readme}`);
    return;
  }

  console.error(`Unknown recipe command: ${args.join(" ")}`);
  console.log("Try: bun run seed recipe list");
  process.exit(1);
}


function feedbackDraftTemplate(): string {
  return `# Digital Seed Feedback Draft

> Copy this into a GitHub issue, or paste it into your AI agent and ask it to help you clean it up.
> Remove secrets, tokens, private notes, real names, email addresses, and private file paths first.

## What I was trying to do

I was trying to...

## Where I got stuck

- Page or command:
- What happened:
- What I expected:

## Steps I took

1. \`git clone https://github.com/LeoMaslyak/digital-seed.git\`
2. \`cd digital-seed\`
3. \`bun install\`
4. \`bun run seed onboard\`
5. ...

## Output or screenshot

Paste the smallest useful error output here. Remove private data first.

\`\`\`text

\`\`\`

## My setup

- OS: macOS / Linux / WSL2 / other
- Bun version (\`bun --version\`):
- Agent used, if any: Claude Code / Cursor / Windsurf / OpenClaw / Hermes / other

## Impact

- [ ] Blocks the first 15-minute path
- [ ] Makes the docs confusing
- [ ] Affects optional integrations only
- [ ] I am not sure

## Privacy check

- [ ] I removed secrets, tokens, private notes, personal data, and local-only config from this report.
`;
}

function printFeedback(options: { writeDraft?: boolean } = {}): void {
  const issueBase = "https://github.com/LeoMaslyak/digital-seed/issues/new/choose";
  const docsConfusion = "https://github.com/LeoMaslyak/digital-seed/issues/new?template=docs_confusion.yml";
  const firstRun = "https://github.com/LeoMaslyak/digital-seed/issues/new?template=first_run_friction.yml";
  const bug = "https://github.com/LeoMaslyak/digital-seed/issues/new?template=bug_report.yml";
  console.log("Digital Seed feedback — fastest paths");
  console.log("");
  console.log("First-time tester? Start here:");
  console.log("  docs/external-tester-guide.md");
  console.log("");
  console.log("If the first 15 minutes were confusing:");
  console.log(`  ${firstRun}`);
  console.log("");
  console.log("If a doc page sent you the wrong way:");
  console.log(`  ${docsConfusion}`);
  console.log("");
  console.log("If a command failed:");
  console.log(`  ${bug}`);
  console.log("");
  console.log("Not sure? Choose from all templates:");
  console.log(`  ${issueBase}`);
  console.log("");
  console.log("GitHub unfamiliar? Copy the template in docs/external-tester-guide.md and send it to the person who invited you.");
  console.log("Want to suggest a wording fix without Git? Open the page on GitHub, click the pencil icon, edit the text, and GitHub will offer to create a PR for you.");
  console.log("Full guide: docs/feedback.md");

  if (options.writeDraft) {
    const outDir = join(ROOT, "user");
    mkdirSync(outDir, { recursive: true });
    const out = join(outDir, "FEEDBACK-DRAFT.md");
    writeFileSync(out, feedbackDraftTemplate(), "utf-8");
    console.log("");
    console.log(`✅ Wrote ${out}`);
    console.log("Fill it in, remove private data, then paste it into the matching GitHub issue template.");
  }
}



function printPlan(options: { writePlan?: boolean } = {}): void {
  const phasePrompt = `You are helping a user set up Digital Seed — a local-first personal AI context starter kit.

Read the phases doc at docs/phases.md before starting.

Your job:
1. Ask 4–6 short questions to understand the user's workflow, tools, and goals.
   Good questions to cover:
   - What AI agent do you use or plan to use? (Claude Code, Cursor, Windsurf, other, not sure)
   - Do you have a folder of notes you already use? (Obsidian, plain text, Notion export, etc.)
   - Is there a specific tool you use daily that you want the AI to work alongside? (Drive, GitHub, Telegram, etc.)
   - Do you want always-on automation (background tasks, scheduled messages) eventually?
   - Are you comfortable with terminals, or do you prefer to be guided step by step?

2. Based on their answers, recommend which phases to enable and in what order.
   - Phase 1 (Local context) is always first and required.
   - Phase 2 (Local search) only if they have notes or documents worth searching.
   - Phase 3 (Integrations) only if a specific tool matters to them now.
   - Phase 4 (Always-on agent) only if they explicitly want background automation.

3. After they confirm the plan, run the setup commands for Phase 1 first:
   - bun run seed doctor
   - bun run seed onboard --plain
   - bun run seed hooks install
   - bun run seed first-prompt

4. For each additional phase they chose, read the relevant recipe or docs section and walk them through it one step at a time. Do not install anything that requires API keys, external accounts, or credentials without explicitly telling them what it connects to and asking for confirmation first.

5. After setup, write a short summary of what was installed to user/MY-PLAN.md.

Rules:
- Default to local-first. Prefer commands that stay on the user's machine.
- Never install multiple integrations at once.
- Never send, upload, delete, or publish anything without user confirmation.
- If the user does not understand a concept, explain it in one sentence before asking.
- Keep the whole conversation short. This should take under 20 minutes.`;

  const issueBase = "https://github.com/LeoMaslyak/digital-seed/issues/new/choose";
  // Check whether any agent CLI is available
  const { spawnSync: sp } = require("child_process");
  const agentCLIs = ["claude", "codex", "gemini", "cursor", "windsurf", "ollama"];
  const foundAgent = agentCLIs.find((a) => sp("which", [a], { stdio: "pipe" }).status === 0);

  console.log("Digital Seed — guided setup plan");
  console.log("");
  if (!foundAgent) {
    console.log("⚠️  No terminal-capable AI agent detected on your PATH.");
    console.log("");
    console.log("   You need one before this prompt will work. Options:");
    console.log("     Claude Code (Anthropic)  — bun install -g @anthropic-ai/claude-code + claude auth login");
    console.log("     Codex CLI (OpenAI)        — npm install -g @openai/codex + codex login");
    console.log("     Gemini CLI (Google)       — npm install -g @google/gemini-cli, then run gemini and follow the sign-in prompt");
    console.log("     Ollama (local, no cloud)  — https://ollama.ai");
    console.log("");
    console.log("   Full comparison: docs/agent-chooser.md");
    console.log("   Beginner guide (Claude Code): docs/install-claude-code.md");
    console.log("");
    console.log("   After you install and log in, re-run: bun run seed plan");
    console.log("");
  } else {
    console.log(`✅ AI agent detected: ${foundAgent}`);
    console.log("");
  }
  console.log("Paste the prompt below into your AI agent (Claude Code, Cursor, Windsurf, etc.).");
  console.log("The agent will ask you a few questions, recommend phases, and run setup for you.");
  console.log("");
  console.log("----- copy from below this line -----");
  console.log(phasePrompt);
  console.log("----- copy from above this line -----");
  console.log("");
  console.log("Phases reference: docs/phases.md");
  console.log("Recipes available: bun run seed recipe list");
  console.log("Stuck? " + issueBase);

  if (options.writePlan) {
    const outDir = join(ROOT, "user");
    mkdirSync(outDir, { recursive: true });
    const out = join(outDir, "MY-PLAN.md");
    if (!existsSync(out)) {
      writeFileSync(out, `# My Digital Seed Plan\n\n> Ask your agent to fill this in after guided setup, or edit it yourself.\n\n## Phases I am enabling\n\n- [ ] Phase 1 — Local context (required)\n- [ ] Phase 2 — Local search\n- [ ] Phase 3 — Integrations (which tools?):\n- [ ] Phase 4 — Always-on agent\n\n## What I use daily\n\n- AI agent: \n- Notes: \n- Main tools: \n\n## First win\n\nThe one useful thing I want from this week:\n\n## Notes from setup\n\n`, "utf-8");
      console.log("");
      console.log(`✅ Created user/MY-PLAN.md — edit it or ask your agent to fill it in.`);
    } else {
      console.log("");
      console.log("user/MY-PLAN.md already exists — open it and update as needed.");
    }
  }
}

function usage(): void {
  console.log(`
Digital Seed — Personal AI Infrastructure

The BEGINNER section is the whole first-15-minute promise. Everything below
that is optional or maintainer-only. Skip on day one. Add only after the
local loop (context files + first prompt + local search) is already useful.

BEGINNER — first 15 minutes
  bun run seed start                   ⭐ Start here — one guided first session
  bun run seed onboard                 Show the first 15-minute path (animated)
  bun run seed onboard --plain         Same path, no animation or color
  bun run seed doctor                  Friendly setup health check
  bun run seed first-prompt [--copy]   Print the first agent prompt (--copy: to clipboard)
  bun run seed ask "<task>" [--copy]   Turn any task into one ready-to-paste prompt (context + framing)
  bun run seed privacy-scan            Check for common private leftovers
  bun run seed whoami                  What's stored / what can leave / what the agent may do
  bun run seed index <folder>          Build a local retrieval index
  bun run seed search "<query>"        Search your local retrieval index
  bun run seed examples [category]     "What can it do?" — copy-paste task prompts for your agent
  bun run seed explain <term>          Plain-language glossary (MCP, RAG, embeddings, …)
  bun run seed recipe list             List integration recipes
  bun run seed find "<need>"           Find vetted open-source tools for a need (+ what each can access)
  bun run seed catalog                 Browse the curated open-source tool catalog
  bun run seed vet <repo-or-package>   Safety-check any tool before you install it
  bun run seed plan                    Print the AI-guided phase-selection prompt
  bun run seed what-next               Print one recommended next action
  bun run seed guide                   Where you are + why this step matters + your single next step
  bun run seed guide --help-me         Stuck? Print a prompt to paste into your agent
  bun run seed park "<idea>"           Save an off-track idea for a later phase
  bun run seed complete <phase> <step> Mark a step done (advance the journey)
  bun run seed feedback                Show the easiest ways to report friction
  bun run seed hooks install           Install pre-commit secret-scan hook
  bun run seed hooks status            Show pre-commit hook status

  Optional flags on the beginner path:
  bun run seed onboard --write-first-win        Create user/FIRST-WIN.md if missing
  bun run seed onboard --write-first-win --force    Overwrite user/FIRST-WIN.md
  bun run seed plan --write-plan               Create user/MY-PLAN.md
  bun run seed feedback --write-draft           Create user/FEEDBACK-DRAFT.md

ADVANCED — optional power-user workflows
  Not part of the first-run promise. Skip on day one. Each command has its
  own setup and may require external accounts, credentials, or judgment.

  bun run seed recipe openclaw init    Draft OpenClaw always-on setup context
  bun run seed recipe hermes init      Draft Hermes always-on setup context
  bun run seed intro                   Replay the animated terminal intro

  In-kit AI (OPT-IN — these SEND your context off your machine to your AI provider):
  bun run seed ask "<task>" --run      Answer now using your context (add --dry-run to preview the exact bytes first)
  bun run seed chat [--dry-run]        Live conversational AI inside the kit (multi-turn; print-only, never acts for you; --dry-run previews the payload)
  bun run seed ask --revoke-consent    Turn in-kit AI sending back off (revoke the one-time opt-in)

  bun run seed collab [...]            Shared projects / learning groups
  bun run seed digest [...]            Your seed summary (--save local only / --json / --text / --deliver sends to configured targets)
  bun run seed digest --notify         Print the digest + a best-effort desktop ping
  bun run seed digest --schedule [HH:MM] [--install]   Plan (or install) a daily digest job
  bun run seed digest --unschedule     Remove the scheduled daily digest job
  bun run seed schedule [clear]        View / clear pending background tasks
  bun run seed task <name>             Run an autonomous task
  bun run seed status                  Activity state + offline mode

  bun run seed learn owner/repo        Index a GitHub repo for search
  bun run seed web [...]               Fetch / scrape / research URLs
  bun run seed drive [...]             Upload, download, sync Drive folders
  bun run seed excel [...]             Generate Excel templates
  bun run seed deck [...]              Generate slide decks

MAINTAINER / RELEASE — project maintainers only
  Not for end users. These commands publish, release, or change the repo.

  bun run seed health                  Same as 'doctor' (maintainer alias)
  bun run seed visual-qa               Verify the hero GIF still loops cleanly
  bun run seed tokens                  Token usage report
  bun run seed update [--yes]          Check and apply seed updates

  bun run seed install <id>            Install pattern or pack from marketplace
  bun run seed publish <pattern-dir>   Publish a pattern (opens PR flow)
  bun run seed rate <id> <1-5>         Rate a pattern
  bun run seed patterns                Browse all marketplace patterns
  bun run seed packs                   Browse marketplace skill packs

  bun run seed drive publish-data-room    Sync public data room to Drive
  bun run seed release-check              Run all release gates (one command)
  bun run seed release-check --skip-fresh-clone     Faster local run
  bun run seed release-check --with-drive-dry-run --account EMAIL    Drive dry-run
  bun run seed release-check --ci         CI-safe: no clone harness, no Drive
`.trim());
}

if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
  usage();
  process.exit(0);
}

// ── Pattern marketplace shortcuts ─────────────────────────────────────────────
if (cmd === "install")  { run("scripts/marketplace.ts", ["install", ...rest]); }
else if (cmd === "publish") { run("scripts/marketplace.ts", ["publish", ...rest]); }
else if (cmd === "rate")    { run("scripts/marketplace.ts", ["rate", ...rest]); }
else if (cmd === "patterns"){ run("scripts/marketplace.ts", ["list"]); }
else if (cmd === "packs")   { run("scripts/marketplace.ts", ["list", "--packs-only"]); }
else if (cmd === "doctor")  { run("scripts/health-check.ts", rest); }
else if (cmd === "hooks") {
  const sub = rest[0];
  if (sub === "install") {
    hooksInstall({ force: rest.includes("--force") });
  } else if (sub === "status" || !sub) {
    if (preCommitHookInstalled()) {
      console.log("✅ Digital Seed pre-commit hook is installed.");
      if (preCommitHookState() === "outdated") {
        console.log("⚠️  The installed Digital Seed pre-commit hook is out of date.");
        console.log("   Update with: bun run seed hooks install");
      }
    } else {
      console.log("⚠️  Pre-commit hook is NOT installed.");
      console.log("   Install with: bun run seed hooks install");
    }
  } else {
    console.error(`Unknown hooks subcommand: ${sub}`);
    console.log("Try: bun run seed hooks install");
    process.exit(1);
  }
}
else if (cmd === "onboard" || cmd === "init") {
  if (rest.includes("--write-first-win")) {
    writeFirstWin({ force: rest.includes("--force") });
  } else {
    const { created, problems } = materializeUserContext();
    if (problems.length > 0) failContextSetup(problems);
    if (created.length > 0) {
      console.log(`📝 Created your personal context files from templates: ${created.join(", ")}`);
      console.log("   They live under the git-ignored user/ tree — edit freely; they are never committed.\n");
    }
    printOnboard({ plain: rest.includes("--plain") });
    if (!preCommitHookInstalled()) {
      console.log("");
      console.log("ℹ️  Optional security step: the pre-commit secret-scan hook is not installed.");
      console.log("   Install with: bun run seed hooks install");
      console.log("   It blocks commits that contain obvious API-key patterns.");
    }
  }
}
else if (cmd === "start") {
  const plain = rest.includes("--plain");
  const h = (t: string) => (plain || !USE_ANSI ? t : `${ANSI.bold}${ANSI.mint}${t}${ANSI.reset}`);
  const cmdC = (t: string) => (plain || !USE_ANSI ? t : `${ANSI.gold}${t}${ANSI.reset}`);
  const dim = (t: string) => (plain || !USE_ANSI ? t : `${ANSI.dim}${t}${ANSI.reset}`);

  console.log(h("Welcome to Digital Seed — let's get you a useful AI in about 10 minutes."));
  console.log(dim("No accounts to create, nothing to break. Everything stays on your machine.\n"));

  // 1. Materialize the personal context files (idempotent).
  const { created, problems } = materializeUserContext();
  if (problems.length > 0) failContextSetup(problems);
  if (created.length > 0) {
    console.log(h("1. Your context files are ready"));
    console.log(`   Created ${created.length} files under user/ (git-ignored — never committed).`);
    console.log(dim("   These are where your AI learns who you are. You'll fill them in next.\n"));
  } else {
    console.log(h("1. Your context files already exist") + dim("  (under user/)\n"));
  }

  // 2. The single most valuable thing to do: put real content in 3 files.
  console.log(h("2. Tell your AI who you are (the one step that matters most)"));
  console.log("   Open these three files and write a few honest lines in each:");
  console.log(cmdC("     user/USER.md") + dim("      — who you are, your role, your context"));
  console.log(cmdC("     user/GOALS.md") + dim("     — what you're trying to get done"));
  console.log(cmdC("     user/COMPASS.md") + dim("   — your priorities and how you like to work"));
  console.log(dim("   Rough notes are fine. Open the folder in any editor, or run `seed onboard` for the guided path.\n"));

  // 3. Tell them the EXACT command for the agent they actually have.
  console.log(h("3. Open your AI agent in this folder"));
  const found = detectAgents();
  if (found.length > 0) {
    const a = found[0];
    console.log(`   You have ${a.label}. In a terminal in this folder, run:`);
    console.log(cmdC(`     ${a.launch}`));
    if (found.length > 1) {
      console.log(dim(`   (also found: ${found.slice(1).map((x) => x.label).join(", ")})`));
    }
  } else {
    console.log(dim("   No AI agent detected. The easiest free option is Claude Code:"));
    console.log(dim("     see docs/install-claude-code.md  (or Cursor / Codex CLI / Gemini CLI)."));
  }
  console.log("");

  // 4. Hand them the ready-to-paste first prompt (and copy it).
  console.log(h("4. Paste this prompt into your agent — it produces your first useful thing"));
  printFirstPrompt({ copy: true });

  // Record progress + point at the always-available guide.
  try { completeStep(ROOT, 1, "context", new Date().toISOString()); } catch { /* best-effort */ }
  console.log("");
  console.log(dim("Not sure what to ask your agent? Run `bun run seed examples` for ready-to-paste tasks."));
  console.log(dim("Have a task in mind? `bun run seed ask \"<your task>\"` builds the whole prompt for you."));
  console.log(dim("Lost or coming back later? Run `bun run seed guide` any time — it always tells you your single next step."));
  if (!preCommitHookInstalled()) {
    console.log(dim("Optional: `bun run seed hooks install` blocks API keys from being committed by accident."));
  } else if (preCommitHookState() === "outdated") {
    console.log(dim("Optional: `bun run seed hooks install` updates your secret-scan hook to the current version."));
  }
}
else if (cmd === "intro") {
  const framesArg = rest.find((arg) => arg.startsWith("--frames="));
  const delayArg = rest.find((arg) => arg.startsWith("--delay="));
  const frames = framesArg ? Number(framesArg.split("=")[1]) : 72;
  const delayMs = delayArg ? Number(delayArg.split("=")[1]) : 55;
  printTerminalSeedIntro({ animate: !rest.includes("--static") && USE_ANSI, frames, delayMs });
}
else if (cmd === "first-prompt") { printFirstPrompt({ copy: rest.includes("--copy") }); }
else if (cmd === "ask") {
  // Live egress + consent management (--run / --dry-run / --revoke-consent) delegate
  // to the ask-run driver; bare `seed ask` stays print-only and leaks nothing.
  if (rest.some((f) => f === "--run" || f === "--dry-run" || f === "--revoke-consent")) {
    run("scripts/ask-run-cli.ts", rest);
  }
  // normalizeQuestion (not bare .trim()) so a control-char-only question counts as
  // empty too — the guard and the prompt builder share one definition of "empty".
  const question = normalizeQuestion(rest.filter((a) => !a.startsWith("--")).join(" "));
  if (!question) {
    console.error('Usage: bun run seed ask "<what you want help with>"   (e.g. "draft my week from my goals")');
    console.error("It builds one ready-to-paste prompt: your context + the right framing + your request.");
    process.exit(1);
  }
  const ansi = USE_ANSI && !rest.includes("--plain");
  const dimIf = (t: string) => (ansi ? `${ANSI.dim}${t}${ANSI.reset}` : t);
  const boldIf = (t: string) => (ansi ? `${ANSI.bold}${ANSI.mint}${t}${ANSI.reset}` : t);
  const prompt = buildAskPrompt(question, routeSpecialist(question));
  const ruler = "----- copy from below this line -----";
  const endRuler = "----- copy from above this line -----";

  console.log(boldIf("# Copy the prompt below and paste it into your AI agent"));
  const agents = detectAgents();
  if (agents.length) {
    console.log(dimIf(`# (open a terminal in this folder and run \`${agents[0].launch}\`, then paste.)`));
  } else {
    console.log(dimIf("# (no AI agent detected — install one first: docs/install-claude-code.md — then run it in this folder and paste.)"));
  }
  console.log(dimIf(ruler));
  console.log(prompt);
  console.log(dimIf(endRuler));

  if (rest.includes("--copy")) {
    console.log(copyToClipboard(prompt)
      ? (USE_ANSI ? `${ANSI.mint}✅ Copied to clipboard — just paste it into your agent.${ANSI.reset}` : "✅ Copied to clipboard — just paste it into your agent.")
      : dimIf("(No clipboard tool found — copy the prompt above manually. On Linux, install xclip or wl-copy to enable --copy.)"));
  }
}
else if (cmd === "chat") { run("scripts/chat-cli.ts", rest); }
else if (cmd === "plan") { printPlan({ writePlan: rest.includes("--write-plan") }); }
else if (cmd === "what-next") { printWhatNext(); }
else if (cmd === "guide") {
  const plain = rest.includes("--plain");
  const ascii = plain || !USE_ANSI;
  const dimIf = (t: string) => (ascii ? t : `${ANSI.dim}${t}${ANSI.reset}`);
  const boldIf = (t: string) => (ascii ? t : `${ANSI.bold}${ANSI.mint}${t}${ANSI.reset}`);
  const now = new Date().toISOString();
  const j = rest.includes("--refresh") ? refreshJourney(ROOT, now) : loadJourney(ROOT, now);

  if (rest.includes("--help-me")) {
    // A ready-to-paste prompt to get the user unstuck via their own AI agent.
    // Print-only: no network, no subprocess. The block between the separators is
    // plain text (never ANSI), so it stays copy-safe in any terminal.
    const sep = ascii ? "----------------------------------------" : "────────────────────────────────────────";
    console.log(dimIf("Stuck? Copy everything between the lines and paste it into your AI agent"));
    console.log(dimIf("(open your agent in this folder first):\n"));
    console.log(sep);
    console.log(unblockPrompt(j));
    console.log(sep);
  } else {
    // Welcome-back digest (B1): surface what changed since the user was last here
    // — only across a day boundary and only when there's news (no first-run noise).
    if (!rest.includes("--no-welcome")) {
      const welcome = welcomeBackForGuide(ROOT, j, now);
      if (welcome) {
        const [head, ...body] = welcome.split("\n");
        console.log(boldIf(head));
        if (body.length) console.log(dimIf(body.join("\n")));
        console.log("");
      }
    }

    const ns = nextStep(j, loadGuidanceMap(ROOT));
    const def = PHASES.find((p) => p.n === j.currentPhase);
    const prog = phaseProgress(j, { ascii });

    const tail = prog.label ? `  (${prog.label})` : "";
    console.log(`${boldIf(`You're in Phase ${j.currentPhase} of 4 — ${def?.title ?? ""}`)}  ${prog.bar}${dimIf(tail)}`);
    if (prog.step && prog.step.done >= 1) console.log(dimIf(`  Step ${prog.step.done} of ${prog.step.total} in this phase`));

    console.log(dimIf(`\n  Why this matters: ${whyForPhase(j.currentPhase)}`));

    console.log(`\n  → Next: ${ns.focus}`);
    if (ns.guidanceDocs.length) console.log(dimIf(`     Guide: ${ns.guidanceDocs.join(" · ")}`));
    if (j.parkingLot.length) {
      console.log(dimIf(`\n  Parked for later (${j.parkingLot.length}): ${j.parkingLot.map((p) => p.idea).join(", ")}`));
    }
    console.log(dimIf("\n  Stuck? Run  seed guide --help-me  for a prompt you can paste into your agent."));

    if (rest.includes("--sync")) {
      const planPath = join(ROOT, "user", "MY-PLAN.md");
      if (existsSync(planPath)) {
        writeFileSync(planPath, syncMyPlanText(readFileSync(planPath, "utf-8"), j), "utf-8");
        console.log(dimIf("\n  (MY-PLAN.md updated to match your journey.)"));
      }
    }
  }
}
else if (cmd === "park") {
  const idea = rest.filter((a) => !a.startsWith("--")).join(" ").trim();
  if (!idea) {
    console.error('Usage: bun run seed park "<idea to revisit in a later phase>"');
    process.exit(1);
  }
  const phaseArg = rest.find((a) => a.startsWith("--phase="));
  const now = new Date().toISOString();
  const phase = phaseArg ? Number(phaseArg.split("=")[1]) : loadJourney(ROOT, now).currentPhase;
  const updated = park(ROOT, idea, phase, now);
  console.log(`📌 Parked for later (${updated.parkingLot.length} total): ${idea}`);
}
else if (cmd === "complete") {
  const positional = rest.filter((a) => !a.startsWith("--"));
  const phase = Number(positional[0]);
  const step = positional[1];
  if (!phase || !step) {
    console.error("Usage: bun run seed complete <phase> <step>   (e.g. seed complete 1 first-prompt)");
    console.error("Steps: " + PHASES.map((p) => `${p.n}=[${p.steps.join(",")}]`).join("  "));
    process.exit(1);
  }
  const j = completeStep(ROOT, phase, step, new Date().toISOString());
  console.log(`✅ Marked phase ${phase} step "${step}" done — now in Phase ${j.currentPhase}.`);
}
else if (cmd === "feedback") { printFeedback({ writeDraft: rest.includes("--write-draft") }); }
else if (cmd === "privacy-scan") { privacyScan(); }
else if (cmd === "visual-qa") {
  const result = spawnSync("python3", [join(ROOT, "scripts/visual-qa.py"), ...rest], {
    stdio: "inherit",
    cwd: ROOT,
  });
  process.exit(result.status ?? 0);
}
else if (cmd === "recipe") { recipe(rest); }
else if (cmd === "index") {
  if (rest[0] && !rest[0].startsWith("--")) {
    // An explicit folder was given — fail loudly if it does not exist instead
    // of silently reporting "Files found: 0" and exiting 0.
    if (!existsSync(rest[0])) {
      console.error(`❌ No such folder: ${rest[0]}`);
      console.error(`   Pass a path that exists, e.g.: bun run seed index ~/notes`);
      process.exit(1);
    }
    run("scripts/embed.ts", ["--path", rest[0], ...rest.slice(1)]);
  } else {
    // Bare `seed index` (or only flags): index the kit's bundled docs + your
    // user/ files. Tell the user how to index THEIR own notes, then proceed.
    console.log("ℹ️  Indexing the kit's bundled docs + your user/ files.");
    console.log("   To index your own notes, pass a folder: bun run seed index ~/notes");
    run("scripts/embed.ts", rest);
  }
}

// ── Collaboration ──────────────────────────────────────────────────────────────
else if (cmd === "collab")  { run("scripts/collab.ts", rest); }

// ── Daily digest ──────────────────────────────────────────────────────────────
else if (cmd === "digest")  {
  const now = new Date().toISOString();

  // Opt-in scheduling (B1 PR-2) — manage the daily job, no digest output.
  // `--schedule` PRINTS the plan; it only mutates the system behind `--install`.
  if (rest.includes("--unschedule")) {
    console.log(uninstallSchedule(ROOT).message);
    process.exit(0);
  }
  if (rest.includes("--schedule")) {
    const opts = { notify: rest.includes("--notify"), time: rest.find((a) => /^\d{1,2}:\d{2}$/.test(a)) };
    if (rest.includes("--install")) {
      const r = installSchedule(ROOT, opts);
      console.log(r.message);
      process.exit(r.ok ? 0 : 1);
    }
    console.log(planText(ROOT, opts));
    process.exit(0);
  }

  // Lead with the journey section (B1) — useful for a newcomer whose advanced
  // digest sections are all empty. Read-only: does not advance the guide's
  // welcome baseline. Skip for --json so machine output stays clean.
  if (!rest.includes("--json")) {
    const j = loadJourney(ROOT, now);
    console.log(journeyDigestSection(ROOT, j, now).join("\n"));
    console.log("");
    if (rest.includes("--save")) {
      const saved = saveWelcomeDigest(ROOT, j, now);
      console.log(`(saved your seed summary to ${saved.replace(ROOT + "/", "")})\n`);
    }
    if (rest.includes("--notify")) {
      // Best-effort desktop ping (used by the scheduled job); never fails the command.
      console.log(sendNotification("Digital Seed — your seed", `Next: ${j.focus}`).message);
    }
  }
  run("scripts/digest.ts", rest);
}

// ── Repo bot ──────────────────────────────────────────────────────────────────
else if (cmd === "learn")   { run("scripts/repo-bot.ts", ["learn", ...rest]); }
else if (cmd === "search")  {
  if (rest.length === 0) { console.error("Usage: bun run seed search \"query\""); process.exit(1); }
  localSearch(rest.join(" "));
}
else if (cmd === "repos")   { run("scripts/repo-bot.ts", ["list"]); }

// ── Open-source guide: find/browse vetted tools, and vet anything yourself ──────
else if (cmd === "catalog") {
  const { entries, problems } = loadCatalog(ROOT);
  if (problems.length) console.error(`(catalog warnings: ${problems.length} — run \`seed catalog --check\` for detail)`);
  if (rest.includes("--check")) {
    if (problems.length) { problems.forEach((p) => console.error(`  ✗ ${p}`)); process.exit(1); }
    console.log(`✅ Catalog OK — ${entries.length} vetted/listed tools, all entries valid.`);
  } else {
    console.log("Open-source tools Digital Seed knows about (curated — verify before trusting):\n");
    const byPhase = [1, 2, 3, 4, 0];
    for (const ph of byPhase) {
      const inPhase = entries.filter((e) => (e.phase || 0) === ph);
      if (!inPhase.length) continue;
      const heading = ph === 0 ? "General references (awesome lists — explore widely, vet before installing)" : `Phase ${ph}`;
      console.log(USE_ANSI ? `${ANSI.bold}${ANSI.mint}${heading}${ANSI.reset}` : heading);
      for (const e of inPhase) console.log("  • " + formatEntry(e).split("\n").join("\n  "));
      console.log("");
    }
    console.log("Tip: `seed find \"<what you want>\"` to match a need, or `seed vet <repo-or-package>` to check anything yourself.");
  }
}
else if (cmd === "find") {
  const need = rest.filter((a) => !a.startsWith("--")).join(" ").trim();
  if (!need) { console.error('Usage: bun run seed find "<what you want to do>"   (e.g. "connect my email")'); process.exit(1); }
  const { entries } = loadCatalog(ROOT);
  const matches = matchNeed(entries, need);
  if (!matches.length) {
    console.log(`No vetted tool in the catalog matches "${need}" yet.`);
    console.log("That's the honest answer — Digital Seed won't invent a repo. Options:");
    console.log("  • Browse the curated directories: `seed catalog` (see the 'reference' lists).");
    console.log("  • Found a candidate yourself? Check it safely first: `seed vet <repo-or-package>`.");
    console.log("  • Open a PR to add it to the catalog (see catalog/CONTRIBUTING.md).");
    process.exit(0);
  }
  console.log(`Vetted/listed options for "${need}":\n`);
  for (const e of matches.slice(0, 6)) {
    console.log("• " + formatEntry(e));
    console.log("");
  }
  console.log("Before installing any of these, run `seed vet <repo-or-package>` and read the code. Digital Seed never auto-installs.");
}
else if (cmd === "vet") {
  const target = rest.filter((a) => !a.startsWith("--")).join(" ").trim();
  if (!target) { console.error("Usage: bun run seed vet <npm-package | owner/repo | https://github.com/...>"); process.exit(1); }
  vetTarget(target, { online: rest.includes("--online") });
}

// ── "What can it do?" — copy-paste task examples (B5) ────────────────────────────
else if (cmd === "examples") {
  const { tasks, problems } = loadExamples(ROOT);
  if (rest.includes("--check")) {
    if (problems.length) { problems.forEach((p) => console.error(`  ✗ ${p}`)); process.exit(1); }
    console.log(`✅ Examples OK — ${tasks.length} task(s), all valid.`);
    process.exit(0);
  }
  if (problems.length) console.error(`(examples warnings: ${problems.length} — run \`seed examples --check\` for detail)`);
  const catArg = rest.find((a) => !a.startsWith("--"));
  if (catArg && !(CATEGORIES as readonly string[]).includes(catArg)) {
    console.error(`Unknown category "${catArg}". Try one of: ${CATEGORIES.join(", ")}`);
    process.exit(1);
  }
  const shown = catArg ? filterByCategory(tasks, catArg) : tasks;
  console.log("What can it do? — copy a prompt below and paste it into your AI agent.\n");
  const cats = (catArg ? [catArg] : CATEGORIES).filter((c) => shown.some((t) => t.category === c));
  for (const c of cats) {
    console.log(`── ${c} ──`);
    for (const t of shown.filter((x) => x.category === c)) console.log(formatExample(t) + "\n");
  }
  console.log("Open your AI agent in this folder, paste a prompt, and let it run. Nothing leaves your machine.");
  if (!catArg) console.log("Filter to one kind: bun run seed examples <category>");
}

// ── Just-in-time glossary: plain-language term explanations (A5) ─────────────────
else if (cmd === "explain") {
  const { terms, problems } = loadGlossary(ROOT);
  if (rest.includes("--check")) {
    if (problems.length) { problems.forEach((p) => console.error(`  ✗ ${p}`)); process.exit(1); }
    console.log(`✅ Glossary OK — ${terms.length} term(s), all valid.`);
    process.exit(0);
  }
  if (problems.length) console.error(`(glossary warnings: ${problems.length} — run \`seed explain --check\` for detail)`);
  const query = rest.filter((a) => !a.startsWith("--")).join(" ").trim();
  if (!query) {
    console.log("Plain-language glossary — run `seed explain <term>` for any of these:\n");
    for (const t of terms) console.log(`  ${t.term}`);
    console.log("\nExample: bun run seed explain rag");
  } else {
    const hit = lookup(terms, query);
    if (hit) {
      console.log(formatTerm(hit));
    } else {
      // Never echo the raw query (could carry control chars); suggestions come
      // from the validated/scrubbed term names only.
      console.error(`No glossary entry matched. Run \`seed explain\` to see all ${terms.length} terms.`);
      const sugg = suggest(terms, query);
      if (sugg.length) console.error(`Closest: ${sugg.join(", ")}`);
      process.exit(1);
    }
  }
}

// ── Trust surface: what's stored / what leaves / what the agent may do / control (B6) ──
else if (cmd === "whoami") {
  const report = buildTrustReport(ROOT);
  if (rest.includes("--json")) console.log(JSON.stringify(report, null, 2));
  else console.log(renderTrustReport(report));
}

// ── Web & Drive ──────────────────────────────────────────────────────────────
else if (cmd === "web")   { run("scripts/web.ts", rest); }
else if (cmd === "drive") { run("scripts/drive.ts", rest); }

// ── Analysis ──────────────────────────────────────────────────────────────────
else if (cmd === "excel") { run("scripts/excel-gen.ts", rest); }
else if (cmd === "deck")  { run("scripts/deck-gen.ts", rest); }

// ── System ────────────────────────────────────────────────────────────────────
else if (cmd === "update") { run("scripts/update.ts", rest); }
else if (cmd === "status") {
  const state = detectActivityState(ROOT);
  console.log(describeState(state));
  console.log("");
  console.log(describeOfflineMode(ROOT));
}
else if (cmd === "schedule") {
  const pendingPath = join(ROOT, "data", "pending-tasks.json");
  if (!existsSync(pendingPath)) {
    console.log("No scheduled tasks. Add tasks via config/autonomy.yaml or: bun run task <name>");
    process.exit(0);
  }

  interface PendingTask {
    id: string; name: string; category: string;
    scheduledAt: string; prompt: string; priority: string;
    status?: string;
  }

  let tasks: PendingTask[] = [];
  try { tasks = JSON.parse(readFileSync(pendingPath, "utf-8")); } catch { /* empty or invalid */ }

  if (rest[0] === "clear") {
    const before = tasks.length;
    tasks = tasks.filter((t) => t.status !== "completed");
    writeFileSync(pendingPath, JSON.stringify(tasks, null, 2) + "\n", "utf-8");
    console.log(`✅ Cleared ${before - tasks.length} completed task(s). ${tasks.length} remaining.`);
    process.exit(0);
  }

  if (tasks.length === 0) {
    console.log("No scheduled tasks. Add tasks via config/autonomy.yaml or: bun run task <name>");
    process.exit(0);
  }

  console.log(`\n📅 Scheduled Tasks (${tasks.length})\n`);
  for (const t of tasks) {
    const time = t.scheduledAt ? new Date(t.scheduledAt).toLocaleString() : "—";
    const status = t.status ?? "pending";
    const icon = status === "completed" ? "✅" : status === "running" ? "🔄" : "⏳";
    console.log(`  ${icon} ${t.name.padEnd(24)} ${t.category.padEnd(18)} ${time}  [${t.priority}]`);
  }
  console.log("\n  Clear completed: bun run seed schedule clear");
}
else if (cmd === "task")    { run("scripts/run-task.ts", rest); }
else if (cmd === "tokens")  { run("scripts/token-report.ts", rest); }
else if (cmd === "health")  { run("scripts/health-check.ts", rest); }
else if (cmd === "release-check") { run("scripts/release-check.ts", rest); }

// ── Unknown ───────────────────────────────────────────────────────────────────
else {
  console.error(`Unknown command: ${cmd}`);
  usage();
  process.exit(1);
}

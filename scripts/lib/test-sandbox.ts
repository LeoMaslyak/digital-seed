// Shared helpers for tests that run the real CLI in an isolated copy of the repo.
import { mkdtempSync, mkdirSync, writeFileSync, cpSync, symlinkSync, existsSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, basename, dirname, relative, sep } from "path";
import { safeExec } from "./safe-exec.ts";

const created: string[] = [];

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
}

/** Fallback filter when cwd is not a git checkout: no deps, VCS data, env files or personal data. */
function fallbackSkip(src: string, from: string): boolean {
  const rel = relative(from, src).split(sep);
  const name = rel[rel.length - 1];
  if (name === ".git" || name === "node_modules") return true;
  if (name === ".env" || name.startsWith(".env.")) return true;
  if (rel[0] === "data" || rel[0] === "logs") return true;
  if (rel[0] === "user" && rel.length > 1 && !(rel.length === 2 && name === "README.md")) return true;
  return false;
}

/** Copy tracked and untracked-but-not-ignored files only (never git-ignored personal files). */
function copyRepo(from: string, to: string): void {
  // Children start with the runner's startup environment. Unset every GIT_* variable by name (so an inherited
  // GIT_DIR / GIT_INDEX_FILE cannot redirect the listing, and no value lands on the command line) and keep
  // everything else, HOME included, so the user's global git excludes still apply.
  const unset = Object.keys(process.env).filter((k) => k.startsWith("GIT_")).flatMap((k) => ["-u", k]);
  const res = safeExec("env", [...unset, "git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: from });
  if (res.exitCode !== 0) {
    cpSync(from, to, { recursive: true, filter: (src) => !fallbackSkip(src, from) });
    return;
  }
  for (const file of res.stdout.split("\0")) {
    if (!file || file === "node_modules" || file.startsWith("node_modules/")) continue;
    const src = join(from, file);
    if (!existsSync(src)) continue; // deleted but still listed
    const dest = join(to, file);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(src, dest);
  }
}

/**
 * Copy the repo (cwd, minus .git and node_modules) into a fresh temp dir and
 * symlink the real node_modules. With `parentName` the copy lives in a
 * directory of that exact name. Returns the sandbox root.
 */
export function makeSandbox(opts: { parentName?: string } = {}): string {
  const base = scratch("seed-");
  let root = base;
  if (opts.parentName) {
    root = join(base, opts.parentName);
    mkdirSync(root);
  }
  copyRepo(process.cwd(), root);
  const realNodeModules = join(process.cwd(), "node_modules");
  if (existsSync(realNodeModules)) symlinkSync(realNodeModules, join(root, "node_modules"), "dir");
  return root;
}

const AI_KEYS = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY"];
// Desktop session variables: without them a spawned CLI cannot reach the real clipboard or notifier.
const DESKTOP_VARS = ["DISPLAY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS"];

/** process.env without AI keys, GIT_* and desktop session variables, with a scratch HOME and isolated git config. */
export function hermeticEnv(home: string, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !AI_KEYS.includes(k) && !DESKTOP_VARS.includes(k) && !k.startsWith("GIT_")) env[k] = v;
  }
  mkdirSync(home, { recursive: true });
  const gitConfig = join(home, "empty-gitconfig");
  writeFileSync(gitConfig, "");
  env.HOME = home;
  env.GIT_CONFIG_GLOBAL = gitConfig;
  env.GIT_CONFIG_NOSYSTEM = "1";
  return { ...env, ...extra };
}

/** Run `bun run <root>/<script> ...args`; stdin "ignore" means not a terminal. */
export async function runCli(
  root: string,
  script: string,
  args: string[],
  opts: { env?: Record<string, string>; stdin?: "ignore" | string; cwd?: string } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const env = opts.env ?? hermeticEnv(scratch("seed-home-"));
  const stdin = opts.stdin ?? "ignore";
  const proc = Bun.spawn(["bun", "run", join(root, script), ...args], {
    cwd: opts.cwd ?? root,
    env,
    stdin: stdin === "ignore" ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const code = await proc.exited;
  return { code, stdout, stderr };
}

/** Remove every temp dir the helpers created. */
export function cleanupSandboxes(): void {
  while (created.length) {
    const dir = created.pop()!;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

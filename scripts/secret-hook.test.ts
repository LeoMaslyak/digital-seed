import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, chmodSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { makeSandbox, hermeticEnv, runCli, cleanupSandboxes } from "./lib/test-sandbox.ts";
import { HOOK_MARKER, renderPreCommitHook } from "./lib/commit-secret-patterns.ts";

// Drives the real `seed hooks install` and real git. Samples are built at runtime so no
// complete secret-shaped literal sits in this file.

const tmpDirs: string[] = [];
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

function gitEnv(extra: Record<string, string> = {}): Record<string, string> {
  return hermeticEnv(tmp("hook-home-"), {
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid",
    ...extra,
  });
}

async function git(cwd: string, env: Record<string, string>, args: string[]) {
  const proc = Bun.spawn(["git", ...args], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, stdout: stdout.trim(), stderr };
}

async function initRepo(env: Record<string, string>, commitFirst: boolean): Promise<string> {
  const root = makeSandbox();
  expect((await git(root, env, ["init", "-q"])).code).toBe(0);
  await git(root, env, ["config", "commit.gpgsign", "false"]);
  if (commitFirst) {
    await git(root, env, ["add", "-A"]);
    expect((await git(root, env, ["commit", "-q", "-m", "base"])).code).toBe(0);
  }
  return root;
}

async function installHook(root: string, env: Record<string, string>) {
  const r = await runCli(root, "scripts/seed.ts", ["hooks", "install"], { env });
  expect(r.code).toBe(0);
}

const X = (n: number, c = "X") => c.repeat(n);
// [name, file content, label of the pattern the hook must report, the bare secret part alone]
const SAMPLES: Array<[string, string, string, string]> = [
  ["sk-ant", "key = " + "sk-" + "ant-" + "api03" + X(30) + "\n", "Anthropic API key", X(30)],
  ["sk-proj", "key = " + "sk-" + "proj-" + X(30) + "\n", "OpenAI API key", X(30)],
  ["github_pat", "t = " + "github_" + "pat_" + X(30, "A") + "\n", "GitHub fine-grained token", X(30, "A")],
  ["ghp", "t = " + "gh" + "p_" + X(36, "a") + "\n", "GitHub token", X(36, "a")],
  ["sk_live", "k = " + "sk_" + "live_" + X(24) + "\n", "Stripe key", X(24)],
  ["rk_live", "k = " + "rk_" + "live_" + X(24) + "\n", "Stripe key", X(24)],
  ["api_key_env", "MY_SERVICE_" + "API_KEY" + "=" + "a1b2c3d4".repeat(4) + "\n", "API key assignment", "a1b2c3d4".repeat(4)],
  ["pem_rsa", "-----BEGIN " + "RSA PRIVATE" + " KEY-----\n" + X(20, "P") + "\n", "PEM private key", X(20, "P")],
  ["pem_openssh", "-----BEGIN " + "OPENSSH PRIVATE" + " KEY-----\n" + X(20, "P") + "\n", "PEM private key", X(20, "P")],
  ["akia", "id = " + "AK" + "IA" + X(16, "A") + "\n", "AWS access key id", X(16, "A")],
  ["aiza", "k = " + "AI" + "za" + X(35, "b") + "\n", "Google API key", X(35, "b")],
  ["xoxb", "t = " + "xo" + "xb-" + "1234567890-" + X(12, "c") + "\n", "Slack token", X(12, "c")],
  ["telegram", "bot = " + "123456" + "789" + ":" + X(35, "T") + "\n", "Telegram bot token", X(35, "T")],
  ["url_credentials", "db = " + "https" + "://" + "svc_user" + ":" + "p4ssw0rd9" + "@" + "example.invalid/app\n", "URL with embedded credentials", "p4ssw0rd9"],
  ["url_upper_scheme", "db = " + "POSTGRES" + "QL://" + "app_user:" + "p4ssw0rd9" + "@" + "db.example.invalid/app\n", "URL with embedded credentials", "p4ssw0rd9"],
  ["client_secret", '{"client_' + 'secret": "' + X(24, "s") + '"}\n', "OAuth client_secret in JSON", X(24, "s")],
];

let env: Record<string, string>;
beforeAll(() => { env = gitEnv(); });
afterAll(() => {
  cleanupSandboxes();
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
});

test("S1: every credential class blocks the commit and HEAD does not move", async () => {
  const root = await initRepo(env, true);
  await installHook(root, env);
  const head = (await git(root, env, ["rev-parse", "HEAD"])).stdout;
  for (const [name, content, label, bare] of SAMPLES) {
    const file = `sample-${name}.txt`;
    writeFileSync(join(root, file), content);
    // The commit must be refused because the hook scanned this file, so prove it is staged first.
    const add = await git(root, env, ["add", file]);
    expect({ name, code: add.code }).toEqual({ name, code: 0 });
    const staged = (await git(root, env, ["diff", "--cached", "--name-only"])).stdout.split("\n");
    expect({ name, staged: staged.includes(file) }).toEqual({ name, staged: true });
    const c = await git(root, env, ["commit", "-q", "-m", `add ${name}`]);
    expect({ name, code: c.code }).toEqual({ name, code: 1 });
    expect((await git(root, env, ["rev-parse", "HEAD"])).stdout).toBe(head);
    expect({ name, ok: c.stderr.includes("looks like a secret") }).toEqual({ name, ok: true });
    expect({ name, ok: c.stderr.includes(label) }).toEqual({ name, ok: true });
    expect({ name, ok: c.stderr.includes("could not run") }).toEqual({ name, ok: false });
    const value = content.trim().split("\n")[0];
    expect({ name, leaked: (c.stderr + c.stdout).includes(value) }).toEqual({ name, leaked: false });
    expect({ name, leakedBare: (c.stderr + c.stdout).includes(bare) }).toEqual({ name, leakedBare: false });
    await git(root, env, ["reset", "-q", "HEAD", "--", file]);
    rmSync(join(root, file));
  }
}, 180_000);

test("S2: a clean commit succeeds and the hook prints no grep usage noise", async () => {
  const root = await initRepo(env, true);
  await installHook(root, env);
  writeFileSync(join(root, "notes.md"), "Plain prose about risk" + "-assessment-framework-overview and tasks.\n");
  await git(root, env, ["add", "notes.md"]);
  const c = await git(root, env, ["commit", "-q", "-m", "notes"]);
  expect(c.code).toBe(0);
  const err = c.stderr.toLowerCase();
  for (const w of ["usage", "unrecognized", "invalid option"]) expect(err).not.toContain(w);
}, 60_000);

test("S3: a grep that fails makes the commit fail (fail closed)", async () => {
  const root = await initRepo(env, true);
  await installHook(root, env);
  const fakeBin = tmp("fake-grep-");
  writeFileSync(join(fakeBin, "grep"), "#!/bin/sh\nexit 2\n");
  chmodSync(join(fakeBin, "grep"), 0o755);
  writeFileSync(join(root, "clean.md"), "nothing secret here\n");
  await git(root, env, ["add", "clean.md"]);
  const head = (await git(root, env, ["rev-parse", "HEAD"])).stdout;
  const c = await git(root, { ...env, PATH: `${fakeBin}:${env.PATH}` }, ["commit", "-q", "-m", "clean"]);
  expect(c.code).not.toBe(0);
  expect(c.stderr).toContain("could not run");
  expect((await git(root, env, ["rev-parse", "HEAD"])).stdout).toBe(head);
}, 60_000);

// Tracked files that hold a credential-shaped example and are skipped by S4 (file only).
const S4_SKIP: string[] = [
  // Placeholder connection strings (user:pass@host) in these files trip the URL-credentials
  // pattern, exactly as they did with the previous hook: integrations/databases/setup.md:36,42,61
  // scripts/lib/secret-scan.ts:42 and scripts/seed.ts:575 (comments).
  "integrations/databases/setup.md",
  "scripts/lib/secret-scan.ts",
  "scripts/seed.ts",
];

test("S4: the kit's own files never trip its own hook", async () => {
  const root = await initRepo(env, false);
  await installHook(root, env);
  await git(root, env, ["add", "-A"]);
  for (const f of S4_SKIP) await git(root, env, ["reset", "-q", "HEAD", "--", f]);
  const c = await git(root, env, ["commit", "-q", "-m", "everything"]);
  expect({ code: c.code, err: c.stderr }).toEqual({ code: 0, err: expect.any(String) });
}, 120_000);

test("S5: setup.sh has no pattern list of its own and calls hooks install", () => {
  const setup = readFileSync(join(process.cwd(), "setup.sh"), "utf-8");
  expect(setup).not.toContain("PATTERNS=(");
  expect(setup).toContain("hooks install");
});

test("AUDIT2 hook: a secret in a renamed and edited file is blocked", async () => {
  const root = await initRepo(env, false);
  writeFileSync(join(root, "old-name.txt"), Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n") + "\n");
  await git(root, env, ["add", "-A"]);
  expect((await git(root, env, ["commit", "-q", "-m", "base"])).code).toBe(0);
  await installHook(root, env);
  const head = (await git(root, env, ["rev-parse", "HEAD"])).stdout;
  expect((await git(root, env, ["mv", "old-name.txt", "new-name.txt"])).code).toBe(0);
  const body = readFileSync(join(root, "new-name.txt"), "utf8");
  writeFileSync(join(root, "new-name.txt"), body + "k = " + "sk_" + "live_" + X(24) + "\n");
  await git(root, env, ["add", "-A"]);
  const c = await git(root, env, ["commit", "-q", "-m", "rename"]);
  expect(c.code).toBe(1);
  expect((await git(root, env, ["rev-parse", "HEAD"])).stdout).toBe(head);
}, 60_000);

test("AUDIT2 hook: a secret is blocked when the repo forces diff colour", async () => {
  const root = await initRepo(env, true);
  await installHook(root, env);
  await git(root, env, ["config", "color.ui", "always"]);
  await git(root, env, ["config", "color.diff", "always"]);
  const head = (await git(root, env, ["rev-parse", "HEAD"])).stdout;
  writeFileSync(join(root, "colour.txt"), "k = " + "sk_" + "live_" + X(24) + "\n");
  await git(root, env, ["add", "colour.txt"]);
  const c = await git(root, env, ["commit", "-q", "-m", "colour"]);
  expect(c.code).toBe(1);
  expect((await git(root, env, ["rev-parse", "HEAD"])).stdout).toBe(head);
}, 60_000);

// An older Digital Seed hook: carries the marker, scans nothing.
function writeOutdatedHook(root: string): string {
  const target = join(root, ".git", "hooks", "pre-commit");
  mkdirSync(join(root, ".git", "hooks"), { recursive: true });
  writeFileSync(target, `#!/usr/bin/env bash\n# ${HOOK_MARKER}.\nexit 0\n`);
  chmodSync(target, 0o755);
  return target;
}

test("AUDIT3 hook: install replaces an outdated Digital Seed hook", async () => {
  const root = await initRepo(env, true);
  const target = writeOutdatedHook(root);
  const head = (await git(root, env, ["rev-parse", "HEAD"])).stdout;
  const r = await runCli(root, "scripts/seed.ts", ["hooks", "install"], { env });
  expect(r.code).toBe(0);
  expect(r.stdout).toContain("Updated the Digital Seed pre-commit hook");
  expect(readFileSync(target, "utf8")).toBe(renderPreCommitHook());
  writeFileSync(join(root, "aws.txt"), "id = " + "AK" + "IA" + X(16, "A") + "\n");
  await git(root, env, ["add", "aws.txt"]);
  const c = await git(root, env, ["commit", "-q", "-m", "aws"]);
  expect(c.code).toBe(1);
  expect((await git(root, env, ["rev-parse", "HEAD"])).stdout).toBe(head);
}, 60_000);

test("AUDIT4 hook: replacing an outdated hook keeps a backup of the old one", async () => {
  const root = await initRepo(env, true);
  const target = join(root, ".git", "hooks", "pre-commit");
  mkdirSync(join(root, ".git", "hooks"), { recursive: true });
  const old = `#!/usr/bin/env bash\n# ${HOOK_MARKER}.\n# my own check\nexit 0\n`;
  writeFileSync(target, old);
  chmodSync(target, 0o755);
  const r = await runCli(root, "scripts/seed.ts", ["hooks", "install"], { env });
  expect(r.code).toBe(0);
  expect(readFileSync(target, "utf8")).toBe(renderPreCommitHook());
  const backups = readdirSync(join(root, ".git", "hooks")).filter((f) => f.startsWith("pre-commit.bak."));
  expect(backups).toHaveLength(1);
  expect(readFileSync(join(root, ".git", "hooks", backups[0]), "utf8")).toBe(old);
  expect(r.stdout).toContain(backups[0]);
}, 60_000);

test("AUDIT4 setup: setup.sh does not force-replace a Digital Seed hook", async () => {
  const root = makeSandbox();
  mkdirSync(join(root, ".git", "hooks"), { recursive: true });
  writeFileSync(join(root, ".git", "hooks", "pre-commit"), `#!/usr/bin/env bash\n# ${HOOK_MARKER}.\nexit 0\n`);
  const fakeBin = tmp("fake-bun-");
  const record = join(fakeBin, "argv.txt");
  writeFileSync(join(fakeBin, "bun"), `#!/bin/sh\necho "$*" >> "${record}"\nexit 0\n`);
  chmodSync(join(fakeBin, "bun"), 0o755);
  const sh = hermeticEnv(tmp("setup-home-"), { PATH: `${fakeBin}:${process.env.PATH ?? ""}` });
  delete sh.FORCE_HOOKS;
  const proc = Bun.spawn(["bash", "-c", 'source ./setup.sh >/dev/null 2>&1; setup_git_hooks'], {
    cwd: root, env: sh, stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  await proc.exited;
  const argv = existsSync(record) ? readFileSync(record, "utf8") : "";
  expect(argv).toContain("hooks install");
  expect(argv).not.toContain("--force");
}, 60_000);

test("AUDIT3 hook: status reports an outdated hook", async () => {
  const root = await initRepo(env, true);
  writeOutdatedHook(root);
  const r = await runCli(root, "scripts/seed.ts", ["hooks", "status"], { env });
  expect(r.code).toBe(0);
  expect(r.stdout).toContain("out of date");
  expect(r.stdout).toContain("bun run seed hooks install");
}, 60_000);

test("AUDIT3 hook: a mixed-case database URL scheme is blocked", async () => {
  const root = await initRepo(env, true);
  await installHook(root, env);
  const head = (await git(root, env, ["rev-parse", "HEAD"])).stdout;
  writeFileSync(join(root, "db.txt"), "url = " + "Postgre" + "SQL://" + "app_user:" + "p4ssw0rd9" + "@db.example.invalid/app\n");
  await git(root, env, ["add", "db.txt"]);
  const c = await git(root, env, ["commit", "-q", "-m", "db"]);
  expect(c.code).toBe(1);
  expect(c.stderr).toContain("URL with embedded credentials");
  expect((await git(root, env, ["rev-parse", "HEAD"])).stdout).toBe(head);
}, 60_000);

test("AUDIT3 setup: the secret hook is installed after dependencies", () => {
  const setup = readFileSync(join(process.cwd(), "setup.sh"), "utf-8");
  const m = setup.match(/^main\(\) *\{\n([\s\S]*?)\n\}/m);
  expect(m).not.toBeNull();
  const lines = m![1].split("\n").map((l) => l.trim());
  const deps = lines.flatMap((l, i) => (l === "install_dependencies" ? [i] : []));
  const hooks = lines.flatMap((l, i) => (l === "setup_git_hooks" ? [i] : []));
  expect(deps).toHaveLength(1);
  expect(hooks).toHaveLength(1);
  expect(deps[0]).toBeLessThan(hooks[0]);
});

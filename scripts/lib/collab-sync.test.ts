import { test, expect, afterAll } from "bun:test";
import { mkdirSync, writeFileSync, readFileSync, mkdtempSync, rmSync, chmodSync, realpathSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { safeExec } from "./safe-exec.ts";
import { runCollabSync, stripCredentials } from "./collab-sync.ts";
import { cleanupSandboxes, hermeticEnv } from "./test-sandbox.ts";

const created: string[] = [];
afterAll(() => { cleanupSandboxes(); for (const d of created) rmSync(d, { recursive: true, force: true }); });

test("stripCredentials removes user:password", () => {
  const credUrl = "https://u" + ":p" + "@example.com/a.git";
  expect(stripCredentials(credUrl)).toBe("https://example.com/a.git");
  expect(stripCredentials("/tmp/x.git")).toBe("/tmp/x.git");
});

test("interactive consent: no exits 1 without committing, yes publishes", async () => {
  const base = mkdtempSync(join(tmpdir(), "collab-sync-"));
  created.push(base);
  const env = hermeticEnv(base, {
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid",
  });
  // A `bun` that only records its argv, first on PATH, so the index step never runs for real.
  const stubDir = join(base, "stub");
  const stubLog = join(base, "argv.log");
  mkdirSync(stubDir);
  writeFileSync(join(stubDir, "bun"), `#!/bin/sh\necho "$@" >> '${stubLog}'\nexit 0\n`);
  chmodSync(join(stubDir, "bun"), 0o755);
  const childEnv = { ...env, PATH: `${stubDir}:${env.PATH ?? ""}` };
  // Bun's spawn ignores changes made to process.env at run time, so the function under test runs in a
  // child process started with the stubbed environment; its prompt answers are injected as dependencies.
  const driver = join(base, "driver.ts");
  writeFileSync(driver, [
    `import { runCollabSync } from ${JSON.stringify(join(import.meta.dir, "collab-sync.ts"))};`,
    "const answers: string[] = JSON.parse(process.argv[2]);",
    "const sink = () => {};",
    "process.exit(await runCollabSync(process.cwd(), [], { isTTY: true, readLine: async () => answers.shift()!, out: sink, err: sink }));",
  ].join("\n"));
  const runDriver = (root: string, answers: string[]) =>
    Bun.spawnSync([process.execPath, driver, JSON.stringify(answers)], { cwd: root, env: childEnv, stdin: "ignore", stdout: "pipe", stderr: "pipe" }).exitCode;

  const g = (cwd: string, ...a: string[]) => safeExec("env", ["-i", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), "git", ...a], { cwd });
  const root = join(base, "work"), remote = join(base, "remote.git");
  mkdirSync(join(root, "collab"), { recursive: true });
  mkdirSync(remote);
  g(remote, "init", "-q", "--bare");
  g(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, "collab/a.md"), "a\n");
  g(root, "add", "-A"); g(root, "commit", "-q", "-m", "base");
  g(root, "remote", "add", "origin", remote);
  g(root, "push", "-q", "-u", "origin", "HEAD");
  writeFileSync(join(root, "collab/b.md"), "b\n");
  const before = g(root, "rev-parse", "HEAD").stdout;
  expect(runDriver(root, ["no"])).toBe(1);
  expect(g(root, "rev-parse", "HEAD").stdout).toBe(before);
  expect(g(root, "diff", "--cached", "--name-only").stdout.trim()).toBe("");
  expect(runDriver(root, ["yes"])).toBe(0);
  expect(g(remote, "ls-tree", "-r", "--name-only", "main").stdout).toContain("collab/b.md");
  // positive control: the index step was reached, and it was the stub
  expect(readFileSync(stubLog, "utf8")).toContain(`run embed --path ${join(realpathSync(root), "collab")} --silent`);
}, 60000);

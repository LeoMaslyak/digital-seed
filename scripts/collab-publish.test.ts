import { describe, test, expect, afterAll } from "bun:test";
import { mkdirSync, writeFileSync, readFileSync, mkdtempSync, existsSync, chmodSync, realpathSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { makeSandbox, hermeticEnv, runCli, cleanupSandboxes } from "./lib/test-sandbox.ts";
import { safeExec } from "./lib/safe-exec.ts";

const stubDirs: string[] = [];
afterAll(() => { cleanupSandboxes(); for (const d of stubDirs) rmSync(d, { recursive: true, force: true }); });

/** A dir with an executable `bun` that only records its argv, so a sync never runs the real index step. */
function makeStub(): { dir: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), "collab-stub-"));
  stubDirs.push(dir);
  const log = join(dir, "argv.log");
  writeFileSync(join(dir, "bun"), `#!/bin/sh\necho "$@" >> '${log}'\nexit 0\n`);
  chmodSync(join(dir, "bun"), 0o755);
  return { dir, log };
}

/** Run `collab sync` through this process's own bun, with only the children seeing the stub first on PATH. */
async function runSync(root: string, args: string[], env: Record<string, string>, stub = makeStub()) {
  const proc = Bun.spawn([process.execPath, "run", join(root, "scripts/collab.ts"), "sync", ...args], {
    cwd: root,
    env: { ...env, PATH: `${stub.dir}:${env.PATH ?? ""}` },
    stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  return { code, stdout, stderr, stub };
}

function gitEnv(home: string): Record<string, string> {
  return hermeticEnv(home, {
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid",
  });
}
function git(root: string, env: Record<string, string>, ...argv: string[]) {
  // children start with the runner's environment; `env -i` gives them exactly the hermetic one
  return safeExec("env", ["-i", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), "git", ...argv], { cwd: root });
}
function put(root: string, rel: string, body = "x\n") {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), body);
}

function repoWithRemote() {
  const root = makeSandbox();
  const home = mkdtempSync(join(tmpdir(), "collab-home-"));
  const env = gitEnv(home);
  const remote = join(mkdtempSync(join(tmpdir(), "collab-remote-")), "remote.git");
  git(root, env, "init", "-q", "-b", "main");
  git(root, env, "init", "-q", "--bare", "-b", "main", remote);
  git(root, env, "add", "-A");
  git(root, env, "commit", "-q", "-m", "base");
  git(root, env, "remote", "add", "origin", remote);
  expect(git(root, env, "push", "-q", "-u", "origin", "HEAD").exitCode).toBe(0);
  return { root, env, remote };
}
const head = (dir: string, env: Record<string, string>, ref = "HEAD") => git(dir, env, "rev-parse", ref).stdout.trim();

describe("collab ignore rules (P1)", () => {
  test("nested secrets ignored, shared content trackable", () => {
    const root = makeSandbox();
    const env = gitEnv(mkdtempSync(join(tmpdir(), "collab-home-")));
    git(root, env, "init", "-q");
    const ignored = ["collab/.env", "collab/sub/.env.local", "collab/data/x.json", "collab/logs/x.log",
      "collab/projects/p/data/y.json", "collab/node_modules/z.js"];
    const tracked = ["collab/README.md", "collab/projects/p/notes.md"];
    for (const f of [...ignored, ...tracked]) put(root, f);
    for (const f of ignored) expect([f, git(root, env, "check-ignore", "-q", f).exitCode]).toEqual([f, 0]);
    for (const f of tracked) expect([f, git(root, env, "check-ignore", "-q", f).exitCode]).toEqual([f, 1]);
  });
});

describe("collab sync consent (P2-P4)", () => {
  test("refuses without a terminal or flag; wrong URL refused; right URL publishes and is remembered", async () => {
    const { root, env, remote } = repoWithRemote();
    const remoteHead = head(remote, env);
    const localHead = head(root, env);
    put(root, "collab/projects/p/new.md", "one\n");

    const r2 = await runSync(root, [], env);
    expect(r2.code).toBe(2);
    expect(r2.stdout + r2.stderr).toContain(remote);
    expect(head(remote, env)).toBe(remoteHead);
    expect(head(root, env)).toBe(localHead);
    expect(git(root, env, "diff", "--cached", "--name-only").stdout.trim()).toBe("");

    const r3 = await runSync(root, ["--confirm-remote", "/wrong/url"], env);
    expect(r3.code).toBe(2);
    expect(head(remote, env)).toBe(remoteHead);
    expect(git(root, env, "diff", "--cached", "--name-only").stdout.trim()).toBe("");

    const r4 = await runSync(root, ["--confirm-remote", remote], env);
    expect(r4.code).toBe(0);
    // positive control: the index step was reached, and it was the stub, not the real indexer
    expect(readFileSync(r4.stub.log, "utf8")).toContain(`run embed --path ${join(realpathSync(root), "collab")} --silent`);
    expect(git(remote, env, "ls-tree", "-r", "--name-only", "main").stdout).toContain("collab/projects/p/new.md");
    const rec = JSON.parse(readFileSync(join(root, "data/collab-sync-remotes.json"), "utf8"));
    expect(Object.keys(rec.confirmed)).toContain(remote);

    put(root, "collab/projects/p/new.md", "two\n");
    const before = head(remote, env);
    const r5 = await runSync(root, [], env);
    expect(r5.code).toBe(0);
    expect(head(remote, env)).not.toBe(before);
  }, 60000);
});

describe("user/README.md (P6)", () => {
  test("claims match what git tracks", () => {
    const root = makeSandbox();
    const env = gitEnv(mkdtempSync(join(tmpdir(), "collab-home-")));
    git(root, env, "init", "-q");
    const ignoredExit = (rel: string) => git(root, env, "check-ignore", "-q", rel).exitCode;
    // controls: the ignore rules distinguish an ignored personal file from the tracked README
    expect(ignoredExit("user/USER.md")).toBe(0);
    expect(ignoredExit("user/README.md")).toBe(1);

    const text = readFileSync(join(root, "user/README.md"), "utf8");
    const files = ["USER.md", "COMPASS.md", "GOALS.md", "DOMAINS.md", "PREFERENCES.md", "ANTI-GOALS.md", "MEMORY.md"];
    let checked = 0;
    for (const f of files) {
      const rows = text.split("\n").filter((l) => l.startsWith("|") && l.includes("`" + f + "`"));
      // every expected statement is present, and it says ignored, not tracked
      expect([f, rows.length]).toEqual([f, 1]);
      expect([f, /\*\*ignored\*\*/.test(rows[0]) && !/not ignored|untracked|\*\*tracked\*\*/i.test(rows[0])]).toEqual([f, true]);
      const p = join("user", f);
      put(root, p);
      expect([p, ignoredExit(p)]).toEqual([p, 0]);
      checked++;
    }
    expect(checked).toBe(files.length);
    expect(checked).toBeGreaterThan(0);
    expect(text).toContain("Only this `README.md` is tracked");
    expect(existsSync(join(root, "user/README.md"))).toBe(true);
    expect(ignoredExit("user/README.md")).toBe(1);
  });
});

describe("seed start hook hint (P7)", () => {
  test("suggests the secret hook when none is installed", async () => {
    const root = makeSandbox();
    const home = mkdtempSync(join(tmpdir(), "collab-home-"));
    const r = await runCli(root, "scripts/seed.ts", ["start", "--plain"], { env: gitEnv(home) });
    expect(r.stdout).toContain("seed hooks install");
  }, 60000);
});

describe("collab sync remote identity", () => {
  test("AUDIT2 collab: a remote URL named like an object property is not pre-confirmed", async () => {
    const root = makeSandbox();
    const env = gitEnv(mkdtempSync(join(tmpdir(), "collab-home-")));
    git(root, env, "init", "-q", "-b", "main");
    git(root, env, "init", "-q", "--bare", "-b", "main", join(root, "constructor"));
    git(root, env, "add", "-A");
    git(root, env, "commit", "-q", "-m", "base");
    git(root, env, "remote", "add", "origin", "constructor");
    const bare = join(root, "constructor");
    expect(git(root, env, "push", "-q", "-u", "origin", "HEAD").exitCode).toBe(0);
    const remoteHead = head(bare, env);
    const localHead = head(root, env);
    expect(existsSync(join(root, "data/collab-sync-remotes.json"))).toBe(false);
    put(root, "collab/projects/p/new.md", "one\n");

    const r = await runSync(root, [], env);
    expect(r.code).toBe(2);
    expect(head(bare, env)).toBe(remoteHead);
    expect(head(root, env)).toBe(localHead);
  }, 60000);

  test("AUDIT2 collab: a remote with two push URLs is refused", async () => {
    const { root, env, remote } = repoWithRemote();
    const second = join(mkdtempSync(join(tmpdir(), "collab-remote2-")), "second.git");
    git(root, env, "init", "-q", "--bare", "-b", "main", second);
    expect(git(root, env, "remote", "set-url", "--add", "--push", "origin", remote).exitCode).toBe(0);
    expect(git(root, env, "remote", "set-url", "--add", "--push", "origin", second).exitCode).toBe(0);
    const headA = head(remote, env);
    const headB = head(second, env, "HEAD");
    const localHead = head(root, env);
    put(root, "collab/projects/p/new.md", "one\n");

    const r = await runSync(root, ["--confirm-remote", remote], env);
    expect(r.code).toBe(2);
    expect(head(remote, env)).toBe(headA);
    expect(head(second, env, "HEAD")).toBe(headB);
    expect(head(root, env)).toBe(localHead);
    expect(git(root, env, "diff", "--cached", "--name-only").stdout.trim()).toBe("");
  }, 60000);
});

// top level: the AUDIT3 tests are matched by their exact names
test("AUDIT3 collab: a file staged outside collab/ is not published", async () => {
  const { root, env, remote } = repoWithRemote();
  put(root, "collab/projects/p/new.md", "one\n");
  put(root, "outside.txt", "not for the remote\n");
  expect(git(root, env, "add", "-f", "outside.txt").exitCode).toBe(0);

  // the push carries only collab/; the pull afterwards stops because something else is staged
  const r = await runSync(root, ["--confirm-remote", remote], env);
  expect(r.code).toBe(1);
  expect(r.stdout + r.stderr).toContain("Pushed local changes");
  const tree = git(remote, env, "ls-tree", "-r", "--name-only", "main").stdout.split("\n");
  expect(tree.includes("collab/projects/p/new.md")).toBe(true);
  expect(tree.includes("outside.txt")).toBe(false);
  expect(git(root, env, "diff", "--cached", "--name-only").stdout.trim()).toBe("outside.txt");
}, 60000);

test("AUDIT3 collab: consent lists earlier unpushed commits", async () => {
  const { root, env, remote } = repoWithRemote();
  put(root, "notes-outside.txt", "local\n");
  expect(git(root, env, "add", "-f", "notes-outside.txt").exitCode).toBe(0);
  expect(git(root, env, "commit", "-q", "-m", "local-only-commit").exitCode).toBe(0);
  put(root, "collab/projects/p/new.md", "one\n");
  const remoteHead = head(remote, env);
  const localHead = head(root, env);

  const r = await runSync(root, [], env);
  expect(r.code).toBe(2);
  expect(r.stdout + r.stderr).toContain("local-only-commit");
  expect(r.stdout + r.stderr).toContain("Earlier local commits not yet on this remote");
  expect(head(remote, env)).toBe(remoteHead);
  expect(head(root, env)).toBe(localHead);
}, 60000);

test("AUDIT3 collab: an empty push URL is refused even with an empty --confirm-remote", async () => {
  const { root, env, remote } = repoWithRemote();
  expect(git(root, env, "config", "remote.origin.pushurl", "").exitCode).toBe(0);
  // newer git treats an empty pushurl as a reset of the list, so the push URL falls back to the fetch URL
  const pushUrls = git(root, env, "remote", "get-url", "--push", "--all", "origin").stdout;
  const listed = pushUrls.replace(/\n$/, "");
  const emptyEntry = listed === "" || listed.split("\n").includes("");
  put(root, "collab/projects/p/new.md", "one\n");
  const localHead = head(root, env);
  const remoteHead = head(remote, env);
  const staged = git(root, env, "diff", "--cached", "--name-only").stdout;

  const r = await runSync(root, ["--confirm-remote="], env);
  expect(r.code).toBe(2);
  if (emptyEntry) {
    expect(r.stderr).toContain("no usable push URL");
    expect(r.stdout + r.stderr).toContain("Nothing was committed or pushed.");
  } else {
    expect(pushUrls).toBe(remote + "\n");
    expect(r.stderr).toContain("--confirm-remote needs the push URL");
  }
  expect(head(root, env)).toBe(localHead);
  expect(head(remote, env)).toBe(remoteHead);
  expect(git(root, env, "diff", "--cached", "--name-only").stdout).toBe(staged);
}, 60000);

test("AUDIT3 collab: an empty --confirm-remote is refused before anything is staged", async () => {
  const ok = repoWithRemote();
  put(ok.root, "collab/projects/p/new.md", "one\n");
  const okHead = head(ok.root, ok.env);
  const r = await runSync(ok.root, ["--confirm-remote="], ok.env);
  expect(r.code).toBe(2);
  expect(r.stderr).toContain("--confirm-remote needs the push URL");
  expect(head(ok.root, ok.env)).toBe(okHead);
  expect(git(ok.root, ok.env, "diff", "--cached", "--name-only").stdout.trim()).toBe("");
}, 60000);

test("AUDIT4 collab: a push URL that differs from the fetch URL gets a notice instead of a commit list", async () => {
  const { root, env } = repoWithRemote();
  // fetch URL: the repository that holds HEAD; push URL: an empty second repository
  const other = join(mkdtempSync(join(tmpdir(), "collab-remote2-")), "other.git");
  expect(git(root, env, "init", "-q", "--bare", "-b", "main", other).exitCode).toBe(0);
  expect(git(root, env, "config", "remote.origin.pushurl", other).exitCode).toBe(0);
  put(root, "notes-outside.txt", "local\n");
  expect(git(root, env, "add", "-f", "notes-outside.txt").exitCode).toBe(0);
  expect(git(root, env, "commit", "-q", "-m", "local-only-commit").exitCode).toBe(0);
  put(root, "collab/projects/p/new.md", "one\n");
  const localHead = head(root, env);

  const r = await runSync(root, [], env);
  expect(r.code).toBe(2);
  expect(r.stdout + r.stderr).toContain("cannot be listed");
  expect(r.stdout + r.stderr).not.toContain("Earlier local commits");
  expect(head(root, env)).toBe(localHead);
  expect(git(root, env, "diff", "--cached", "--name-only").stdout.trim()).toBe("");
}, 60000);

test("AUDIT4 collab: an empty --confirm-remote is refused for a confirmed remote", async () => {
  const { root, env, remote } = repoWithRemote();
  put(root, "collab/projects/p/one.md", "one\n");
  expect((await runSync(root, ["--confirm-remote", remote], env)).code).toBe(0);
  put(root, "collab/projects/p/two.md", "two\n");
  const remoteHead = head(remote, env);
  const localHead = head(root, env);

  const r = await runSync(root, ["--confirm-remote="], env);
  expect(r.code).toBe(2);
  expect(r.stderr).toContain("--confirm-remote needs the push URL");
  expect(head(root, env)).toBe(localHead);
  expect(head(remote, env)).toBe(remoteHead);
}, 60000);

test("AUDIT4 collab: an empty extra push URL is refused", async () => {
  const { root, env, remote } = repoWithRemote();
  expect(git(root, env, "config", "--add", "remote.origin.pushurl", "").exitCode).toBe(0);
  expect(git(root, env, "config", "--add", "remote.origin.pushurl", remote).exitCode).toBe(0);
  // newer git treats an empty pushurl as a reset of the list, so only the later URL remains
  const pushUrls = git(root, env, "remote", "get-url", "--push", "--all", "origin").stdout;
  const emptyEntry = pushUrls.split("\n").slice(0, -1).includes("");
  put(root, "collab/projects/p/new.md", "one\n");
  const localHead = head(root, env);
  const remoteHead = head(remote, env);
  const staged = git(root, env, "diff", "--cached", "--name-only").stdout;

  const r = await runSync(root, ["--confirm-remote", remote], env);
  if (emptyEntry) {
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("push URLs");
    expect(head(root, env)).toBe(localHead);
    expect(head(remote, env)).toBe(remoteHead);
    expect(git(root, env, "diff", "--cached", "--name-only").stdout).toBe(staged);
  } else {
    // git itself pushes only to the bare repository, so following git is correct
    expect(pushUrls).toBe(remote + "\n");
    expect(r.code).toBe(0);
    expect(git(remote, env, "ls-tree", "-r", "--name-only", "main").stdout).toContain("collab/projects/p/new.md");
  }
}, 60000);

test("AUDIT6 collab: a blank push URL is refused on every git version", async () => {
  const { root, env, remote } = repoWithRemote();
  // a whitespace-only value is kept by every git version, unlike an empty one
  expect(git(root, env, "config", "remote.origin.pushurl", " ").exitCode).toBe(0);
  expect(git(root, env, "remote", "get-url", "--push", "--all", "origin").stdout).toBe(" \n");
  put(root, "collab/projects/p/new.md", "one\n");
  const localHead = head(root, env);
  const remoteHead = head(remote, env);
  const staged = git(root, env, "diff", "--cached", "--name-only").stdout;
  const fetchUrl = git(root, env, "remote", "get-url", "origin").stdout.trim();

  const r = await runSync(root, ["--confirm-remote", fetchUrl], env);
  expect(r.code).toBe(2);
  expect(r.stderr).toContain("no usable push URL");
  expect(r.stdout + r.stderr).toContain("Nothing was committed or pushed.");
  expect(head(root, env)).toBe(localHead);
  expect(head(remote, env)).toBe(remoteHead);
  expect(git(root, env, "diff", "--cached", "--name-only").stdout).toBe(staged);
}, 60000);

test("AUDIT6 collab: a blank extra push URL is refused and shown as empty", async () => {
  const { root, env, remote } = repoWithRemote();
  expect(git(root, env, "config", "--add", "remote.origin.pushurl", " ").exitCode).toBe(0);
  expect(git(root, env, "config", "--add", "remote.origin.pushurl", remote).exitCode).toBe(0);
  put(root, "collab/projects/p/new.md", "one\n");
  const localHead = head(root, env);
  const remoteHead = head(remote, env);
  const staged = git(root, env, "diff", "--cached", "--name-only").stdout;

  const r = await runSync(root, ["--confirm-remote", remote], env);
  expect(r.code).toBe(2);
  expect(r.stderr).toContain("push URLs");
  expect(r.stderr).toContain("(empty)");
  expect(head(root, env)).toBe(localHead);
  expect(head(remote, env)).toBe(remoteHead);
  expect(git(root, env, "diff", "--cached", "--name-only").stdout).toBe(staged);
}, 60000);

test("AUDIT4 collab: a pull that cannot apply cleanly never reports success", async () => {
  const { root, env, remote } = repoWithRemote();
  put(root, "collab/projects/p/one.md", "one\n");
  expect((await runSync(root, ["--confirm-remote", remote], env)).code).toBe(0);
  // the local branch pushes to a branch of its own name but tracks main, so the push is accepted
  // even after main has moved, and the pull then has to bring main's new commit in
  expect(git(root, env, "checkout", "-q", "-b", "work").exitCode).toBe(0);
  expect(git(root, env, "branch", "-q", "-u", "origin/main").exitCode).toBe(0);

  const clone = join(mkdtempSync(join(tmpdir(), "collab-clone-")), "c");
  expect(git(root, env, "clone", "-q", remote, clone).exitCode).toBe(0);
  put(clone, "README.md", "remote edit\n");
  expect(git(clone, env, "commit", "-q", "-am", "remote change").exitCode).toBe(0);
  expect(git(clone, env, "push", "-q", "origin", "HEAD:main").exitCode).toBe(0);

  put(root, "README.md", "my own edit\n");
  put(root, "collab/projects/p/two.md", "two\n");
  const r = await runSync(root, [], env);
  expect(r.code).not.toBe(0);
  expect(r.stdout + r.stderr).not.toContain("Collab synced");
  const mine = readFileSync(join(root, "README.md"), "utf8");
  expect(mine).toBe("my own edit\n");
  expect(mine).not.toContain("<<<<<<<");
}, 60000);

test("AUDIT5 collab: the pull never autostashes, even with rebase.autoStash set", async () => {
  const { root, env, remote } = repoWithRemote();
  put(root, "collab/projects/p/one.md", "one\n");
  expect((await runSync(root, ["--confirm-remote", remote], env)).code).toBe(0);
  // the local branch pushes to a branch of its own name but tracks main, so the push is accepted
  // even after main has moved, and the pull then has to bring main's new commit in
  expect(git(root, env, "checkout", "-q", "-b", "work").exitCode).toBe(0);
  expect(git(root, env, "branch", "-q", "-u", "origin/main").exitCode).toBe(0);

  const clone = join(mkdtempSync(join(tmpdir(), "collab-clone-")), "c");
  expect(git(root, env, "clone", "-q", remote, clone).exitCode).toBe(0);
  put(clone, "README.md", "remote edit\n");
  expect(git(clone, env, "commit", "-q", "-am", "remote change").exitCode).toBe(0);
  expect(git(clone, env, "push", "-q", "origin", "HEAD:main").exitCode).toBe(0);

  expect(git(root, env, "config", "rebase.autoStash", "true").exitCode).toBe(0);
  put(root, "README.md", "my own edit\n");
  put(root, "collab/projects/p/two.md", "two\n");
  const r = await runSync(root, [], env);
  expect(r.code).not.toBe(0);
  expect(r.stdout + r.stderr).not.toContain("Collab synced");
  const mine = readFileSync(join(root, "README.md"), "utf8");
  expect(mine).toBe("my own edit\n");
  expect(mine).not.toContain("<<<<<<<");
}, 60000);

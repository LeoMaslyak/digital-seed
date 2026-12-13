import { describe, test, expect, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, symlinkSync, chmodSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { safeExec } from "./lib/safe-exec.ts";
import { makeSandbox, hermeticEnv, runCli, cleanupSandboxes } from "./lib/test-sandbox.ts";

const temps: string[] = [];
function temp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
}
afterAll(() => {
  cleanupSandboxes();
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// children start with the runner's environment, so tar runs under `env -i` with the hermetic one
function cleanExec(cmd: string, argv: string[]) {
  return safeExec("env", ["-i", ...Object.entries(hermeticEnv(temp("imp-home-"))).map(([k, v]) => `${k}=${v}`), cmd, ...argv]);
}

function put(root: string, rel: string, content: string) {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), content);
}

/** Build an archive from a staging dir; extra tar args allowed. */
function buildArchive(files: Record<string, string>, extra: string[] = [], members?: string[]): string {
  const stage = temp("imp-stage-");
  for (const [rel, c] of Object.entries(files)) put(stage, rel, c);
  const out = join(temp("imp-out-"), "a.tar.gz");
  const r = cleanExec("tar", ["-czf", out, "-C", stage, ...extra, ...(members ?? ["."])]);
  expect(r.exitCode).toBe(0);
  return out;
}

const standard = {
  "user/USER.md": "IMPORTED",
  "user/NEWFILE.md": "new",
  "scripts/seed.ts": "// replaced",
  "mcp/servers.json": "{}",
};

function prep() {
  const root = makeSandbox();
  put(root, "user/USER.md", "MINE");
  const before = {
    seed: readFileSync(join(root, "scripts/seed.ts"), "utf-8"),
    mcp: existsSync(join(root, "mcp/servers.json")) ? readFileSync(join(root, "mcp/servers.json"), "utf-8") : null,
  };
  return { root, before };
}

const baks = (root: string) => readdirSync(join(root, "user")).filter((f) => f.startsWith("USER.md.bak."));

/** Does the host tar produce an archive whose first member starts with "../"? Decided once, at load. */
function hostTarBuildsDotDotMember(): boolean {
  const dir = mkdtempSync(join(tmpdir(), "imp-probe-"));
  try {
    mkdirSync(join(dir, "inner"));
    writeFileSync(join(dir, "escape.txt"), "x");
    const out = join(dir, "e.tar.gz");
    if (cleanExec("tar", ["-czPf", out, "-C", join(dir, "inner"), "../escape.txt"]).exitCode !== 0) return false;
    return cleanExec("tar", ["-tzf", out]).stdout.startsWith("../");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const canBuildDotDot = hostTarBuildsDotDotMember();
const runsAsRoot = process.getuid?.() === 0; // root ignores directory modes

describe("import safe extraction", () => {
  test("I1: differing user file without consent exits 2 and writes nothing", async () => {
    const { root, before } = prep();
    const a = buildArchive(standard);
    const r = await runCli(root, "scripts/import.ts", [a]);
    expect(r.code).toBe(2);
    expect(readFileSync(join(root, "scripts/seed.ts"), "utf-8")).toBe(before.seed);
    if (before.mcp !== null) expect(readFileSync(join(root, "mcp/servers.json"), "utf-8")).toBe(before.mcp);
    expect(readFileSync(join(root, "user/USER.md"), "utf-8")).toBe("MINE");
    expect(existsSync(join(root, "user/NEWFILE.md"))).toBe(false);
  }, 60000);

  test("I2: --overwrite backs up, writes only user/, lists the rest", async () => {
    const { root, before } = prep();
    const a = buildArchive(standard);
    const r = await runCli(root, "scripts/import.ts", [a, "--overwrite"]);
    expect(r.code).toBe(0);
    expect(readFileSync(join(root, "user/USER.md"), "utf-8")).toBe("IMPORTED");
    const b = baks(root);
    expect(b.length).toBe(1);
    expect(readFileSync(join(root, "user", b[0]), "utf-8")).toBe("MINE");
    expect(existsSync(join(root, "user/NEWFILE.md"))).toBe(true);
    expect(readFileSync(join(root, "scripts/seed.ts"), "utf-8")).toBe(before.seed);
    if (before.mcp !== null) expect(readFileSync(join(root, "mcp/servers.json"), "utf-8")).toBe(before.mcp);
    expect(r.stdout).toContain(b[0]);
    expect(r.stdout).toContain("Not imported (outside user/)");
    expect(r.stdout).toContain("scripts/seed.ts");
    expect(r.stdout).toContain("mcp/servers.json");
  }, 60000);

  test("I3: symlink entry is refused", async () => {
    const { root } = prep();
    const stage = temp("imp-stage-");
    put(stage, "user/USER.md", "IMPORTED");
    symlinkSync("/etc/hostname", join(stage, "user/link"));
    const out = join(temp("imp-out-"), "l.tar.gz");
    expect(cleanExec("tar", ["-czf", out, "-C", stage, "."]).exitCode).toBe(0);
    const r = await runCli(root, "scripts/import.ts", [out, "--overwrite"]);
    expect(r.code).toBe(1);
    expect(existsSync(join(root, "user/link"))).toBe(false);
    expect(readFileSync(join(root, "user/USER.md"), "utf-8")).toBe("MINE");
  }, 60000);

  test.skipIf(!canBuildDotDot)("I4: member with .. is refused", async () => {
    const { root } = prep();
    const outer = temp("imp-outer-");
    const inner = join(outer, "inner");
    mkdirSync(inner);
    put(outer, "escape.txt", "x");
    const out = join(temp("imp-out-"), "e.tar.gz");
    expect(cleanExec("tar", ["-czPf", out, "-C", inner, "../escape.txt"]).exitCode).toBe(0);
    const sibling = join(root, "..", "escape.txt");
    const r = await runCli(root, "scripts/import.ts", [out, "--overwrite"]);
    expect(r.code).toBe(1);
    expect(existsSync(sibling)).toBe(false);
    expect(readFileSync(join(root, "user/USER.md"), "utf-8")).toBe("MINE");
  }, 60000);
});

// top level: the AUDIT3 test is matched by its exact name
test("AUDIT3 import: an existing backup name is never overwritten", async () => {
  const { root } = prep();
  // import.ts stamps local time; the child runs with TZ=UTC so the stamp is the UTC wall clock whatever the host zone
  const stampOf = (d: Date) => d.toISOString().replace(/\.\d+Z$/, "").replace(/[-:T]/g, "");
  const now = Date.now();
  const sentinels: Record<string, string> = {};
  for (let s = -2; s <= 60; s++) {
    const name = `USER.md.bak.${stampOf(new Date(now + s * 1000))}`;
    sentinels[name] = `SENTINEL-${s}`;
    put(root, `user/${name}`, sentinels[name]);
  }
  const a = buildArchive(standard);
  const r = await runCli(root, "scripts/import.ts", [a, "--overwrite"], { env: hermeticEnv(temp("imp-home-"), { TZ: "UTC" }) });
  expect(r.code).toBe(0);
  for (const [name, content] of Object.entries(sentinels)) {
    expect([name, readFileSync(join(root, "user", name), "utf-8")]).toEqual([name, content]);
  }
  const fresh = baks(root).filter((f) => !(f in sentinels));
  expect(fresh.length).toBe(1);
  // every plausible stamp is taken, so the new backup can only be a numbered one
  expect(fresh[0]).toMatch(/-\d+$/);
  expect(readFileSync(join(root, "user", fresh[0]), "utf-8")).toBe("MINE");
  expect(readFileSync(join(root, "user/USER.md"), "utf-8")).toBe("IMPORTED");
}, 60000);

test("AUDIT4 import: a backup never takes the name of a file the same import writes", async () => {
  const { root } = prep();
  // The order in which the import visits files is the file system's, so several differing files
  // are used: the clash happens for each file the archive's numbered member is written after.
  const files = ["USER.md", ...Array.from({ length: 10 }, (_, i) => `NOTES-${i}.md`)];
  for (const f of files.slice(1)) put(root, `user/${f}`, `MINE-${f}`);
  const stampOf = (d: Date) => d.toISOString().replace(/\.\d+Z$/, "").replace(/[-:T]/g, "");
  const now = Date.now();
  const sentinels: Record<string, string> = {};
  const members: Record<string, string> = {};
  for (const f of files) members[`user/${f}`] = `IMPORTED-${f}`;
  for (const f of files) {
    for (let s = -2; s <= 60; s++) {
      const stamp = stampOf(new Date(now + s * 1000));
      const name = `${f}.bak.${stamp}`;
      sentinels[name] = `SENTINEL-${f}-${s}`;
      put(root, `user/${name}`, sentinels[name]);
      // the archive carries the next candidate name for this stamp as a file of its own
      members[`user/${name}-1`] = `ARCHIVE-${f}-${stamp}`;
    }
  }
  const a = buildArchive(members);
  const r = await runCli(root, "scripts/import.ts", [a, "--overwrite"], { env: hermeticEnv(temp("imp-home-"), { TZ: "UTC" }) });
  expect(r.code).toBe(0);
  const present = readdirSync(join(root, "user"));
  for (const f of files) {
    const original = f === "USER.md" ? "MINE" : `MINE-${f}`;
    const kept = present.filter((n) => n.startsWith(`${f}.bak.`) && readFileSync(join(root, "user", n), "utf-8") === original);
    expect([f, kept.length]).toEqual([f, 1]);
  }
  for (const [name, content] of Object.entries(sentinels)) {
    expect([name, readFileSync(join(root, "user", name), "utf-8")]).toEqual([name, content]);
  }
  for (const [rel, content] of Object.entries(members)) {
    if (!rel.endsWith("-1")) continue;
    expect([rel, readFileSync(join(root, rel), "utf-8")]).toEqual([rel, content]);
  }
}, 60000);

/**
 * Import `members` over a user/ file `existing` (content MINE) and check that no backup takes a name that
 * aliases an archive member once letter case and Unicode normalization are folded away.
 */
async function backupAliasCase(existing: string, memberFor: (stamp: string) => string) {
  const { root } = prep();
  const fold = (p: string) => p.normalize("NFC").toLowerCase();
  put(root, `user/${existing}`, "MINE");
  const stampOf = (d: Date) => d.toISOString().replace(/\.\d+Z$/, "").replace(/[-:T]/g, "");
  const now = Date.now();
  const members: Record<string, string> = { [`user/${existing}`]: "IMPORTED" };
  for (let s = -2; s <= 60; s++) {
    const stamp = stampOf(new Date(now + s * 1000));
    members[`user/${memberFor(stamp)}`] = `ARCHIVE-${stamp}`;
  }
  const memberNames = Object.keys(members).map((m) => m.slice("user/".length));
  const a = buildArchive(members);
  const before = readdirSync(join(root, "user"));
  const r = await runCli(root, "scripts/import.ts", [a, "--overwrite"], { env: hermeticEnv(temp("imp-home-"), { TZ: "UTC" }) });
  expect(r.code).toBe(0);
  const present = readdirSync(join(root, "user"));
  const memberFolded = new Set(memberNames.map(fold));
  // exactly one backup of the file, not an archive member, keeps the original content
  const kept = present.filter((n) => fold(n).startsWith(`${fold(existing)}.bak.`) && !memberNames.includes(n) && readFileSync(join(root, "user", n), "utf-8") === "MINE");
  expect(kept.length).toBe(1);
  // every archive member holds its archive content
  for (const [rel, content] of Object.entries(members)) {
    expect([rel, readFileSync(join(root, rel), "utf-8")]).toEqual([rel, content]);
  }
  // no newly created name aliases an archive member
  const beforeFolded = new Set(before.map(fold));
  const created = present.filter((n) => !beforeFolded.has(fold(n)) && !memberNames.includes(n));
  const aliased = created.filter((n) => memberFolded.has(fold(n)));
  expect(aliased).toEqual([]);
}

test("AUDIT6 import: a backup never takes a name that differs only in letter case from a file the same import writes", async () => {
  await backupAliasCase("USER.md", (stamp) => `USER.md.BAK.${stamp}`);
}, 60000);

test("AUDIT6 import: a backup never takes a name that differs only in Unicode normalization from a file the same import writes", async () => {
  const nfc = "Notiz-\u00fc.md";
  expect(nfc.normalize("NFD")).not.toBe(nfc.normalize("NFC"));
  await backupAliasCase(nfc.normalize("NFC"), (stamp) => `${nfc}.bak.${stamp}`.normalize("NFD"));
}, 60000);

// On Linux this passes on the old code too (ext4 aliases nothing); its real run is macOS CI.
test("AUDIT7 import: names a macOS file system treats as equal to a backup never cost the original its only copy", async () => {
  const { root } = prep();
  put(root, "user/USER.md", "MINE");
  const stampOf = (d: Date) => d.toISOString().replace(/\.\d+Z$/, "").replace(/[-:T]/g, "");
  const now = Date.now();
  const members: Record<string, string> = { "user/USER.md": "IMPORTED" };
  for (let s = -2; s <= 60; s++) {
    const stamp = stampOf(new Date(now + s * 1000));
    members[`user/U\u017FER.md.bak.${stamp}`] = `LONG-S-${stamp}`;
    members[`user/U\u200CSER.md.bak.${stamp}`] = `ZWNJ-${stamp}`;
  }
  const a = buildArchive(members);
  const r = await runCli(root, "scripts/import.ts", [a, "--overwrite"], { env: hermeticEnv(temp("imp-home-"), { TZ: "UTC" }) });
  expect(r.code).toBe(0);
  for (const [rel, content] of Object.entries(members)) {
    if (rel === "user/USER.md") continue;
    expect([rel, readFileSync(join(root, rel), "utf-8")]).toEqual([rel, content]);
  }
  const u = join(root, "user");
  expect(readFileSync(join(u, "USER.md"), "utf-8")).toBe("IMPORTED");
  expect(readdirSync(u).filter((n) => readFileSync(join(u, n), "utf-8") === "MINE").length).toBe(1);
}, 60000);

describe("setup.sh asks before replacing edited context", () => {
  const sh = readFileSync(join(process.cwd(), "setup.sh"), "utf-8");
  const hasGuard = sh.includes("BASH_SOURCE");

  async function runBash(root: string, script: string, stdin: string) {
    const env = hermeticEnv(temp("imp-home-"));
    const proc = Bun.spawn(["bash", "-c", script], {
      cwd: root, env, stdin: new TextEncoder().encode(stdin), stdout: "pipe", stderr: "pipe",
    });
    const timer = setTimeout(() => proc.kill(), 60000);
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    const code = await proc.exited;
    clearTimeout(timer);
    return { code, stdout, stderr };
  }

  test("I6: answering no keeps both files", async () => {
    expect(hasGuard).toBe(true);
    const root = makeSandbox();
    put(root, "user/USER.md", "MINE-U");
    put(root, "user/GOALS.md", "MINE-G");
    const r = await runBash(root, "source ./setup.sh && create_user_context", "n\nn\n");
    expect(r.code).toBe(0);
    expect(readFileSync(join(root, "user/USER.md"), "utf-8")).toBe("MINE-U");
    expect(readFileSync(join(root, "user/GOALS.md"), "utf-8")).toBe("MINE-G");
    expect(readdirSync(join(root, "user")).filter((f) => f.includes(".bak"))).toEqual([]);
  }, 90000);

  // main() runs create_user_context under errexit, so the tests do the same: a failing read must stop the shell
  const asMain = "set -e\nsource ./setup.sh\ncreate_user_context\necho SEED-CONTINUED\nprint_finish";

  test("I7: answering yes rewrites, keeps a backup and names it at the end", async () => {
    expect(hasGuard).toBe(true);
    const root = makeSandbox();
    put(root, "user/USER.md", "MINE-U");
    put(root, "user/GOALS.md", "MINE-G");
    const stdin = "y\nNewName\nUTC\nA tester\ny\nwork\ngoal\nmiles\nvision\n";
    const r = await runBash(root, asMain, stdin);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("SEED-CONTINUED");
    expect(readFileSync(join(root, "user/USER.md"), "utf-8")).toContain("NewName");
    const b = baks(root);
    expect(b.length).toBe(1);
    expect(readFileSync(join(root, "user", b[0]), "utf-8")).toBe("MINE-U");
    expect(r.stdout).toContain("Your previous files were kept as");
    expect(r.stdout).toContain(b[0]);
  }, 90000);
  test.skipIf(runsAsRoot)("AUDIT2 setup: a backup that cannot be written stops the replacement", async () => {
    expect(hasGuard).toBe(true);
    const root = makeSandbox();
    put(root, "user/USER.md", "MINE-U");
    put(root, "user/GOALS.md", "MINE-G");
    // the other context files already exist, so the wizard has no reason to write into the read-only folder
    for (const f of ["MEMORY", "PREFERENCES", "COMPASS", "DOMAINS", "ANTI-GOALS"]) put(root, `user/${f}.md`, "kept");
    const dir = join(root, "user");
    chmodSync(dir, 0o555);
    try {
      // only the two replace questions are answered; both backups fail, so nothing else is read
      const r = await runBash(root, asMain, "y\ny\n");
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("SEED-CONTINUED");
      expect(readFileSync(join(root, "user/USER.md"), "utf-8")).toBe("MINE-U");
      expect(readFileSync(join(root, "user/GOALS.md"), "utf-8")).toBe("MINE-G");
      expect(r.stdout + r.stderr).not.toContain(".bak");
      expect(r.stdout + r.stderr).toContain("no backup could be written");
    } finally {
      chmodSync(dir, 0o755);
    }
  }, 90000);
});

import { test, expect, afterAll } from "bun:test";
import { existsSync, rmSync, readdirSync, readFileSync, statSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { makeSandbox, runCli, cleanupSandboxes } from "./lib/test-sandbox.ts";

afterAll(() => cleanupSandboxes());

const NAMES = ["USER", "GOALS", "MEMORY", "PREFERENCES", "COMPASS", "DOMAINS", "ANTI-GOALS"];
const allSeven = (root: string) => NAMES.every((n) => existsSync(join(root, "user", `${n}.md`)));

test("T1: seed start works in a clone path with a space and a non-ASCII character", async () => {
  const root = makeSandbox({ parentName: "my seed ü" });
  const r = await runCli(root, "scripts/seed.ts", ["start", "--plain"]);
  expect(r.stdout + r.stderr).not.toContain("already exist");
  expect(allSeven(root)).toBe(true);
  expect(r.code).toBe(0);
});

test("T2: seed onboard works in a clone path with a space and a non-ASCII character", async () => {
  const root = makeSandbox({ parentName: "my seed ü" });
  const r = await runCli(root, "scripts/seed.ts", ["onboard", "--plain"]);
  expect(allSeven(root)).toBe(true);
  expect(r.code).toBe(0);
});

test("T3: a missing template makes seed start fail loudly", async () => {
  const root = makeSandbox();
  rmSync(join(root, "docs/data-room/templates/USER.template.md"));
  const r = await runCli(root, "scripts/seed.ts", ["start", "--plain"]);
  const out = r.stdout + r.stderr;
  expect(r.code).not.toBe(0);
  expect(out).toContain("USER.md");
  expect(out).not.toContain("already exist");
});

test("T4: a second seed start says the files already exist", async () => {
  const root = makeSandbox();
  const first = await runCli(root, "scripts/seed.ts", ["start", "--plain"]);
  expect(first.code).toBe(0);
  const second = await runCli(root, "scripts/seed.ts", ["start", "--plain"]);
  expect(second.code).toBe(0);
  expect(second.stdout).toContain("already exist");
});

// Pattern built from parts so this file never matches itself.
const OLD_IDIOM = new RegExp("import\\.meta\\.url\\)" + "\\.pathname");

test("T5: no source file derives a path from the module URL via its escaped pathname", () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const hits: string[] = [];
  let scanned = 0;
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === ".git") continue;
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(ts|tsx|js|mjs)$/.test(name)) {
        scanned++;
        if (OLD_IDIOM.test(readFileSync(p, "utf-8"))) hits.push(p);
      }
    }
  };
  for (const d of ["scripts", "core", "mcp", "integrations", "packs"]) {
    const dir = join(repoRoot, d);
    if (existsSync(dir)) walk(dir);
  }
  // A scan that visited nothing proves nothing.
  expect(scanned).toBeGreaterThanOrEqual(20);
  expect(hits).toEqual([]);
});

test("T5 control: the matcher flags a line that uses the old idiom", () => {
  const line = "const here = dirname(new URL(" + "import.meta.url" + ")" + ".pathname);";
  expect(OLD_IDIOM.test(line)).toBe(true);
  expect(OLD_IDIOM.test("const here = dirname(fileURLToPath(import.meta.url));")).toBe(false);
});

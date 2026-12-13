import { describe, test, expect, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { safeExec } from "./lib/safe-exec.ts";
import { hermeticEnv } from "./lib/test-sandbox.ts";
import { runImport } from "./import.ts";

const temps: string[] = [];
function temp(p: string) { const d = mkdtempSync(join(tmpdir(), p)); temps.push(d); return d; }
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

// children start with the runner's environment, so tar runs under `env -i` with the hermetic one
function cleanExec(cmd: string, argv: string[]) {
  return safeExec("env", ["-i", ...Object.entries(hermeticEnv(temp("imp-home-"))).map(([k, v]) => `${k}=${v}`), cmd, ...argv]);
}

function setup() {
  const stage = temp("imp-stage-");
  mkdirSync(join(stage, "user"));
  writeFileSync(join(stage, "user/USER.md"), "IMPORTED");
  const archive = join(temp("imp-out-"), "a.tar.gz");
  expect(cleanExec("tar", ["-czf", archive, "-C", stage, "."]).exitCode).toBe(0);
  const root = temp("imp-root-");
  mkdirSync(join(root, "user"));
  writeFileSync(join(root, "user/USER.md"), "MINE");
  return { archive, root };
}

describe("runImport interactive path", () => {
  test("answer no writes nothing and returns 1", async () => {
    const { archive, root } = setup();
    const code = await runImport(archive, {}, { isTTY: true, root, readLine: async () => "no" });
    expect(code).toBe(1);
    expect(readFileSync(join(root, "user/USER.md"), "utf-8")).toBe("MINE");
    expect(readdirSync(join(root, "user"))).toEqual(["USER.md"]);
  });

  test("answer yes writes with a backup", async () => {
    const { archive, root } = setup();
    const code = await runImport(archive, {}, { isTTY: true, root, readLine: async () => "yes" });
    expect(code).toBe(0);
    expect(readFileSync(join(root, "user/USER.md"), "utf-8")).toBe("IMPORTED");
    const b = readdirSync(join(root, "user")).filter((f) => f.startsWith("USER.md.bak."));
    expect(b.length).toBe(1);
    expect(readFileSync(join(root, "user", b[0]), "utf-8")).toBe("MINE");
  });
});

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { cleanupSandboxes, hermeticEnv, makeSandbox, runCli } from "./lib/test-sandbox.ts";

const EGRESS_DOC = join(import.meta.dir, "..", "docs/what-leaves-your-machine.md");

/** The rows of every markdown table in the doc, split into trimmed cells. */
function tableRows(doc: string): Array<{ line: string; cells: string[] }> {
  return doc
    .split("\n")
    .filter((l) => l.startsWith("|"))
    .map((line) => ({ line, cells: line.replace(/^\||\|$/g, "").split("|").map((c) => c.trim()) }));
}

/** The digest row must say the webhook send happens only with --deliver and that --save sends nothing. */
function digestRowOk(line: string): boolean {
  return line.includes("Only with `--deliver`") && line.includes("`seed digest --save`") && line.includes("send nothing");
}

const seen: string[] = [];
let server: ReturnType<typeof Bun.serve>;
let port = 0;

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      seen.push(new URL(req.url).pathname);
      return new Response("ok");
    },
  });
  port = server.port as number;
});

afterAll(() => {
  server.stop(true);
  cleanupSandboxes();
});

async function sandboxWithWebhooks(): Promise<string> {
  seen.length = 0;
  const root = makeSandbox();
  const start = await runCli(root, "scripts/seed.ts", ["start", "--plain"]);
  expect(start.code).toBe(0);
  mkdirSync(join(root, "config"), { recursive: true });
  writeFileSync(
    join(root, "config/digest.yaml"),
    [
      "enabled: true",
      "delivery:",
      "  file:",
      "    enabled: true",
      "    path: logs/digests",
      "  telegram:",
      "    enabled: true",
      `    webhookUrl: "http://127.0.0.1:${port}/tg"`,
      "  email:",
      "    enabled: true",
      '    address: "someone@example.invalid"',
      `    webhookUrl: "http://127.0.0.1:${port}/mail"`,
      "",
    ].join("\n"),
  );
  return root;
}

describe("egress opt-in", () => {
  test("E1: digest --save stays local even when delivery targets are enabled", async () => {
    const root = await sandboxWithWebhooks();
    const res = await runCli(root, "scripts/seed.ts", ["digest", "--save"]);
    expect(res.code).toBe(0);
    expect(seen).toEqual([]);
    const dir = join(root, "logs/digests");
    expect(existsSync(dir)).toBe(true);
    expect(readdirSync(dir).some((f) => f.endsWith(".md"))).toBe(true);
    expect(res.stdout).toContain("--deliver");
  });

  test("E2: digest --deliver still sends to the configured targets", async () => {
    const root = await sandboxWithWebhooks();
    const res = await runCli(root, "scripts/seed.ts", ["digest", "--deliver"]);
    expect(res.code).toBe(0);
    expect(seen).toContain("/tg");
    expect(seen).toContain("/mail");
  });

  test("E3: chat --dry-run prints the first-turn payload and sends nothing", async () => {
    const root = makeSandbox();
    const home = mkdtempSync(join(tmpdir(), "seed-e3-"));
    const bin = join(home, "bin");
    mkdirSync(bin);
    symlinkSync(process.execPath, join(bin, "bun"));
    const marker = "DRYRUN-MARKER-" + crypto.randomUUID();
    mkdirSync(join(root, "user"), { recursive: true });
    appendFileSync(join(root, "user/USER.md"), `\n${marker}\n`);
    const res = await runCli(root, "scripts/seed.ts", ["chat", "--dry-run"], {
      env: hermeticEnv(home, { PATH: bin }),
      stdin: "ignore",
    });
    expect(res.code).toBe(0);
    expect(res.stdout).toContain(marker);
    expect(res.stdout).toContain("<your message>");
    expect(res.stdout + res.stderr).toContain("nothing was sent");
  });

  test("E4: the egress doc covers digest delivery, chat dry run, deck and excel", () => {
    const doc = readFileSync(EGRESS_DOC, "utf-8");
    const digestRow = tableRows(doc).find((r) => r.cells[0].includes("seed digest --deliver"));
    expect(digestRow).toBeDefined();
    expect(digestRowOk(digestRow!.line)).toBe(true);
    expect(digestRowOk(digestRow!.line.replace("Only with `--deliver`", "Also with `--save`"))).toBe(false);
    expect(doc).toContain("--deliver");
    expect(doc).toContain("chat --dry-run");
    expect(doc.toLowerCase()).toContain("deck");
    expect(doc.toLowerCase()).toContain("excel");
  });
});

test("AUDIT3 egress: web research row says it always sends to an AI provider", () => {
  const row = tableRows(readFileSync(EGRESS_DOC, "utf-8")).find((r) => r.cells[0].includes("web research"));
  expect(row).toBeDefined();
  const [, endpoint, sent, when] = row!.cells;
  expect(`${endpoint} ${sent}`).toContain("AI provider");
  expect(`${endpoint} ${sent}`).toContain("cascade");
  expect(when).not.toContain("--summarize");
  expect(row!.cells[row!.cells.length - 1]).toContain("Every run");
});

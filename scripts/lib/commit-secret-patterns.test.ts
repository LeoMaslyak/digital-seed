import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { COMMIT_SECRET_PATTERNS, commitSecretRegExps, renderPreCommitHook } from "./commit-secret-patterns.ts";
import { safeExec } from "./safe-exec.ts";
import { hermeticEnv } from "./test-sandbox.ts";

// children start with the runner's environment, so they run under `env -i` with the hermetic one
const home = mkdtempSync(join(tmpdir(), "secret-patterns-home-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const cleanExec = (cmd: string, argv: string[], opts: { input?: string } = {}) =>
  safeExec("env", ["-i", ...Object.entries(hermeticEnv(home)).map(([k, v]) => `${k}=${v}`), cmd, ...argv], opts);

// Samples are concatenated at runtime so no complete secret-shaped literal is committed.
const X = (n: number, c = "X") => c.repeat(n);
const SAMPLES: Record<string, string> = {
  "Anthropic API key (sk-ant-)": "sk-" + "ant-" + "api03" + X(30),
  "OpenAI API key (sk-, sk-proj-)": "sk-" + "proj-" + X(30),
  "Google API key (AIza)": "AI" + "za" + X(35, "b"),
  "GitHub token (ghp_, gho_, ghu_, ghs_, ghr_)": "gh" + "o_" + X(36, "a"),
  "GitHub fine-grained token (github_pat_)": "github_" + "pat_" + X(30, "A"),
  "Stripe key (sk_live_, sk_test_, rk_live_, rk_test_)": "rk_" + "test_" + X(24),
  "Slack token (xox)": "xo" + "xb-" + "1234567890-" + X(12, "c"),
  "AWS access key id (AKIA)": "AK" + "IA" + X(16, "A"),
  "Telegram bot token": "1234567" + ":" + X(35, "t"),
  "URL with embedded credentials": "post" + "gres://user:" + "pw" + "@host/db",
  "OAuth client_secret in JSON": '{"client_' + 'secret": "' + X(10) + '"}',
  "PEM private key": "-----BEGIN " + "EC PRIVATE" + " KEY-----",
  "API key assignment (NAME_API_KEY=value)": "MY_SERVICE_" + "API_KEY" + "=" + "a1b2c3d4".repeat(4),
};

// grep -E exits 0 on a match and 1 on no match; any other status (2 = error) is a broken probe,
// never "no match".
const grepMatches = (ere: string, input: string): boolean => {
  const r = cleanExec("grep", ["-Eq", "-e", ere], { input });
  if (r.exitCode !== 0 && r.exitCode !== 1) {
    throw new Error(`grep probe failed with status ${r.exitCode}: ${r.stderr}`);
  }
  return r.exitCode === 0;
};

test("every class has a sample and every ere compiles", () => {
  expect(COMMIT_SECRET_PATTERNS.map((p) => p.label).sort()).toEqual(Object.keys(SAMPLES).sort());
  expect(commitSecretRegExps()).toHaveLength(COMMIT_SECRET_PATTERNS.length);
});

test("ere uses only the portable subset", () => {
  for (const { ere } of COMMIT_SECRET_PATTERNS) {
    expect(ere).not.toMatch(/\\[bdswBDSW]|\[\[:|\(\?|\*\?|\+\?|\\[1-9]/);
  }
});

for (const { label, ere } of COMMIT_SECRET_PATTERNS) {
  test(`sample matches via RegExp and grep: ${label}`, () => {
    const sample = SAMPLES[label];
    expect(new RegExp(ere).test(`x ${sample} y`)).toBe(true);
    expect(grepMatches(ere, `x ${sample} y\n`)).toBe(true);
  });
}

test("a mixed-case or upper-case database URL scheme matches via RegExp and grep", () => {
  const ere = COMMIT_SECRET_PATTERNS.find((p) => p.label === "URL with embedded credentials")!.ere;
  for (const scheme of ["Postgre" + "SQL", "POSTGRES" + "QL"]) {
    const sample = "x " + scheme + "://" + "app_user:" + "p4ssw0rd9" + "@db.example.invalid/app y";
    expect([scheme, new RegExp(ere).test(sample)]).toEqual([scheme, true]);
    expect([scheme, grepMatches(ere, sample + "\n")]).toEqual([scheme, true]);
  }
});

test("env assignment: quotes and YAML style match", () => {
  const ere = COMMIT_SECRET_PATTERNS.find((p) => p.label.startsWith("API key assignment"))!.ere;
  const v = "a1b2c3d4".repeat(4);
  for (const line of [`MY_SERVICE_API_KEY="${v}"`, `MY_SERVICE_API_KEY='${v}'`, `my_API_KEY: ${v}`, `export X_API_KEY=${v}`]) {
    expect(new RegExp(ere).test(line)).toBe(true);
    expect(grepMatches(ere, line + "\n")).toBe(true);
  }
});

test("negatives match nothing", () => {
  const negatives = [
    "ANTHROPIC_API_KEY=",
    "ANTHROPIC_API_KEY=your-key-here",
    "ANTHROPIC_API_KEY=$ANTHROPIC_API_KEY",
    "ANTHROPIC_API_KEY=<your key>",
    "process.env.ANTHROPIC_API_KEY",
    "risk" + "-assessment-framework-overview",
    "task" + "-management-system-overview",
  ];
  const res = commitSecretRegExps();
  for (const line of negatives) {
    for (const [i, re] of res.entries()) {
      expect({ line, label: COMMIT_SECRET_PATTERNS[i].label, hit: re.test(line) }).toMatchObject({ hit: false });
      expect({ line, label: COMMIT_SECRET_PATTERNS[i].label, hit: grepMatches(COMMIT_SECRET_PATTERNS[i].ere, line + "\n") }).toMatchObject({ hit: false });
    }
  }
});

test("rendered hook is valid bash, keeps its marker and handles quotes in patterns", () => {
  const hook = renderPreCommitHook();
  expect(hook).toContain("Digital Seed pre-commit secret-scan hook");
  expect(cleanExec("bash", ["-n"], { input: hook }).exitCode).toBe(0);
  expect(hook).toContain(`'\\''`);
});

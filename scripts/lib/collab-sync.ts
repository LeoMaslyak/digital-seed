/**
 * `seed collab sync`: publish local collab/ changes to the push remote only
 * after the user has confirmed that exact remote, then pull and re-index.
 * Every subprocess goes through safeExec in argv form.
 */
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import { safeExec } from "./safe-exec.ts";

export interface CollabSyncDeps {
  isTTY?: boolean;
  readLine?: () => Promise<string>;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

/** Remove any user:password@ part from a URL (for display and the consent record). */
export function stripCredentials(url: string): string {
  return url.trim().replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/i, "$1");
}

function git(root: string, argv: string[]) {
  return safeExec("git", argv, { cwd: root, timeout: 120000 });
}

function gitConfig(root: string, key: string): string {
  const r = git(root, ["config", "--get", key]);
  return r.exitCode === 0 ? r.stdout.trim() : "";
}

/** Resolve the push remote the way git does for the current branch. */
export function resolvePushRemote(root: string): string | null {
  const remotes = git(root, ["remote"]).stdout.split("\n").map((s) => s.trim()).filter(Boolean);
  if (remotes.length === 0) return null;
  const b = git(root, ["symbolic-ref", "--short", "-q", "HEAD"]).stdout.trim();
  const candidates = b ? [gitConfig(root, `branch.${b}.pushRemote`), gitConfig(root, "remote.pushDefault"), gitConfig(root, `branch.${b}.remote`)] : [gitConfig(root, "remote.pushDefault")];
  for (const c of candidates) if (c && remotes.includes(c)) return c;
  if (remotes.includes("origin")) return "origin";
  if (remotes.length === 1) return remotes[0];
  return "";
}

/**
 * Local commits that `git push <remote> HEAD` would also publish: reachable from HEAD but not from
 * any ref of that remote. Returns the lines to show (heading, up to 10 commits, "…and M more"), an
 * empty list when there are none, or the notice that they could not be listed.
 */
function unpushedCommitLines(root: string, remote: string, pushUrl: string): string[] {
  // The remote-tracking refs come from the fetch URL. When the push goes elsewhere they describe
  // another repository, so any list built from them would be wrong.
  const fetchUrl = git(root, ["remote", "get-url", remote]);
  if (fetchUrl.exitCode !== 0) {
    return ["Could not list local commits not yet on this remote; the push sends your whole branch."];
  }
  if (fetchUrl.stdout.trim() !== pushUrl) {
    return ["This remote pushes to a different URL than it fetches from, so the commits the push would publish cannot be listed; the push sends your whole branch."];
  }
  const count = git(root, ["rev-list", "HEAD", "--not", `--remotes=${remote}`]);
  if (count.exitCode !== 0) {
    return ["Could not list local commits not yet on this remote; the push sends your whole branch."];
  }
  const n = count.stdout.split("\n").filter(Boolean).length;
  if (n === 0) return [];
  const list = git(root, ["log", "--oneline", "-n", "10", "HEAD", "--not", `--remotes=${remote}`]);
  const lines = list.exitCode === 0 ? list.stdout.split("\n").filter(Boolean).slice(0, 10) : [];
  const out = [`Earlier local commits not yet on this remote, which the push also publishes (${n}):`, ...lines.map((l) => `  ${l}`)];
  if (n > lines.length && lines.length > 0) out.push(`  …and ${n - lines.length} more`);
  return out;
}

function recordPath(root: string): string { return join(root, "data", "collab-sync-remotes.json"); }

function loadConfirmed(root: string): Record<string, string> {
  try {
    const j = JSON.parse(readFileSync(recordPath(root), "utf8"));
    if (j && typeof j.confirmed === "object" && j.confirmed) {
      const own: Record<string, string> = Object.create(null);
      for (const k of Object.keys(j.confirmed)) Object.defineProperty(own, k, { value: j.confirmed[k], enumerable: true, writable: true, configurable: true });
      return own;
    }
  } catch { /* none yet */ }
  return Object.create(null);
}

function recordConsent(root: string, url: string): void {
  const confirmed = loadConfirmed(root);
  Object.defineProperty(confirmed, url, { value: new Date().toISOString(), enumerable: true, writable: true, configurable: true });
  const p = recordPath(root);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ confirmed }, null, 2) + "\n");
}

async function defaultReadLine(): Promise<string> {
  const rl = (await import("readline")).createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((res) => rl.question("", (a) => { rl.close(); res(a); }));
}

export async function runCollabSync(root: string, args: string[], deps: CollabSyncDeps = {}): Promise<number> {
  const out = deps.out ?? ((l: string) => console.log(l));
  const err = deps.err ?? ((l: string) => console.error(l));
  const isTTY = deps.isTTY ?? Boolean(process.stdin.isTTY);
  const readLine = deps.readLine ?? defaultReadLine;

  const remote = resolvePushRemote(root);
  if (remote === null) {
    out("⚠  No git remote configured.");
    out("   To sync collab/ with teammates, push this repo to GitHub:");
    out("   git remote add origin <your-repo-url>");
    out("   git push -u origin main");
    return 0;
  }
  if (remote === "") {
    err("❌ Several git remotes exist and none is the push target for this branch.");
    err("   Set one, e.g. `git config branch.<branch>.pushRemote <remote>`, then try again.");
    err("   Nothing was committed or pushed.");
    return 1;
  }
  const urlRes = git(root, ["remote", "get-url", "--push", "--all", remote]);
  if (urlRes.exitCode !== 0) {
    err(`❌ Could not read the push URL of remote "${remote}". Nothing was committed or pushed.`);
    return 1;
  }
  // One line per push URL, only the final newline dropped: an empty line is a URL git would push to.
  const raw = urlRes.stdout.endsWith("\n") ? urlRes.stdout.slice(0, -1) : urlRes.stdout;
  const pushUrls = raw === "" ? [] : raw.split("\n");
  if (pushUrls.length === 0 || (pushUrls.length === 1 && pushUrls[0].trim() === "")) {
    err(`❌ Remote "${remote}" has no usable push URL (the configured value is empty).`);
    err("   Collab sync pushes to exactly one confirmed URL. Set one, or push manually.");
    err("   Nothing was committed or pushed.");
    return 2;
  }
  if (pushUrls.length > 1) {
    err(`❌ Remote "${remote}" has ${pushUrls.length} push URLs:`);
    for (const u of pushUrls) err(`   ${u.trim() === "" ? "(empty)" : stripCredentials(u)}`);
    err("   Collab sync pushes to exactly one confirmed URL. Remove the extra push URLs, or push manually.");
    err("   Nothing was committed or pushed.");
    return 2;
  }
  const pushUrlRaw = pushUrls[0].trim();
  const url = stripCredentials(pushUrlRaw);

  // --confirm-remote is checked whatever the state of collab/ or of the consent record.
  let flagUrl: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--confirm-remote") flagUrl = args[i + 1] ?? "";
    else if (args[i].startsWith("--confirm-remote=")) flagUrl = args[i].slice("--confirm-remote=".length);
  }
  if (flagUrl !== undefined) {
    if (flagUrl.trim() === "") {
      err("❌ --confirm-remote needs the push URL as its value.");
      err("   Nothing was committed or pushed.");
      return 2;
    }
    if (stripCredentials(flagUrl) !== url) {
      err(`❌ --confirm-remote does not match the push remote "${remote}" (${url}).`);
      err("   Nothing was committed or pushed.");
      return 2;
    }
  }

  out("Syncing collab/ with remote...\n");
  const status = git(root, ["status", "--short", "collab/"]).stdout.trim();
  if (status) {
    let ok = Object.prototype.hasOwnProperty.call(loadConfirmed(root), url);
    if (!ok) {
      if (flagUrl !== undefined) {
        recordConsent(root, url);
        ok = true;
      } else if (isTTY) {
        out(`Push remote: ${remote}  ${url}`);
        out("Changed collab/ files that would be published:");
        out(status);
        for (const l of unpushedCommitLines(root, remote, pushUrlRaw)) out(l);
        out("Anyone who can read that repository will see them.");
        out(`Type "yes" to publish to ${url}:`);
        const answer = (await readLine()).trim();
        if (answer !== "yes") {
          err("Not confirmed. Nothing was committed or pushed.");
          return 1;
        }
        recordConsent(root, url);
        ok = true;
      } else {
        err(`Push remote: ${remote}  ${url}`);
        for (const l of unpushedCommitLines(root, remote, pushUrlRaw)) err(l);
        err("Publishing collab/ changes needs your confirmation of this remote. To confirm, run:");
        err(`  bun run collab sync --confirm-remote ${url}`);
        err("Nothing was committed or pushed.");
        return 2;
      }
    }
    const add = git(root, ["add", "collab/"]);
    const commit = add.exitCode === 0 ? git(root, ["commit", "-m", "collab: sync", "--", "collab/"]) : add;
    const push = commit.exitCode === 0 ? git(root, ["push", remote, "HEAD"]) : commit;
    if (push.exitCode !== 0) {
      err(`❌ Sync failed: ${(push.stderr || push.stdout).trim()}`);
      err("   Resolve any conflicts in collab/ then try again.");
      return 1;
    }
    out("  ✓ Pushed local changes");
  }
  const pull = git(root, ["pull", "--rebase", "--no-autostash"]);
  if (pull.exitCode !== 0) {
    err(`❌ Sync failed: ${(pull.stderr || pull.stdout).trim()}`);
    err("   Resolve any conflicts in collab/ then try again.");
    return 1;
  }
  out("  ✓ Pulled remote changes");
  const embed = safeExec("bun", ["run", "embed", "--path", join(root, "collab"), "--silent"], { cwd: root, timeout: 120000 });
  if (embed.exitCode === 0) out("  ✓ Collab index updated");
  out("\n✅ Collab synced.");
  return 0;
}

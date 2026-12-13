#!/usr/bin/env bun
/**
 * Digital Seed Import — Restore the user/ files from a portable archive.
 *
 * The archive is extracted into a temp dir, never into the checkout. Only
 * regular files under user/ are written; the agent policy file is staged as
 * .claude/CLAUDE.md.imported for manual review. Existing files that differ are
 * only replaced with consent (--overwrite, or "yes" at a terminal prompt) and a
 * .bak.<timestamp> copy is kept.
 */

import { fileURLToPath } from "url";
import {
  existsSync, writeFileSync, mkdtempSync, rmSync, lstatSync, readdirSync,
  readFileSync, copyFileSync, mkdirSync, constants,
} from "fs";
import { tmpdir } from "os";
import { resolve, join, dirname, sep } from "path";
import { createInterface } from "readline";
import { safeExec } from "./lib/safe-exec.ts";

const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const POLICY = ".claude/CLAUDE.md";

export interface ImportFlags { overwrite?: boolean }
export interface ImportDeps {
  isTTY?: boolean;
  readLine?: (prompt: string) => Promise<string>;
  root?: string;
}

/**
 * Reject any archive member that would resolve outside root
 * (tar-slip / path traversal), absolute paths, or "..".
 */
export function memberEscapesRoot(member: string, root: string = DEFAULT_ROOT): boolean {
  const rootResolved = resolve(root);
  const prefix = rootResolved.endsWith(sep) ? rootResolved : rootResolved + sep;
  const name = member.trim();
  if (!name) return false; // ignore blank lines from `tar -t`
  if (name.startsWith("/")) return true;
  if (name.split("/").includes("..")) return true;
  const dest = resolve(rootResolved, name);
  return dest !== rootResolved && !dest.startsWith(prefix);
}

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// Compare names folded (NFC, lower case): predictable, though no fold tracks every file system.
const fold = (p: string): string => p.normalize("NFC").toLowerCase();

/**
 * Copy `dest` to `<dest>.bak.<ts>` without ever replacing an existing file (it is created exclusively; on a clash try `-1`, `-2`, ...).
 * Names the same import writes (`reserved`) are skipped, compared folded, which keeps names predictable.
 * New files are created exclusively too, so the file system has the final word.
 */
function backupFile(dest: string, ts: string, reserved: Set<string>): string {
  for (let n = 0; n <= 100; n++) {
    const bak = n === 0 ? `${dest}.bak.${ts}` : `${dest}.bak.${ts}-${n}`;
    if (reserved.has(fold(bak))) continue;
    try {
      copyFileSync(dest, bak, constants.COPYFILE_EXCL);
      return bak;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  throw new Error(`no free backup name for ${dest}.bak.${ts} after 100 tries`);
}

/** Relative file paths (posix) of every regular file below dir; throws on links/special files. */
function walk(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    const r = rel ? `${rel}/${name}` : name;
    const st = lstatSync(abs);
    if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) {
      throw new Error(`extracted entry is not a regular file or directory: ${r}`);
    }
    if (st.isDirectory()) out.push(...walk(abs, r));
    else out.push(r);
  }
  return out;
}

function defaultReadLine(prompt: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((res) => rl.question(prompt, (a) => { rl.close(); res(a); }));
}

function refuse(title: string, lines: string[]): number {
  console.error(`❌ Refusing to import — ${title}`);
  for (const l of lines.slice(0, 10)) console.error(`     ${l}`);
  if (lines.length > 10) console.error(`     …and ${lines.length - 10} more`);
  return 1;
}

/** Core import. Returns the process exit code (0 ok, 1 refused/failed, 2 needs consent). */
export async function runImport(archive: string, flags: ImportFlags = {}, deps: ImportDeps = {}): Promise<number> {
  const root = resolve(deps.root ?? DEFAULT_ROOT);
  const isTTY = deps.isTTY ?? Boolean(process.stdin.isTTY);
  const readLine = deps.readLine ?? defaultReadLine;

  if (!existsSync(archive)) {
    console.log(`File not found: ${archive}`);
    return 1;
  }
  console.log(`📦 Digital Seed Import: ${archive}\n`);

  let tmp: string | undefined;
  try {
    // 1. Validate the listing before extracting anything (fail closed).
    const listed = safeExec("tar", ["-tzf", archive]);
    if (listed.exitCode !== 0) {
      return refuse("archive listing failed:", [listed.stderr.trim() || `tar exit ${listed.exitCode}`]);
    }
    const members = listed.stdout.split("\n").map((m) => m.trim()).filter(Boolean);
    const unsafe = members.filter((m) => memberEscapesRoot(m, root));
    if (unsafe.length > 0) return refuse("archive contains unsafe paths:", unsafe);

    const verbose = safeExec("tar", ["-tvzf", archive]);
    if (verbose.exitCode !== 0) {
      return refuse("verbose archive listing failed:", [verbose.stderr.trim() || `tar exit ${verbose.exitCode}`]);
    }
    const odd = verbose.stdout.split("\n").map((l) => l.trim())
      .filter((l) => l.length > 0 && l[0] !== "-" && l[0] !== "d");
    if (odd.length > 0) return refuse("archive contains links or special files:", odd);

    // 2. Extract into a fresh temp dir, then re-check what actually landed.
    tmp = mkdtempSync(join(tmpdir(), "seed-import-"));
    const res = safeExec("tar", ["-xzf", archive, "-C", tmp]);
    if (res.exitCode !== 0) {
      return refuse("extraction failed:", [res.stderr.trim() || `tar exit ${res.exitCode}`]);
    }
    const files = walk(tmp);

    // 3. Plan everything before writing anything.
    const toWrite: { rel: string; src: string; dest: string; exists: boolean }[] = [];
    const skipped: string[] = [];
    const notImported: string[] = [];
    let policy: string | undefined;
    for (const rel of files) {
      if (rel === POLICY) { policy = join(tmp, rel); continue; }
      if (!rel.startsWith("user/")) { notImported.push(rel); continue; }
      const dest = join(root, rel);
      if (memberEscapesRoot(rel, root)) return refuse("archive contains unsafe paths:", [rel]);
      if (existsSync(dest)) {
        const st = lstatSync(dest);
        if (!st.isFile()) return refuse("destination is not a regular file:", [rel]);
        if (readFileSync(dest).equals(readFileSync(join(tmp, rel)))) { skipped.push(rel); continue; }
        toWrite.push({ rel, src: join(tmp, rel), dest, exists: true });
      } else {
        toWrite.push({ rel, src: join(tmp, rel), dest, exists: false });
      }
    }

    const overwrites = toWrite.filter((w) => w.exists);
    if (overwrites.length > 0 && !flags.overwrite) {
      console.log("These existing files would be overwritten:");
      for (const w of overwrites) console.log(`  ${w.rel}`);
      if (!isTTY) {
        console.log("\nNothing was written. Re-run with --overwrite to replace them (a .bak copy of each is kept).");
        return 2;
      }
      const ans = (await readLine('Type "yes" to overwrite them (a .bak copy of each is kept): ')).trim();
      if (ans !== "yes") {
        console.log("Not confirmed. Nothing was written.");
        return 1;
      }
    }

    // 4. Write.
    const ts = stamp();
    const planned = new Set(toWrite.map((w) => fold(w.dest)));
    for (const w of toWrite) {
      mkdirSync(dirname(w.dest), { recursive: true });
      if (!w.exists) {
        try { copyFileSync(w.src, w.dest, constants.COPYFILE_EXCL); continue; }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
        // The name exists now (e.g. a case- or normalization-insensitive file system treats it as a file this import wrote, or its backup), so back it up before replacing it.
      }
      const bak = backupFile(w.dest, ts, planned);
      console.log(`  Backup: ${bak}`);
      copyFileSync(w.src, w.dest);
    }
    console.log(`Imported ${toWrite.length} file(s) under user/; ${skipped.length} identical file(s) skipped.`);

    if (notImported.length > 0) {
      console.log(`Not imported (outside user/): ${notImported.join(", ")}`);
    }

    if (policy) {
      const incoming = readFileSync(policy, "utf-8");
      if (incoming) {
        mkdirSync(join(root, ".claude"), { recursive: true });
        writeFileSync(join(root, POLICY + ".imported"), incoming, "utf-8");
      }
      console.error("\n⚠  AGENT POLICY NOT REPLACED.");
      console.error(`   This archive contained a new ${POLICY} (your agent's Trust Boundary / rules).`);
      console.error(`   It was saved to ${POLICY}.imported — review the diff and replace it MANUALLY,`);
      console.error("   only if you fully trust the source. An imported archive must never rewrite your agent's safety rules.");
    }

    console.log("✅ Import complete!");
    console.log("\nNext steps:");
    console.log("1. Run ./setup.sh to configure API keys (secrets are never exported)");
    console.log("2. Run bun install to install dependencies");
    console.log("3. Verify with: bun run health");
    return 0;
  } catch (e) {
    console.error("Import failed:", e);
    return 1;
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const overwrite = args.includes("--overwrite");
  const archive = args.find((a) => !a.startsWith("--"));
  if (!archive) {
    console.log("Usage: bun run scripts/import.ts <archive.tar.gz> [--overwrite]");
    process.exit(1);
  }
  process.exit(await runImport(archive, { overwrite }));
}

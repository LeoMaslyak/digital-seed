import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { hermeticEnv } from "./test-sandbox.ts";

test("sandbox: hermeticEnv drops git and desktop session variables", () => {
  const saved = { ...process.env };
  const home = mkdtempSync(join(tmpdir(), "sbx-env-"));
  try {
    process.env.GIT_DIR = "/nonexistent/dir";
    process.env.GIT_INDEX_FILE = "/nonexistent/index";
    process.env.DISPLAY = ":99";
    process.env.WAYLAND_DISPLAY = "wayland-99";
    process.env.DBUS_SESSION_BUS_ADDRESS = "unix:path=/nonexistent";
    const env = hermeticEnv(home);
    for (const k of ["GIT_DIR", "GIT_INDEX_FILE", "DISPLAY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS"]) {
      expect(env[k]).toBeUndefined();
    }
    expect(env.PATH).toBe(saved.PATH);
    expect(env.HOME).toBe(home);
    expect(env.GIT_CONFIG_GLOBAL).toBe(join(home, "empty-gitconfig"));
    expect(env.GIT_CONFIG_NOSYSTEM).toBe("1");
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    rmSync(home, { recursive: true, force: true });
  }
});

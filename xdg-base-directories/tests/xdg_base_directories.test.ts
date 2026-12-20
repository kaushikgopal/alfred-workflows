import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW_DIR = path.resolve(THIS_DIR, "..", "workflow");
const OPEN_SCRIPT = path.join(WORKFLOW_DIR, "open_xdg_dir.sh");
const INFO_PLIST = path.join(WORKFLOW_DIR, "info.plist");

async function makeTempEnv(): Promise<{
  dir: string;
  home: string;
  logFile: string;
  openStub: string;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "xdg-wf-test-"));
  const home = path.join(dir, "home");
  await fs.mkdir(home, { recursive: true });
  const logFile = path.join(dir, "opened.log");
  const openStub = path.join(dir, "open-stub.sh");
  await fs.writeFile(openStub, `#!/bin/sh\nprintf '%s\\n' "$1" >> "${logFile}"\n`, { mode: 0o755 });
  return { dir, home, logFile, openStub };
}

async function runOpen(
  arg: string,
  envOverrides: Record<string, string | undefined>,
): Promise<{ stdout: string; stderr: string }> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
  };
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v !== undefined) {
      env[k] = v;
    }
  }
  return execFileAsync(OPEN_SCRIPT, [arg], { env });
}

describe("XDG Base Directories workflow", () => {
  it("info.plist is valid and wires Cmd+Enter (1048576) to open_xdg_dir.sh", async () => {
    const { stdout } = await execFileAsync("/usr/bin/plutil", ["-convert", "json", "-o", "-", INFO_PLIST]);
    const plist = JSON.parse(stdout) as {
      connections: Record<string, Array<{ destinationuid: string; modifiers: number }>>;
      objects: Array<{ uid: string; type: string; config: { script?: string } }>;
    };
    const listConnections = plist.connections["11D845F9-433D-5FF6-BF4E-16960B80ED2C"] ?? [];
    const cmdConn = listConnections.find((c) => c.modifiers === 1048576);
    assert.ok(cmdConn, "expected Cmd modifier connection (1048576) from List Filter");
    const action = plist.objects.find(({ uid }) => uid === cmdConn.destinationuid);
    assert.equal(action?.type, "alfred.workflow.action.script");
    assert.equal(action?.config.script, './open_xdg_dir.sh "$1"');
  });

  it("lists all six literal variables in order and opens their advertised defaults", async () => {
    const entries = [
      ["$XDG_BIN_HOME", ".local/bin", "user-installed executables (conventional path)"],
      ["$XDG_CACHE_HOME", ".cache", "data you can regenerate"],
      ["$XDG_CONFIG_HOME", ".config", "settings and preferences"],
      ["$XDG_DATA_HOME", ".local/share", "assets, databases, and installed files"],
      ["$XDG_RUNTIME_DIR", "", "session files such as sockets and named pipes"],
      ["$XDG_STATE_HOME", ".local/state", "persistent logs, history, and undo data"],
    ] as const;
    const { stdout } = await execFileAsync(
      "/usr/bin/plutil", ["-extract", "objects.0.config.items", "raw", "-o", "-", INFO_PLIST],
    );
    assert.deepEqual(JSON.parse(stdout), entries.map(([arg, fallback, description]) => ({
      title: arg, arg, subtitle: `${fallback ? `~/${fallback}` : "No default"} — ${description}`,
    })));

    const { dir, home, logFile, openStub } = await makeTempEnv();
    try {
      for (const [arg, fallback] of entries) {
        const env = { HOME: home, XDG_OPEN_BIN: openStub, [arg.slice(1)]: "" };
        const expected = fallback ? "" : `${arg} is not set and has no default directory.\n`;
        assert.equal((await runOpen(arg, env)).stdout, expected);
      }
      assert.equal((await runOpen("XDG_BIN_HOME", { HOME: home, XDG_OPEN_BIN: openStub })).stdout, "");
      assert.equal((await runOpen("$XDG_UNKNOWN", { HOME: home, XDG_OPEN_BIN: openStub })).stdout,
        "Unknown XDG variable: $XDG_UNKNOWN\n");
      const opened = (await fs.readFile(logFile, "utf8")).trimEnd().split("\n");
      assert.deepEqual(opened, [
        path.join(home, ".local/bin"), path.join(home, ".cache"), path.join(home, ".config"),
        path.join(home, ".local/share"), path.join(home, ".local/state"), path.join(home, ".local/bin"),
      ]);

      const override = path.join(dir, "override with spaces");
      for (const [arg] of entries) {
        assert.equal((await runOpen(arg, { HOME: home, XDG_OPEN_BIN: openStub, [arg.slice(1)]: override })).stdout, "");
      }
      assert.deepEqual((await fs.readFile(logFile, "utf8")).trimEnd().split("\n").slice(opened.length),
        [override, override, override, override, override, override]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("creates a missing default XDG directory and opens it in Finder", async () => {
    const { dir, home, logFile, openStub } = await makeTempEnv();
    try {
      const { stdout } = await runOpen("$XDG_CONFIG_HOME", {
        HOME: home,
        XDG_OPEN_BIN: openStub,
      });
      assert.equal(stdout.trim(), "");

      const expected = path.join(home, ".config");
      const stat = await fs.stat(expected);
      assert.ok(stat.isDirectory());

      const opened = (await fs.readFile(logFile, "utf8")).trim();
      assert.equal(opened, expected);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("opens an existing XDG directory without error", async () => {
    const { dir, home, logFile, openStub } = await makeTempEnv();
    try {
      const existing = path.join(home, ".local", "share");
      await fs.mkdir(existing, { recursive: true });

      const { stdout } = await runOpen("$XDG_DATA_HOME", {
        HOME: home,
        XDG_OPEN_BIN: openStub,
      });
      assert.equal(stdout.trim(), "");

      const opened = (await fs.readFile(logFile, "utf8")).trim();
      assert.equal(opened, existing);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("respects custom XDG_* environment variable overrides", async () => {
    const { dir, home, logFile, openStub } = await makeTempEnv();
    try {
      const custom = path.join(dir, "custom-cache");
      const { stdout } = await runOpen("$XDG_CACHE_HOME", {
        HOME: home,
        XDG_CACHE_HOME: custom,
        XDG_OPEN_BIN: openStub,
      });
      assert.equal(stdout.trim(), "");

      const stat = await fs.stat(custom);
      assert.ok(stat.isDirectory());
      const opened = (await fs.readFile(logFile, "utf8")).trim();
      assert.equal(opened, custom);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("reports a clear message when $XDG_RUNTIME_DIR is unset and opens it when set", async () => {
    const { dir, home, logFile, openStub } = await makeTempEnv();
    try {
      const unsetRes = await runOpen("$XDG_RUNTIME_DIR", {
        HOME: home,
        XDG_OPEN_BIN: openStub,
      });
      assert.match(unsetRes.stdout, /not set and has no default/i);
      await assert.rejects(fs.access(logFile));

      const runtimeDir = path.join(dir, "runtime");
      const setRes = await runOpen("$XDG_RUNTIME_DIR", {
        HOME: home,
        XDG_RUNTIME_DIR: runtimeDir,
        XDG_OPEN_BIN: openStub,
      });
      assert.equal(setRes.stdout.trim(), "");
      assert.equal((await fs.stat(runtimeDir)).mode & 0o777, 0o700);
      assert.equal((await fs.readFile(logFile, "utf8")).trim(), runtimeDir);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("notifies Alfred when directory creation or opening fails", async (t) => {
    const { dir, home, openStub, logFile } = await makeTempEnv();
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const blocked = await runOpen("$XDG_CACHE_HOME", {
      HOME: home, XDG_CACHE_HOME: path.join(openStub, "cache"), XDG_OPEN_BIN: openStub,
    });
    assert.match(blocked.stdout, /Cannot create .*XDG_CACHE_HOME/);
    await assert.rejects(fs.access(logFile));
    const failed = await runOpen("$XDG_CONFIG_HOME", { HOME: home, XDG_OPEN_BIN: "/usr/bin/false" });
    assert.match(failed.stdout, /Cannot open .*XDG_CONFIG_HOME/);
  });

  it("refuses to overwrite an existing regular file at the target path", async () => {
    const { dir, home, logFile, openStub } = await makeTempEnv();
    try {
      const blocker = path.join(home, ".config");
      await fs.writeFile(blocker, "not a directory");

      const { stdout } = await runOpen("$XDG_CONFIG_HOME", {
        HOME: home,
        XDG_OPEN_BIN: openStub,
      });
      assert.match(stdout, /file already exists/i);
      await assert.rejects(fs.access(logFile));
      assert.ok((await fs.lstat(blocker)).isFile());
      assert.equal(await fs.readFile(blocker, "utf8"), "not a directory");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

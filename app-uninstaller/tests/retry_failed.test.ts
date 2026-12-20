import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { buildResponse } from "../workflow/bin/ui_bridge.ts";
import type { ExecutionPorts } from "../workflow/lib/executor.ts";

async function partialUninstall(t: TestContext) {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "retry-leftovers-"));
  t.after(() => fs.rm(homeDir, { recursive: true, force: true }));
  const app = path.join(homeDir, "RetryFixture.app");
  const cache = path.join(homeDir, "Library/Caches/RetryFixture");
  const log = path.join(homeDir, "Library/Logs/RetryFixture.log");
  for (const dir of [app, cache, path.dirname(log)]) await fs.mkdir(dir, { recursive: true });
  const batches: string[][] = [];
  const ports: ExecutionPorts = {
    quitApp: async () => assert.fail("unexpected quit"),
    unlinkCask: async () => assert.fail("unexpected Homebrew action"),
    pathExists: async () => true,
    trashPaths: async (paths) => {
      batches.push([...paths]);
      if (paths.includes(app)) await fs.rename(app, `${app}.moved`);
      return paths.map((p) => ({
        path: p, status: p === cache && batches.length === 1 ? "error" : "trashed", message: "fixture",
      }));
    },
  };
  const options = {
    homeDir, systemLibraryDir: path.join(homeDir, "system"), ports,
    caskroomDirs: [], checkRunning: false, checkEntitlements: false,
  };
  async function run(action: string, reviewed = "[]", target = app) {
    const response = await buildResponse(action, "1", "1", "1", [target], reviewed, options);
    const variables = response.variables as { reviewed_paths: string };
    return variables.reviewed_paths;
  }
  const reviewed = await run("init");
  assert.deepEqual(JSON.parse(reviewed), [app, cache]);
  const retry = await run("uninstall", reviewed);
  assert.deepEqual(batches, [[app, cache]]);
  return { app, cache, log, batches, run, retry, reviewed };
}

test("Retry Failed after the app moved uses only failed leftovers, not new matches", async (t) => {
  const { app, cache, log, batches, run, retry } = await partialUninstall(t);
  await fs.writeFile(log, "new match");
  await run("uninstall", JSON.stringify([...JSON.parse(retry), log]));
  // The fake leaves the cache in place. Replaying a consumed receipt must still fail.
  await run("uninstall", retry);
  assert.deepEqual(batches, [[app, cache], [cache]]);
});

test("even a valid retry token requires the failed path to be reviewed", async (t) => {
  const { app, cache, batches, run, retry } = await partialUninstall(t);
  await run("uninstall", JSON.stringify(JSON.parse(retry).filter((item: string) => item !== cache)));
  assert.deepEqual(batches, [[app, cache]]);
});

test("a missing app and arbitrary paths, another app's retry, or a replaced leftover cannot authorize removal", async (t) => {
  const { app, cache, batches, run, retry, reviewed } = await partialUninstall(t);
  await run("uninstall", reviewed);
  await run("uninstall", JSON.stringify([app, cache, path.dirname(app), "retry:../../bad"]));
  await run("uninstall", retry, `${app}.other.app`);
  await fs.rename(cache, `${cache}.old`);
  await fs.mkdir(cache);
  await run("uninstall", retry);
  assert.deepEqual(batches, [[app, cache]]);
});

test("retry does not uninstall a replacement app at the same path", async (t) => {
  const { app, cache, batches, run, retry } = await partialUninstall(t);
  await fs.mkdir(app);
  await run("uninstall", retry);
  assert.deepEqual(batches, [[app, cache]]);
});

test("retry after app failure excludes recreated successful leftovers and retains receipt on option mismatch", async (t) => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "retry-app-"));
  t.after(() => fs.rm(homeDir, { recursive: true, force: true }));
  const app = path.join(homeDir, "RetryFixture.app");
  const cache = path.join(homeDir, "Library/Caches/RetryFixture");
  const log = path.join(homeDir, "Library/Logs/RetryFixture.log");
  await Promise.all([fs.mkdir(app), fs.mkdir(cache, { recursive: true }), fs.mkdir(path.dirname(log), { recursive: true })]);
  await fs.writeFile(log, "old");
  const batches: string[][] = [];
  const ports: ExecutionPorts = {
    quitApp: async () => assert.fail("unexpected quit"),
    unlinkCask: async () => assert.fail("unexpected Homebrew action"),
    pathExists: async () => true,
    trashPaths: async (paths) => {
      batches.push([...paths]);
      if (batches.length === 1) await fs.rename(log, `${log}.moved`);
      return paths.map((p) => ({ path: p, status: batches.length === 1 && p !== log ? "error" : "trashed", message: "fixture" }));
    },
  };
  const options = { homeDir, systemLibraryDir: path.join(homeDir, "system"), ports, caskroomDirs: [], checkRunning: false, checkEntitlements: false };
  const run = (action: string, include: string, reviewed = "[]") => buildResponse(action, include, "1", "1", [app], reviewed, options);
  const preview = await run("init", "1");
  const initial = await run("uninstall", "1", (preview.variables as { reviewed_paths: string }).reviewed_paths);
  const retry = (initial.variables as { reviewed_paths: string }).reviewed_paths;
  await fs.writeFile(log, "new");
  const blocked = await run("uninstall", "0", retry);
  assert.equal((blocked.variables as { reviewed_paths: string }).reviewed_paths, retry);
  assert.equal(((blocked.update as { ids: { uninstall_btn: { enabled: boolean } } }).ids.uninstall_btn.enabled), true);
  const refresh = await run("refresh", "1", retry);
  assert.equal((refresh.variables as { reviewed_paths: string }).reviewed_paths, retry);
  await run("uninstall", "1", retry);
  await run("uninstall", "1", retry);
  assert.deepEqual(batches, [[app, cache, log], [app, cache]]);
  assert.equal(await fs.readFile(log, "utf8"), "new");
});

test("expired owned receipts are pruned when saving a retry", async (t) => {
  const { saveRetry } = await import("../workflow/lib/retry.ts");
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "retry-prune-"));
  t.after(() => fs.rm(homeDir, { recursive: true, force: true }));
  const dir = path.join(homeDir, "receipts");
  await fs.mkdir(dir, { mode: 0o700 });
  const expired = path.join(dir, "00000000-0000-0000-0000-000000000000");
  const other = path.join(dir, "other");
  await fs.writeFile(expired, "old");
  await fs.writeFile(other, "keep");
  const old = new Date(Date.now() - 31 * 60_000);
  await fs.utimes(expired, old, old);
  const appPath = path.join(homeDir, "Fixture.app");
  await fs.mkdir(appPath);
  const { inspectAppBundle } = await import("../workflow/lib/probe.ts");
  const app = await inspectAppBundle(appPath, { caskroomDirs: [], checkRunning: false, checkEntitlements: false });
  assert.ok(app);
  await saveRetry(dir, { app, failed: [[appPath, "identity"]] });
  assert.equal(await fs.stat(expired).then(() => true, () => false), false);
  assert.equal(await fs.readFile(other, "utf8"), "keep");
});

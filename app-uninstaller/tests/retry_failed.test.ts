import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const BINARY = path.resolve("app-uninstaller/workflow/bin/app-uninstaller");

async function runUi(homeDir: string, action: string, include: string, app: string, reviewed = "[]") {
  const { stdout } = await execFileAsync(
    "/usr/bin/sandbox-exec",
    [
      "-p",
      '(version 1) (allow default) (deny process-exec (literal "/usr/bin/osascript") (literal "/usr/bin/du") (literal "/usr/bin/codesign"))',
      BINARY,
      "ui",
      action,
      include,
      "0",
      "0",
      app,
      "--reviewed-paths",
      reviewed,
    ],
    { env: { ...process.env, HOME: homeDir }, timeout: 10_000 },
  );
  return JSON.parse(stdout) as {
    variables: { reviewed_paths: string };
    update: {
      ids: {
        header_label: { text: string };
        status_label: { text: string; colour: string };
        uninstall_btn: { enabled: boolean; text?: string };
      };
    };
  };
}

async function setupFailedUninstall(t: TestContext) {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "retry-e2e-"));
  t.after(() => fs.rm(homeDir, { recursive: true, force: true }));
  const app = path.join(homeDir, "RetryFixture.app");
  const cache = path.join(homeDir, "Library/Caches/RetryFixture");
  await fs.mkdir(app, { recursive: true });
  await fs.mkdir(cache, { recursive: true });

  const init = await runUi(homeDir, "init", "1", app);
  assert.deepEqual(JSON.parse(init.variables.reviewed_paths), [app, cache]);

  const first = await runUi(homeDir, "uninstall", "1", app, init.variables.reviewed_paths);
  assert.equal(first.update.ids.uninstall_btn.text, "Retry Failed");
  assert.equal(first.update.ids.uninstall_btn.enabled, true);
  const retryTokens = JSON.parse(first.variables.reviewed_paths) as string[];
  assert.ok(retryTokens.some((tok) => tok.startsWith("retry:")));
  return { homeDir, app, cache, retry: first.variables.reviewed_paths, reviewed: init.variables.reviewed_paths };
}

test("retry rejects invalid token, another app path, and missing reviewed items", async (t) => {
  const { homeDir, app, cache, retry } = await setupFailedUninstall(t);

  const badTok = await runUi(homeDir, "uninstall", "1", app, JSON.stringify([app, cache, "retry:../../bad"]));
  assert.equal(badTok.update.ids.header_label.text, "Retry unavailable");

  const wrongApp = await runUi(homeDir, "uninstall", "1", `${app}.other.app`, retry);
  assert.equal(wrongApp.update.ids.header_label.text, "Retry unavailable");

  const missingReviewed = await runUi(
    homeDir,
    "uninstall",
    "1",
    app,
    JSON.stringify((JSON.parse(retry) as string[]).filter((x) => x !== cache)),
  );
  assert.equal(missingReviewed.update.ids.uninstall_btn.text, "Retry Failed");
  assert.match(missingReviewed.update.ids.status_label.text, /Nothing was removed/);
});

test("retry claims token once and rejects replay", async (t) => {
  const { homeDir, app, retry } = await setupFailedUninstall(t);

  const refresh = await runUi(homeDir, "refresh", "1", app, retry);
  assert.equal(refresh.variables.reviewed_paths, retry);

  const attempt = await runUi(homeDir, "uninstall", "1", app, retry);
  assert.equal(attempt.update.ids.status_label.colour, "systemRedColor");

  // Replaying the consumed receipt must fail because claim_retry removed it before execution.
  const replay = await runUi(homeDir, "uninstall", "1", app, retry);
  assert.equal(replay.update.ids.header_label.text, "Retry unavailable");
});

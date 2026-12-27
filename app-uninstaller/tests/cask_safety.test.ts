import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const BINARY = path.resolve("app-uninstaller/workflow/bin/app-uninstaller");

async function runUi(homeDir: string, action: string, args: string[], reviewed = "[]") {
  const { stdout } = await execFileAsync(
    "/usr/bin/sandbox-exec",
    [
      "-p",
      '(version 1) (allow default) (deny process-exec (literal "/usr/bin/osascript") (literal "/usr/bin/du") (literal "/usr/bin/codesign"))',
      BINARY,
      "ui",
      action,
      "0",
      "0",
      "1",
      ...args,
      "--reviewed-paths",
      reviewed,
    ],
    { env: { ...process.env, HOME: homeDir }, timeout: 10_000 },
  );
  return JSON.parse(stdout) as {
    update: {
      ids: {
        brew_check: { hidden: boolean; text: string };
        status_label: { text: string };
      };
    };
  };
}

test("cask metadata mentioning a basename cannot associate a different app via binary", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cask-safety-"));
  try {
    const app = path.join(root, "Downloads", "UnlikelyCaskFixture.app");
    await fs.mkdir(app, { recursive: true });
    const resp = await runUi(root, "init", [app]);
    assert.equal(resp.update.ids.brew_check.hidden, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("homebrew cask preview warning requires reviewing the brew action before uninstall", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cask-preview-"));
  try {
    const app = path.join(root, "Widget.app");
    await fs.mkdir(app, { recursive: true });
    const staleReview = await runUi(root, "uninstall", [app], JSON.stringify(["/other/path.app"]));
    assert.match(staleReview.update.ids.status_label.text, /Review the updated list/);
    assert.equal((await fs.stat(app)).isDirectory(), true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

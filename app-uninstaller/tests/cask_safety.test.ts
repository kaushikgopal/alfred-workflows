import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { inspectAppBundle } from "../workflow/lib/probe.ts";
import { buildResponse } from "../workflow/bin/ui_bridge.ts";

test("cask metadata mentioning a basename cannot associate a different app", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cask-safety-"));
  try {
    const app = path.join(root, "Downloads", "Widget.app");
    const caskroom = path.join(root, "Caskroom");
    const metadata = path.join(caskroom, "widget", ".metadata", "1", "123", "Casks");
    await fs.mkdir(app, { recursive: true });
    await fs.mkdir(metadata, { recursive: true });
    await fs.writeFile(path.join(metadata, "widget.json"), JSON.stringify({ artifacts: [{ app: ["Widget.app"] }] }));
    assert.equal((await inspectAppBundle(app, { caskroomDirs: [caskroom], checkRunning: false, checkEntitlements: false }))?.homebrewCask, null);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("cask preview states the separate Homebrew uninstall before consent", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cask-preview-"));
  try {
    const app = path.join(root, "Widget.app");
    const caskroom = path.join(root, "Caskroom");
    const version = path.join(caskroom, "widget", "1");
    await fs.mkdir(app, { recursive: true });
    await fs.mkdir(version, { recursive: true });
    await fs.symlink(app, path.join(version, "Widget.app"));
    const response = await buildResponse("init", "0", "0", "1", [app], "[]", { caskroomDirs: [caskroom], checkRunning: false, checkEntitlements: false });
    const ids = (response.update as { ids: Record<string, { text: string }> }).ids;
    assert.equal(ids.brew_check.text, "Also run brew uninstall --cask --force widget");
    assert.match(ids.status_label.text, /Homebrew uninstall may remove files outside this list/);
    const staleReview = await buildResponse("uninstall", "0", "0", "1", [app], JSON.stringify([app]), { caskroomDirs: [caskroom], checkRunning: false, checkEntitlements: false });
    const staleIds = (staleReview.update as { ids: Record<string, { text: string }> }).ids;
    assert.match(staleIds.status_label.text, /Review the updated list/);
    assert.equal((await fs.stat(app)).isDirectory(), true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("renamed Caskroom links match only their actual target", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cask-renamed-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const app = path.join(root, "Widget.app");
  const other = path.join(root, "Other.app");
  const version = path.join(root, "Caskroom", "widget", "1");
  await Promise.all([fs.mkdir(app), fs.mkdir(other), fs.mkdir(version, { recursive: true })]);
  await fs.symlink(path.relative(version, app), path.join(version, "Renamed.app"));
  const options = { caskroomDirs: [path.join(root, "Caskroom")], checkRunning: false, checkEntitlements: false };
  assert.equal((await inspectAppBundle(app, options))?.homebrewCask, "widget");
  assert.equal((await inspectAppBundle(other, options))?.homebrewCask, null);
});

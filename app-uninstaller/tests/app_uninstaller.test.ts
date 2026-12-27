import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const BINARY = path.resolve("app-uninstaller/workflow/bin/app-uninstaller");
const WORKFLOW_DIR = path.resolve("app-uninstaller/workflow");
const UI_DIR = path.join(WORKFLOW_DIR, "uninstall.alfredui");

interface UiRow {
  uid: string;
  "row_title.text": string;
  "row_detail.text": string;
  "row_detail.colour": string;
}

interface UiResponse {
  variables?: {
    reviewed_paths?: string;
    include_leftovers?: string;
    quit_if_running?: string;
    unlink_brew?: string;
  };
  update: {
    relayout?: boolean;
    ids: {
      header_label: { text: string };
      summary_label: { text: string };
      warning_label: { text: string; hidden: boolean; colour: string };
      leftovers_check?: { checked: boolean; text: string };
      quit_check?: { checked: boolean; enabled: boolean; hidden: boolean };
      brew_check?: { checked: boolean; enabled: boolean; hidden: boolean; text: string };
      artifact_list: { data: { type: string; src: UiRow[] } };
      status_label: { text: string; colour: string };
      run_progress: { hidden: boolean; progress: number };
      uninstall_btn: { text?: string; enabled: boolean };
    };
  };
}

function makePlistXml(entries: Record<string, string>): string {
  const body = Object.entries(entries)
    .map(([k, v]) => `  <key>${k}</key>\n  <string>${v}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}
</dict>
</plist>
`;
}

async function createFakeApp(
  dir: string,
  appFileName: string,
  plist: Record<string, string>,
  embedded?: { relDir: string; name: string; bundleId: string }[],
): Promise<string> {
  const appPath = path.join(dir, appFileName);
  await fs.mkdir(path.join(appPath, "Contents", "MacOS"), { recursive: true });
  await fs.writeFile(path.join(appPath, "Contents", "Info.plist"), makePlistXml(plist));
  await fs.writeFile(path.join(appPath, "Contents", "MacOS", "binary"), "x".repeat(4096));

  if (embedded) {
    for (const ext of embedded) {
      const extDir = path.join(appPath, ext.relDir, ext.name, "Contents");
      await fs.mkdir(extDir, { recursive: true });
      await fs.writeFile(
        path.join(extDir, "Info.plist"),
        makePlistXml({ CFBundleIdentifier: ext.bundleId }),
      );
    }
  }
  return appPath;
}

async function runUiSandboxed(
  homeDir: string,
  action: string,
  includeLeftovers: string,
  quitIfRunning: string,
  unlinkBrew: string,
  appArgs: string[],
  reviewedPaths?: string,
  cwd = UI_DIR,
): Promise<UiResponse> {
  const { stdout, stderr } = await execFileAsync(
    "/usr/bin/sandbox-exec",
    [
      "-p",
      '(version 1) (allow default) (deny process-exec (literal "/usr/bin/osascript") (literal "/usr/bin/du") (literal "/usr/bin/codesign"))',
      path.join(cwd, "scripts", "bridge.sh"),
      action,
      includeLeftovers,
      quitIfRunning,
      unlinkBrew,
      ...appArgs,
      ...(reviewedPaths === undefined ? [] : ["--reviewed-paths", reviewedPaths]),
    ],
    { cwd, env: { ...process.env, HOME: homeDir }, timeout: 10_000 },
  );
  assert.equal(stderr, "");
  return JSON.parse(stdout) as UiResponse;
}

describe("app-uninstaller native binary end-to-end", () => {
  let tmpRoot = "";
  let appsDir = "";
  let homeDir = "";
  let fakeAppPath = "";

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "app-uninstaller-test-"));
    appsDir = path.join(tmpRoot, "Applications");
    homeDir = path.join(tmpRoot, "home");

    await fs.mkdir(appsDir, { recursive: true });
    await fs.mkdir(path.join(homeDir, "Library", "Application Support", "Acme", "Widget"), { recursive: true });
    await fs.mkdir(path.join(homeDir, "Library", "Application Support", "Acme", "UnrelatedApp"), { recursive: true });
    await fs.mkdir(path.join(homeDir, "Library", "Caches", "com.acme.widget"), { recursive: true });
    await fs.mkdir(path.join(homeDir, "Library", "Preferences"), { recursive: true });
    await fs.mkdir(path.join(homeDir, "Library", "Containers", "com.acme.widget.Share"), { recursive: true });
    await fs.mkdir(path.join(homeDir, "Library", "Saved Application State", "com.acme.widget.savedState"), { recursive: true });
    await fs.mkdir(path.join(homeDir, "Library", "LaunchAgents"), { recursive: true });

    fakeAppPath = await createFakeApp(
      appsDir,
      "Acme Widget.app",
      {
        CFBundleDisplayName: "Acme Widget",
        CFBundleName: "AcmeWidget",
        CFBundleIdentifier: "com.acme.widget",
        CFBundleShortVersionString: "1.2.3",
      },
      [
        { relDir: "Contents/PlugIns", name: "Share.appex", bundleId: "com.acme.widget.Share" },
      ],
    );

    await fs.writeFile(path.join(homeDir, "Library", "Preferences", "com.acme.widget.plist"), "plist-data");
    await fs.writeFile(path.join(homeDir, "Library", "Preferences", "com.other.app.plist"), "other-data");
    await fs.writeFile(path.join(homeDir, "Library", "LaunchAgents", "com.acme.widget.agent.plist"), "agent");
    await fs.writeFile(
      path.join(homeDir, "Library", "Application Support", "Acme", "Widget", "db.sqlite"),
      "sqlite-data",
    );
  });

  after(async () => {
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("clears preview and disables uninstall when no app is passed", async () => {
    const resp = await runUiSandboxed(homeDir, "init", "1", "1", "1", []);
    const detail = "No application bundle (.app) was passed.";
    assert.deepEqual(resp, {
      variables: { reviewed_paths: "[]" },
      update: {
        relayout: true,
        ids: {
          header_label: { text: "App Uninstaller" },
          summary_label: { text: detail },
          warning_label: { text: `✗ ${detail}`, hidden: false, colour: "systemRedColor" },
          artifact_list: { data: { type: "basic", src: [] } },
          uninstall_btn: { enabled: false },
          run_progress: { hidden: true, progress: 0 },
          status_label: { text: detail, colour: "systemRedColor" },
        },
      },
    });
  });

  it("rejects non-app directories, regular files, and missing bundles", async () => {
    const regFile = path.join(tmpRoot, "Not A Bundle.app");
    await fs.writeFile(regFile, "not a directory");
    for (const target of [appsDir, regFile, path.join(tmpRoot, "Missing.app")]) {
      const resp = await runUiSandboxed(homeDir, "init", "1", "1", "1", [target]);
      assert.equal(resp.update.ids.header_label.text, "Application Not Found");
      assert.equal(resp.update.ids.uninstall_btn.enabled, false);
    }
  });

  it("blocks protected SIP system apps and Alfred itself", async () => {
    const alfredApp = await createFakeApp(appsDir, "Alfred Fixture.app", {
      CFBundleDisplayName: "Alfred Fixture",
      CFBundleIdentifier: "com.runningwithcrayons.Alfred",
    });
    const sysResp = await runUiSandboxed(homeDir, "init", "1", "0", "0", ["/System/Applications/Calculator.app"]);
    assert.equal(sysResp.update.ids.uninstall_btn.enabled, false);
    assert.match(sysResp.update.ids.warning_label.text, /Protected macOS system application/);

    const alfredResp = await runUiSandboxed(homeDir, "init", "1", "0", "0", [alfredApp]);
    assert.equal(alfredResp.update.ids.uninstall_btn.enabled, false);
    assert.match(alfredResp.update.ids.warning_label.text, /Cannot uninstall Alfred/);

    const link = path.join(tmpRoot, "Calculator Link.app");
    await fs.symlink("/System/Applications/Calculator.app", link);
    const linkResp = await runUiSandboxed(homeDir, "init", "1", "0", "0", [link]);
    assert.equal(linkResp.update.ids.uninstall_btn.enabled, false);
    assert.match(linkResp.update.ids.warning_label.text, /Protected macOS system application/);
  });

  it("scans leftovers accurately without touching sibling vendor folders or unrelated apps", async () => {
    const resp = await runUiSandboxed(homeDir, "init", "1", "0", "0", [fakeAppPath]);
    assert.equal(resp.update.ids.header_label.text, "Uninstall Acme Widget (v1.2.3)");
    assert.equal(resp.update.ids.uninstall_btn.enabled, true);
    const uids = resp.update.ids.artifact_list.data.src.map((r) => r.uid).sort();
    assert.deepEqual(
      uids,
      [
        fakeAppPath,
        path.join(homeDir, "Library", "Application Support", "Acme", "Widget"),
        path.join(homeDir, "Library", "Caches", "com.acme.widget"),
        path.join(homeDir, "Library", "Containers", "com.acme.widget.Share"),
        path.join(homeDir, "Library", "LaunchAgents", "com.acme.widget.agent.plist"),
        path.join(homeDir, "Library", "Preferences", "com.acme.widget.plist"),
        path.join(homeDir, "Library", "Saved Application State", "com.acme.widget.savedState"),
      ].sort(),
    );
  });

  it("shows a cache created after preview before allowing uninstall and surfaces failures safely", async () => {
    const app = await createFakeApp(appsDir, "Preview Fixture.app", {
      CFBundleIdentifier: "sh.kau.tests.preview-fixture",
    });
    const cache = path.join(homeDir, "Library", "Caches", "sh.kau.tests.preview-fixture");
    const preview = await runUiSandboxed(homeDir, "init", "1", "0", "0", [app]);
    assert.deepEqual(preview.update.ids.artifact_list.data.src.map((row) => row.uid), [app]);

    await fs.writeFile(cache, "cache");
    const withoutCache = await runUiSandboxed(homeDir, "refresh", "0", "0", "0", [app]);
    assert.equal(withoutCache.update.ids.summary_label.text, "sh.kau.tests.preview-fixture · 1 item · 0 B total");

    const first = await runUiSandboxed(homeDir, "uninstall", "1", "0", "0", [app], preview.variables?.reviewed_paths);
    assert.deepEqual(
      first.update.ids.artifact_list.data.src.map((row) => [row.uid, row["row_title.text"]]),
      [
        [app, "[Application]  Preview Fixture.app"],
        [cache, "[Caches]  sh.kau.tests.preview-fixture"],
      ],
    );
    assert.deepEqual(first.update.ids.artifact_list.data.src[1], {
      uid: cache,
      "row_title.text": "[Caches]  sh.kau.tests.preview-fixture",
      "row_detail.text": "~/Library/Caches/sh.kau.tests.preview-fixture · 5 B · Bundle ID",
      "row_detail.colour": "secondaryLabelColor",
    });
    assert.equal(first.update.ids.summary_label.text, "sh.kau.tests.preview-fixture · 2 items · 5 B total");
    assert.deepEqual(first.update.ids.status_label, {
      text: "Review the updated list before pressing ↩︎ to uninstall.",
      colour: "secondaryLabelColor",
    });
    assert.deepEqual(first.update.ids.run_progress, { hidden: true, progress: 0 });
    assert.deepEqual(first.update.ids.uninstall_btn, { text: "Move 2 items to Trash", enabled: true });

    // Sandbox blocks Finder so we observe failure & Retry Failed state safely without touching Trash.
    const second = await runUiSandboxed(homeDir, "uninstall", "1", "0", "0", [app], first.variables?.reviewed_paths);
    assert.deepEqual(second.update.ids.status_label, { text: "2 failed", colour: "systemRedColor" });
    assert.deepEqual(second.update.ids.artifact_list.data.src.map((row) => row.uid), [app, cache]);
    const failedCache = second.update.ids.artifact_list.data.src[1];
    assert.equal(failedCache["row_title.text"], "[Caches]  sh.kau.tests.preview-fixture");
    assert.match(failedCache["row_detail.text"], /^✗ .+ · ~\/Library\/Caches\/sh\.kau\.tests\.preview-fixture$/);
    assert.equal(failedCache["row_detail.colour"], "systemRedColor");
    assert.deepEqual(second.update.ids.run_progress, { hidden: true, progress: 1 });
    assert.deepEqual(second.update.ids.uninstall_btn, { text: "Retry Failed", enabled: true });
  });

  it("wires info.plist directly to the native binary and removes node/mole routing", async () => {
    const spacedParent = path.join(tmpRoot, "Application Support", "Alfred Workflow");
    await fs.mkdir(spacedParent, { recursive: true });
    const symlinkWorkflow = path.join(spacedParent, "linked-workflow");
    await fs.symlink(WORKFLOW_DIR, symlinkWorkflow);

    const homeApplications = path.join(homeDir, "Applications");
    await fs.mkdir(homeApplications, { recursive: true });
    const listedApp = path.join(homeApplications, "Acme Widget.app");
    await fs.symlink(fakeAppPath, listedApp);

    const { stdout: objectsJson } = await execFileAsync("/usr/bin/plutil", [
      "-extract",
      "objects",
      "json",
      "-o",
      "-",
      path.join(symlinkWorkflow, "info.plist"),
    ]);
    const objects = JSON.parse(objectsJson) as { type: string; config: { script?: string } }[];
    const listScript = objects.find((o) => o.type === "alfred.workflow.input.scriptfilter")?.config.script;
    assert.equal(listScript, "exec ./bin/app-uninstaller list");
    assert.equal(objects.find((o) => o.type === "alfred.workflow.action.terminalcommand"), undefined);
    assert.equal(objects.find((o) => o.type === "alfred.workflow.utility.conditional"), undefined);
    assert.equal(objects.find((o) => o.type === "alfred.workflow.action.script"), undefined);

    const { stdout: listOut } = await execFileAsync("/bin/sh", ["-c", listScript!], {
      cwd: symlinkWorkflow,
      env: { ...process.env, HOME: homeDir },
      timeout: 10_000,
    });
    const listJson = JSON.parse(listOut) as {
      items?: { uid: string; title: string; type: string; arg: string }[];
    };
    const item = listJson.items?.find(({ uid }) => uid === listedApp);
    assert.ok(item);
    assert.deepEqual(
      { title: item.title, type: item.type, arg: item.arg },
      { title: "Acme Widget", type: "file", arg: listedApp },
    );
    // Ensure /Volumes/Macintosh HD does not duplicate /Applications entries.
    const uids = listJson.items?.map((i) => i.uid) ?? [];
    assert.equal(uids.length, new Set(uids).size);
    assert.equal(uids.some((u) => u.startsWith("/Volumes/Macintosh HD/")), false);

    const bridgeJson = await runUiSandboxed(
      homeDir,
      "init",
      "1",
      "1",
      "1",
      [fakeAppPath],
      undefined,
      path.join(symlinkWorkflow, "uninstall.alfredui"),
    );
    assert.equal(bridgeJson.update.ids.header_label.text, "Uninstall Acme Widget (v1.2.3)");

    const { stdout: configJson } = await execFileAsync("/usr/bin/plutil", [
      "-extract",
      "userconfigurationconfig",
      "json",
      "-o",
      "-",
      path.join(symlinkWorkflow, "info.plist"),
    ]);
    const configs = JSON.parse(configJson) as { variable: string }[];
    assert.deepEqual(configs.map((c) => c.variable), ["keyword"]);
  });

  it("handles unknown subcommands cleanly with valid Alfred JSON", async () => {
    const { stdout } = await execFileAsync(BINARY, ["bogus"], { timeout: 5_000 });
    const parsed = JSON.parse(stdout) as { items: { title: string; valid: boolean }[] };
    assert.equal(parsed.items[0].valid, false);
  });
});

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
import { buildRoutePayload } from "../workflow/bin/route_uninstall.ts";
import { buildResponse, parseAppPath, parseBool } from "../workflow/bin/ui_bridge.ts";
import { executeUninstall, type ExecutionPorts } from "../workflow/lib/executor.ts";
import {
  buildMatchKeys,
  buildUninstallPlan,
  deduplicateArtifacts,
  matchEntryName,
} from "../workflow/lib/matcher.ts";
import {
  buildMoleUninstallCommand,
  decideUninstallRoute,
  findMoleBinary,
  isMoleDiscoverableAppPath,
  parseMoleDataMode,
  parseUninstallEngine,
  resolveUninstallRoute,
} from "../workflow/lib/mole.ts";
import {
  classifyAppProtection,
  formatBytes,
  shortenHome,
  type AppBundle,
  type DiscoveredArtifact,
  type ItemOutcome,
} from "../workflow/lib/model.ts";
import {
  inspectAppBundle,
  listInstalledApps,
  parseEntitlementsAppGroups,
} from "../workflow/lib/probe.ts";
import { scanLeftovers } from "../workflow/lib/scanner.ts";

function fixtureAppPath(p: `/${string}.app`): AppBundle["path"] {
  assert.equal(path.resolve(p), p);
  // The pure tests supply the directory that inspection would have accepted.
  return p as AppBundle["path"];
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

describe("model helpers and protection rules", () => {
  it("blocks SIP system apps and Alfred itself", () => {
    assert.equal(classifyAppProtection("/System/Applications/Notes.app", "com.apple.Notes").kind, "system");
    assert.equal(classifyAppProtection("/usr///", null).kind, "none");
    assert.equal(classifyAppProtection("/Applications/Alfred 6.app", "com.runningwithcrayons.Alfred").kind, "self");
    assert.equal(classifyAppProtection("/Applications/Alfred 6.app", "com.runningwithcrayons.Alfred.Preview").kind, "self");
    assert.equal(classifyAppProtection("/Applications/Companion.app", "com.runningwithcrayons.AlfredCompanion").kind, "none");
    assert.equal(classifyAppProtection("/Applications/Slack.app", "com.tinyspeck.slackmacgap").kind, "none");
  });

  it("formats bytes and shortens home paths", () => {
    assert.equal(formatBytes(0), "0 B");
    assert.equal(formatBytes(512), "512 B");
    assert.equal(formatBytes(1500), "1.5 KB");
    assert.equal(formatBytes(12_500_000), "12.5 MB");
    assert.equal(shortenHome("/Users/kg/Library/Caches/foo", "/Users/kg"), "~/Library/Caches/foo");
    assert.equal(shortenHome("/Users/kg/Library/Caches/foo", "/Users/kg///"), "~/Library/Caches/foo");
    assert.equal(shortenHome("/Library/Caches/foo", "/"), "/Library/Caches/foo");
    assert.equal(shortenHome("/Library/Caches/foo", ""), "/Library/Caches/foo");
    assert.equal(shortenHome("/Library/Caches/foo", "/Users/kg"), "/Library/Caches/foo");
  });

  it("parses entitlements app groups XML", () => {
    const xml = `
      <dict>
        <key>com.apple.security.application-groups</key>
        <array>
          <string>group.com.example.widget</string>
          <string>ABC1234567.com.example.shared</string>
        </array>
      </dict>
    `;
    assert.deepEqual(parseEntitlementsAppGroups(xml), [
      "group.com.example.widget",
      "ABC1234567.com.example.shared",
    ]);
  });

  it("parses Alfred UI args cleanly", () => {
    assert.equal(parseBool("1"), true);
    assert.equal(parseBool("0"), false);
    assert.equal(parseBool("", true), true);
    assert.equal(parseAppPath(['["/Applications/Slack.app"]']), "/Applications/Slack.app");
    assert.equal(parseAppPath(["/Applications/Foo.app\t/Applications/Bar.app"]), "/Applications/Foo.app");
    assert.equal(parseAppPath([]), null);
  });
});

describe("pure matcher rules", () => {
  const sampleApp: AppBundle = {
    path: fixtureAppPath("/Applications/Acme Studio.app"),
    name: "Acme Studio",
    bundleName: "AcmeStudio",
    executableName: "AcmeStudio",
    bundleId: "com.acme.studio",
    version: "2.4.1",
    embeddedBundleIds: ["com.acme.studio.ShareExtension", "com.acme.helper"],
    appGroups: ["TEAM123.com.acme.shared"],
    sizeBytes: 50_000_000,
    isRunning: false,
    homebrewCask: null,
    protection: { kind: "none" },
  };
  const keys = buildMatchKeys(sampleApp);

  it("matches bundle ID, embedded extension IDs, app groups, and exact app names", () => {
    assert.equal(matchEntryName("com.acme.studio.plist", "preferences", keys)?.reason, "Bundle ID");
    assert.equal(matchEntryName("com.acme.studio.savedState", "saved_state", keys)?.reason, "Bundle ID");
    assert.equal(matchEntryName("com.acme.studio.ShareExtension", "containers", keys)?.reason, "Embedded Extension");
    assert.equal(matchEntryName("com.acme.helper.plist", "launch_agents", keys)?.reason, "Embedded Extension");
    assert.equal(matchEntryName("TEAM123.com.acme.shared", "group_containers", keys)?.reason, "App Group");
    assert.equal(matchEntryName("Acme Studio", "application_support", keys)?.reason, "App Name");
    assert.equal(matchEntryName("AcmeStudio-2026-01-01.ips", "logs", keys)?.reason, "App Name");
  });

  it("matches qualified names only in supported categories and report formats", () => {
    const named = { ...sampleApp, name: " Pretty Name ", bundleName: " Internal ", executableName: "Worker" };
    const nameKeys = buildMatchKeys(named);
    assert.equal(matchEntryName("pretty NAME", "application_support", nameKeys)?.reason, "App Name");
    assert.equal(matchEntryName("Internal.plist", "preferences", nameKeys)?.reason, "App Name");
    assert.equal(matchEntryName("ACME STUDIO", "caches", nameKeys)?.reason, "App Name");
    assert.equal(matchEntryName("Worker_2026-01-01.ips", "logs", nameKeys)?.reason, "App Name");
    assert.equal(matchEntryName("Worker_2026-01-01.ips", "caches", nameKeys), null);
    assert.equal(matchEntryName("Pretty Name", "launch_agents", nameKeys), null);
    const shortName = buildMatchKeys({ ...named, bundleName: " AB " });
    assert.equal(matchEntryName("ab.plist", "preferences", shortName), null);
  });

  it("matches qualified app group tokens exactly or at a dot boundary", () => {
    const groupKeys = buildMatchKeys({ ...sampleApp, appGroups: [" ShareD ", " abcd "] });
    assert.equal(matchEntryName("SHARED", "group_containers", groupKeys)?.reason, "App Group");
    assert.equal(matchEntryName("shared.vendor-state", "preferences", groupKeys)?.reason, "App Group");
    assert.equal(matchEntryName("shared-vendor-state", "group_containers", groupKeys), null);
    assert.equal(matchEntryName("abcd", "group_containers", groupKeys), null);
  });

  it("qualifies bundle IDs before matching and treats a primary ID as primary", () => {
    const mixedKeys = buildMatchKeys({
      ...sampleApp,
      bundleId: " CoM.ACME.StUdIo ",
      embeddedBundleIds: ["com.acme.studio", " COM.Acme.Helper ", "ab.cd"],
    });
    assert.equal(matchEntryName("com.acme.studio.plist", "preferences", mixedKeys)?.reason, "Bundle ID");
    assert.equal(matchEntryName("com.acme.helper.plist", "preferences", mixedKeys)?.reason, "Embedded Extension");
    assert.equal(matchEntryName("ab.cd.plist", "preferences", mixedKeys), null);
    for (const id of ["ab.c", "ab.cd", "undotted", "   "]) {
      const withoutId = buildMatchKeys({ ...sampleApp, bundleId: id });
      assert.equal(matchEntryName(`${id.trim()}.plist`, "preferences", withoutId), null, id);
    }
    const twoSegments = buildMatchKeys({ ...sampleApp, bundleId: " AB.Cdef " });
    assert.equal(matchEntryName("ab.cdef.plist", "preferences", twoSegments)?.reason, "Bundle ID");
  });

  it("rejects other bundle IDs that contain a known bundle ID", () => {
    const siblings = [
      ["com.acme.studio.pro.plist", "preferences"],
      ["com.acme.studio-pro.plist", "preferences"],
      ["com.acme.studio-pro.ips", "logs"],
      ["com.acme.studio.ShareExtension.beta.plist", "preferences"],
      ["org.other.com.acme.studio", "containers"],
      ["org.other.com.acme.studio.plist", "preferences"],
      ["com.acme.studio.savedState", "containers"],
      ["com.acme.studio.savedState", "caches"],
    ] as const;
    for (const [entry, category] of siblings) {
      assert.equal(matchEntryName(entry, category, keys), null, entry);
    }
  });

  it("rejects unrelated apps, generic names, and Alfred files", () => {
    assert.equal(matchEntryName("com.acme.otherapp.plist", "preferences", keys), null);
    assert.equal(matchEntryName("com.acme.studioplus.plist", "preferences", keys), null);
    assert.equal(matchEntryName("Acme", "application_support", keys), null);
    const alfredExtensionKeys = buildMatchKeys({
      ...sampleApp,
      embeddedBundleIds: ["com.runningwithcrayons.Alfred", "example.com.runningwithcrayons.Alfred"],
    });
    assert.equal(matchEntryName("com.runningwithcrayons.Alfred.plist", "preferences", alfredExtensionKeys), null);
    assert.equal(matchEntryName("example.com.runningwithcrayons.Alfred.plist", "preferences", alfredExtensionKeys), null);

    const genericApp: AppBundle = {
      ...sampleApp,
      path: fixtureAppPath("/Applications/Code.app"),
      name: "Code",
      bundleName: "Code",
      executableName: "Code",
      bundleId: "com.microsoft.VSCode",
      embeddedBundleIds: [],
      appGroups: [],
    };
    const genericKeys = buildMatchKeys(genericApp);
    // "Code" is in the generic blocklist so it must not match arbitrary folders named "Code"
    assert.equal(matchEntryName("Code", "application_support", genericKeys), null);
    assert.equal(matchEntryName("com.microsoft.VSCode.plist", "preferences", genericKeys)?.reason, "Bundle ID");
  });

  it("recommends an official uninstaller only for system daemons and extensions", () => {
    const config = { includeLeftovers: true, quitIfRunning: false, unlinkHomebrewCask: false };
    const admin = "Includes system-level items in /Library — Finder may prompt for Touch ID or password.";
    const official = "System daemon or extension detected — check if the vendor provides an official uninstaller.";
    const cases = [
      ["/Library/LaunchDaemons/com.acme.studio.plist", "launch_agents", [admin, official]],
      ["/Library/Extensions/com.acme.studio", "extensions", [admin, official]],
      ["/Library/LaunchAgents/com.acme.studio.plist", "launch_agents", [admin]],
      ["/Library/ExtensionsBackup/com.acme.studio", "extensions", [admin]],
      ["/Volumes/Other/Library/Extensions/com.acme.studio", "extensions", [admin]],
    ] as const;
    for (const [path, category, expected] of cases) {
      const artifact = { path, category, sizeBytes: 1, matchReason: "Bundle ID", requiresAdmin: true };
      assert.deepEqual(buildUninstallPlan(sampleApp, [artifact], config).warnings, expected, path);
    }
  });

  it("deduplicates nested child paths and orders by category", () => {
    const items: DiscoveredArtifact[] = [
      { path: "/Users/kg/Library/Caches/com.acme.studio/sub/file", category: "caches", sizeBytes: 100, matchReason: "Bundle ID", requiresAdmin: false },
      { path: "/Users/kg/Library/Caches/com.acme.studio", category: "caches", sizeBytes: 60_000_000, matchReason: "Bundle ID", requiresAdmin: false },
      { path: "/Applications/Acme Studio.app", category: "app", sizeBytes: 50_000, matchReason: "Application Bundle", requiresAdmin: false },
    ];
    const deduped = deduplicateArtifacts(items);
    assert.deepEqual(deduped.map(({ path, category }) => ({ path, category })), [
      { path: "/Applications/Acme Studio.app", category: "app" },
      { path: "/Users/kg/Library/Caches/com.acme.studio", category: "caches" },
    ]);
  });

  it("deduplicates by slash-delimited paths without changing the raw-length order", () => {
    const item = { category: "caches", sizeBytes: 1, matchReason: "Bundle ID", requiresAdmin: false } as const;
    const paths = (...values: string[]) => values.map((path) => ({ ...item, path }));
    const deduped = deduplicateArtifacts(paths("/sample/app/", "/sample/app", "/sample/app/child", "/sample/app-other"));
    assert.deepEqual(deduped.map(({ path }) => path), ["/sample/app", "/sample/app-other"]);
    assert.deepEqual(deduplicateArtifacts(paths("/sample/app////////", "/sample/app/child")).map(({ path }) => path),
      ["/sample/app", "/sample/app/child"]);
    assert.deepEqual(deduplicateArtifacts(paths("/", "/absolute", "relative")).map(({ path }) => path),
      ["", "relative"]);
  });
});

describe("disposable-fixture inspection, scanning, and execution", () => {
  let tmpRoot = "";
  let appsDir = "";
  let homeDir = "";
  let sysLibDir = "";
  let caskroomDir = "";
  let fakeAppPath = "";

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "app-uninstaller-test-"));
    appsDir = path.join(tmpRoot, "Applications");
    homeDir = path.join(tmpRoot, "home");
    sysLibDir = path.join(tmpRoot, "SystemLibrary");
    caskroomDir = path.join(tmpRoot, "Caskroom");

    await fs.mkdir(appsDir, { recursive: true });
    await fs.mkdir(path.join(homeDir, "Library", "Application Support", "Acme", "Widget"), { recursive: true });
    await fs.mkdir(path.join(homeDir, "Library", "Application Support", "Acme", "UnrelatedApp"), { recursive: true });
    await fs.mkdir(path.join(homeDir, "Library", "Caches", "com.acme.widget"), { recursive: true });
    await fs.mkdir(path.join(homeDir, "Library", "Preferences"), { recursive: true });
    await fs.mkdir(path.join(homeDir, "Library", "Containers", "com.acme.widget.Share"), { recursive: true });
    await fs.mkdir(path.join(homeDir, "Library", "Saved Application State", "com.acme.widget.savedState"), { recursive: true });
    await fs.mkdir(path.join(homeDir, "Library", "LaunchAgents"), { recursive: true });
    await fs.mkdir(path.join(sysLibDir, "LaunchDaemons"), { recursive: true });
    await fs.mkdir(path.join(caskroomDir, "acme-widget", "1.0"), { recursive: true });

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

    // Unrelated app in same dir to ensure listInstalledApps and scanner keep them separate
    await createFakeApp(appsDir, "0 Other App.app", {
      CFBundleDisplayName: "Other App",
      CFBundleIdentifier: "com.other.app",
    });

    // Leftover files for Acme Widget + unrelated decoy files
    await fs.writeFile(path.join(homeDir, "Library", "Preferences", "com.acme.widget.plist"), "plist-data");
    await fs.writeFile(path.join(homeDir, "Library", "Preferences", "com.other.app.plist"), "other-data");
    await fs.writeFile(path.join(homeDir, "Library", "LaunchAgents", "com.acme.widget.agent.plist"), "agent");
    await fs.writeFile(path.join(sysLibDir, "LaunchDaemons", "com.acme.widget.daemon.plist"), "daemon");
    await fs.writeFile(
      path.join(homeDir, "Library", "Application Support", "Acme", "Widget", "db.sqlite"),
      "sqlite-data",
    );
    await fs.symlink(fakeAppPath, path.join(caskroomDir, "acme-widget", "1.0", "Acme Widget.app"));
  });

  after(async () => {
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("inspects bundle metadata, embedded extensions, and Homebrew Cask", async () => {
    const app = await inspectAppBundle(fakeAppPath, {
      caskroomDirs: [caskroomDir],
      checkRunning: false,
      checkEntitlements: false,
    });
    assert.ok(app);
    assert.equal(app.name, "Acme Widget");
    assert.equal(app.bundleId, "com.acme.widget");
    assert.equal(app.version, "1.2.3");
    assert.deepEqual(app.embeddedBundleIds, ["com.acme.widget.Share"]);
    assert.equal(app.homebrewCask, "acme-widget");
    assert.ok(app.sizeBytes > 0);
  });

  it("rejects a non-app directory, a regular file and a missing bundle", async () => {
    const file = path.join(tmpRoot, "Not A Bundle.app");
    await fs.writeFile(file, "not a directory");
    assert.equal(await inspectAppBundle(appsDir), null);
    assert.equal(await inspectAppBundle(file), null);
    assert.equal(await inspectAppBundle(path.join(tmpRoot, "Missing.app")), null);
  });

  it("matches a Cask symlink to the inspected absolute app path", async () => {
    const versionDir = path.join(tmpRoot, "Caskroom links", "linked-widget", "1.0");
    await fs.mkdir(versionDir, { recursive: true });
    await fs.symlink(path.relative(versionDir, fakeAppPath), path.join(versionDir, "Acme Widget.app"));
    const app = await inspectAppBundle(`${appsDir}/../${path.basename(appsDir)}/Acme Widget.app/`, {
      caskroomDirs: [path.join(tmpRoot, "Caskroom links")],
      checkRunning: false,
      checkEntitlements: false,
    });
    assert.equal(app?.path, fakeAppPath);
    assert.equal(app.homebrewCask, "linked-widget");
  });

  it("recognizes a running process by its inspected app path", async () => {
    const executable = path.join(fakeAppPath, "Contents", "MacOS", "binary");
    const processFixture = spawn(process.execPath, ["-e", "process.stdout.write('ready'); process.stdin.resume()", executable]);
    const exited = once(processFixture, "exit");
    try {
      await once(processFixture.stdout, "data");
      const options = { caskroomDirs: [], checkEntitlements: false };
      assert.equal((await inspectAppBundle(`${fakeAppPath}/`, options))?.isRunning, true);
      assert.equal((await inspectAppBundle(`${fakeAppPath}/`, { ...options, checkRunning: false }))?.isRunning, false);
    } finally {
      processFixture.stdin.end();
      await exited;
    }
  });

  it("lists unprotected installed apps sorted by name", async () => {
    await createFakeApp(appsDir, "Alfred Fixture.app", {
      CFBundleDisplayName: "Alfred Fixture",
      CFBundleIdentifier: "com.runningwithcrayons.Alfred",
    });
    const apps = await listInstalledApps([appsDir]);
    assert.deepEqual(
      apps.map(({ name, path }) => ({ name, path })),
      [
        { name: "Acme Widget", path: fakeAppPath },
        { name: "Other App", path: path.join(appsDir, "0 Other App.app") },
      ],
    );
  });

  it("reports the same app identity in discovery and inspection", async () => {
    const dir = path.join(tmpRoot, "Identity Fixtures");
    const display = await createFakeApp(dir, "Filename.app", {
      CFBundleDisplayName: " Display Name ",
      CFBundleName: "Bundle Name",
      CFBundleIdentifier: " org.example.display ",
      CFBundleShortVersionString: " 2.0 ",
      CFBundleVersion: "2026",
    });
    const bundle = await createFakeApp(dir, "Another Filename.app", {
      CFBundleDisplayName: "  ",
      CFBundleName: " Fallback Bundle Name ",
      CFBundleShortVersionString: "  ",
      CFBundleVersion: " 42 ",
    });
    const missing = path.join(dir, "No Metadata.app");
    await fs.mkdir(missing);
    const expected = [
      { path: display, name: "Display Name", bundleId: "org.example.display", version: "2.0" },
      { path: bundle, name: "Fallback Bundle Name", bundleId: null, version: "42" },
      { path: missing, name: "No Metadata", bundleId: null, version: null },
    ];
    const listed = await listInstalledApps([dir]);
    for (const identity of expected) {
      assert.deepEqual(listed.find((item) => item.path === identity.path), identity);
      const app = await inspectAppBundle(identity.path, {
        caskroomDirs: [], checkRunning: false, checkEntitlements: false,
      });
      assert.ok(app);
      const { path: appPath, name, bundleId, version } = app;
      assert.deepEqual({ path: appPath, name, bundleId, version }, identity);
    }
  });

  it("blocks a symlink to a protected system app in discovery and inspection", async () => {
    const linkDir = path.join(tmpRoot, "System App Links");
    await fs.mkdir(linkDir);
    const link = path.join(linkDir, "Calculator Link.app");
    await fs.symlink("/System/Applications/Calculator.app", link);

    const apps = await listInstalledApps([linkDir]);
    const app = await inspectAppBundle(link, {
      caskroomDirs: [],
      checkRunning: false,
      checkEntitlements: false,
    });
    assert.deepEqual({ paths: apps.map(({ path }) => path), inspectedPath: app?.path, protection: app?.protection }, {
      paths: [],
      inspectedPath: link,
      protection: { kind: "system", reason: "Protected macOS system application (SIP-protected)" },
    });
  });

  it("scans leftovers accurately without touching sibling vendor apps or unrelated apps", async () => {
    const app = await inspectAppBundle(fakeAppPath, {
      caskroomDirs: [caskroomDir],
      checkRunning: false,
      checkEntitlements: false,
    });
    assert.ok(app);

    const leftovers = await scanLeftovers(app, { homeDir, systemLibraryDir: sysLibDir });
    const preference = path.join(homeDir, "Library", "Preferences", "com.acme.widget.plist");
    const daemon = path.join(sysLibDir, "LaunchDaemons", "com.acme.widget.daemon.plist");
    assert.deepEqual(leftovers.map(({ path }) => path).sort(), [
      path.join(homeDir, "Library", "Application Support", "Acme", "Widget"),
      path.join(homeDir, "Library", "Caches", "com.acme.widget"),
      path.join(homeDir, "Library", "Containers", "com.acme.widget.Share"),
      path.join(homeDir, "Library", "LaunchAgents", "com.acme.widget.agent.plist"),
      preference,
      path.join(homeDir, "Library", "Saved Application State", "com.acme.widget.savedState"),
      daemon,
    ].sort());

    const details = leftovers
      .filter(({ path }) => path === preference || path === daemon)
      .map(({ path, category, matchReason, requiresAdmin }) => [path, { category, matchReason, requiresAdmin }]);
    assert.deepEqual(Object.fromEntries(details), {
      [preference]: { category: "preferences", matchReason: "Bundle ID", requiresAdmin: false },
      [daemon]: { category: "launch_agents", matchReason: "Bundle ID", requiresAdmin: true },
    });
  });

  it("discovers extensions in the configured system Library", async () => {
    const app = await inspectAppBundle(fakeAppPath, { caskroomDirs: [], checkRunning: false, checkEntitlements: false });
    assert.ok(app);
    const systemLibraryDir = path.join(tmpRoot, "Extension Fixture Library");
    const extensions = path.join(systemLibraryDir, "Extensions");
    await fs.mkdir(extensions, { recursive: true });
    const extension = path.join(extensions, "com.acme.widget.Share");
    await fs.writeFile(extension, "extension");
    assert.deepEqual(await scanLeftovers(app, { homeDir: systemLibraryDir, systemLibraryDir }), [{
      path: extension, category: "extensions", sizeBytes: 9, matchReason: "Embedded Extension", requiresAdmin: true,
    }]);
  });

  it("finds a qualified vendor pair without broadening the scan", async () => {
    const inspected = await inspectAppBundle(fakeAppPath, { caskroomDirs: [], checkRunning: false, checkEntitlements: false });
    assert.ok(inspected);
    const isolated = path.join(tmpRoot, "ID Vendor Fixture");
    const expected = path.join(isolated, "Library", "Application Support", "LABSite", "CustomTool");
    for (const dir of [
      expected,
      path.join(isolated, "Library", "Application Support", "LABSite", "OtherTool"),
      path.join(isolated, "Library", "Application Support", "AB", "CustomTool"),
      path.join(isolated, "Library", "Application Support", "LABSite", "ID"),
      path.join(isolated, "Library", "Application Support", "LABSite", "Code"),
      path.join(isolated, "Library", "Preferences", "LABSite", "CustomTool"),
    ]) {
      await fs.mkdir(dir, { recursive: true });
    }
    const options = { homeDir: isolated, systemLibraryDir: isolated };
    const app = { ...inspected, bundleId: " org.LabSite.CuStOmToOl " };
    const leftovers = await scanLeftovers(app, options);
    assert.deepEqual(leftovers.map(({ path, matchReason }) => [path, matchReason]), [[expected, "Vendor/App Folder"]]);
    for (const name of ["AB CustomTool", "LABSite ID", "LABSite Code"]) {
      assert.deepEqual(await scanLeftovers({ ...inspected, name }, options), [], name);
    }
  });

  it("executes uninstall plan through ports, handling quit, trash, and Homebrew unlink", async () => {
    const app = await inspectAppBundle(fakeAppPath, {
      caskroomDirs: [caskroomDir],
      checkRunning: false,
      checkEntitlements: false,
    });
    assert.ok(app);

    const runningApp: AppBundle = { ...app, isRunning: true };
    const leftovers = await scanLeftovers(runningApp, { homeDir, systemLibraryDir: sysLibDir });
    const config = { includeLeftovers: true, quitIfRunning: true, unlinkHomebrewCask: true };
    const plan = buildUninstallPlan(runningApp, leftovers, config);

    let quitCalled = false;
    let trashedPaths: string[] = [];
    let unlinkedToken: string | null = null;

    const fakePorts: ExecutionPorts = {
      quitApp: async () => {
        quitCalled = true;
        return true;
      },
      trashPaths: async (paths): Promise<ItemOutcome[]> => {
        trashedPaths = [...paths];
        return paths.map((p) => ({ path: p, status: "trashed", message: "Moved to Trash" }));
      },
      unlinkCask: async (token) => {
        unlinkedToken = token;
        return { ok: true, error: null };
      },
      pathExists: async () => true,
    };

    const result = await executeUninstall(plan, config, fakePorts);
    assert.equal(quitCalled, true);
    assert.equal(result.quitAttempted, true);
    assert.equal(result.quitSucceeded, true);
    assert.equal(result.brewUnlinked, true);
    assert.equal(unlinkedToken, "acme-widget");
    const expectedPaths = [
      fakeAppPath,
      path.join(homeDir, "Library", "Application Support", "Acme", "Widget"),
      path.join(homeDir, "Library", "Caches", "com.acme.widget"),
      path.join(homeDir, "Library", "Containers", "com.acme.widget.Share"),
      path.join(homeDir, "Library", "LaunchAgents", "com.acme.widget.agent.plist"),
      path.join(homeDir, "Library", "Preferences", "com.acme.widget.plist"),
      path.join(homeDir, "Library", "Saved Application State", "com.acme.widget.savedState"),
      path.join(sysLibDir, "LaunchDaemons", "com.acme.widget.daemon.plist"),
    ].sort();
    assert.deepEqual(trashedPaths.sort(), expectedPaths);
    assert.deepEqual(
      result.outcomes.slice().sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
      expectedPaths.map((path) => ({ path, status: "trashed", message: "Moved to Trash" })),
    );
  });

  it("reports that the app must be quit before retrying removal", async () => {
    const app = await inspectAppBundle(fakeAppPath, { checkRunning: false, checkEntitlements: false });
    assert.ok(app);
    const config = { includeLeftovers: false, quitIfRunning: true, unlinkHomebrewCask: false };
    const plan = buildUninstallPlan({ ...app, isRunning: true }, [], config);
    const result = await executeUninstall(plan, config, {
      quitApp: async () => false,
      trashPaths: async () => [],
      unlinkCask: async () => ({ ok: true, error: null }),
      pathExists: async () => true,
    });
    assert.deepEqual(result.outcomes, [{
      path: fakeAppPath,
      status: "error",
      message: "App did not quit — quit it manually and retry",
    }]);
  });

  it("reports planned items that disappeared before trashing as already removed", async () => {
    const app = await inspectAppBundle(fakeAppPath, { caskroomDirs: [], checkRunning: false, checkEntitlements: false });
    assert.ok(app);
    const config = { includeLeftovers: false, quitIfRunning: false, unlinkHomebrewCask: false };
    let trashed: readonly string[] | null = null;
    const result = await executeUninstall(buildUninstallPlan(app, [], config), config, {
      quitApp: async () => true,
      trashPaths: async (paths) => {
        trashed = paths;
        return [];
      },
      unlinkCask: async () => ({ ok: true, error: null }),
      pathExists: async () => false,
    });
    assert.deepEqual(trashed, []);
    assert.deepEqual(result.outcomes, [{ path: fakeAppPath, status: "skipped", message: "Already removed" }]);
  });

  it("skips Homebrew unlink when no Cask was detected", async () => {
    const app = await inspectAppBundle(fakeAppPath, { caskroomDirs: [], checkRunning: false, checkEntitlements: false });
    assert.ok(app);
    assert.equal(app.homebrewCask, null);
    const config = { includeLeftovers: false, quitIfRunning: false, unlinkHomebrewCask: true };
    let unlinkCalled = false;
    const result = await executeUninstall(buildUninstallPlan(app, [], config), config, {
      quitApp: async () => true,
      trashPaths: async (paths) => paths.map((p) => ({ path: p, status: "trashed", message: "Moved to Trash" })),
      unlinkCask: async () => {
        unlinkCalled = true;
        return { ok: true, error: null };
      },
      pathExists: async () => true,
    });
    assert.equal(unlinkCalled, false);
    assert.equal(result.brewUnlinked, false);
  });

  it("refuses to uninstall protected apps", async () => {
    const protectedApp: AppBundle = {
      path: fixtureAppPath("/System/Applications/Notes.app"),
      name: "Notes",
      bundleName: "Notes",
      executableName: "Notes",
      bundleId: "com.apple.Notes",
      version: "4.11",
      embeddedBundleIds: [],
      appGroups: [],
      sizeBytes: 1000,
      isRunning: false,
      homebrewCask: null,
      protection: classifyAppProtection("/System/Applications/Notes.app", "com.apple.Notes"),
    };
    const config = { includeLeftovers: true, quitIfRunning: true, unlinkHomebrewCask: false };
    const plan = buildUninstallPlan(protectedApp, [], config);
    assert.ok(plan.blockingError);

    let trashCalled = false;
    const result = await executeUninstall(plan, config, {
      quitApp: async () => true,
      trashPaths: async () => {
        trashCalled = true;
        return [];
      },
      unlinkCask: async () => ({ ok: true, error: null }),
      pathExists: async () => true,
    });
    assert.equal(trashCalled, false);
    assert.equal(result.outcomes[0].status, "error");
  });

  async function runReview(
    action: string,
    appPath: string,
    reviewedPaths?: string,
    includeLeftovers = "1",
  ) {
    const { stdout, stderr } = await execFileAsync(
      "/usr/bin/sandbox-exec",
      [
        // Keep the app directory size independent of disk allocation and block layout.
        "-p", '(version 1) (allow default) (deny process-exec (literal "/usr/bin/osascript") (literal "/usr/bin/du"))',
        "/bin/sh", "./scripts/bridge.sh", action, includeLeftovers, "0", "0", appPath,
        ...(reviewedPaths === undefined ? [] : ["--reviewed-paths", reviewedPaths]),
      ],
      { cwd: "app-uninstaller/workflow/uninstall.alfredui", env: { ...process.env, HOME: homeDir }, timeout: 10_000 },
    );
    assert.equal(stderr, "");
    return JSON.parse(stdout) as {
      variables?: { reviewed_paths?: string };
      update: { ids: {
        summary_label: { text: string };
        artifact_list: { data: { src: {
          uid: string;
          "row_title.text": string;
          "row_detail.text": string;
          "row_detail.colour": string;
        }[] } };
        status_label: { text: string; colour: string };
        run_progress: { hidden: boolean; progress: number };
        uninstall_btn: { text: string; enabled: boolean };
      } };
    };
  }

  it("clears the preview and disables uninstall when no app is selected", async () => {
    const detail = "No application bundle (.app) was passed.";
    assert.deepEqual(await buildResponse("init", "1", "1", "1", []), {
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

  it("shows a cache created after preview before allowing it to be trashed", async () => {
    const app = await createFakeApp(appsDir, "Preview Fixture.app", {
      CFBundleIdentifier: "sh.kau.tests.preview-fixture",
    });
    const cache = path.join(homeDir, "Library", "Caches", "sh.kau.tests.preview-fixture");
    const preview = await runReview("init", app);
    assert.deepEqual(preview.update.ids.artifact_list.data.src.map((row) => row.uid), [app]);
    await fs.writeFile(cache, "cache");
    const withoutCache = await runReview("refresh", app, undefined, "0");
    assert.equal(withoutCache.update.ids.summary_label.text, "sh.kau.tests.preview-fixture · 1 item · 0 B total");

    const first = await runReview("uninstall", app, preview.variables?.reviewed_paths);
    assert.deepEqual(first.update.ids.artifact_list.data.src.map((row) => [row.uid, row["row_title.text"]]), [
      [app, "[Application]  Preview Fixture.app"],
      [cache, "[Caches]  sh.kau.tests.preview-fixture"],
    ]);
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

    // The sandbox prevents Finder from running and lets us observe the attempt safely.
    const second = await runReview("uninstall", app, first.variables?.reviewed_paths);
    assert.deepEqual(second.update.ids.status_label, { text: "2 failed", colour: "systemRedColor" });
    assert.deepEqual(second.update.ids.artifact_list.data.src.map((row) => row.uid), [app, cache]);
    const failedCache = second.update.ids.artifact_list.data.src[1];
    assert.equal(failedCache["row_title.text"], "[Caches]  sh.kau.tests.preview-fixture");
    assert.match(failedCache["row_detail.text"], /^✗ .+ · ~\/Library\/Caches\/sh\.kau\.tests\.preview-fixture$/);
    assert.equal(failedCache["row_detail.colour"], "systemRedColor");
    assert.deepEqual(second.update.ids.run_progress, { hidden: true, progress: 1 });
    assert.deepEqual(second.update.ids.uninstall_btn, { text: "Retry Failed", enabled: true });
  });

  it("imports all App Uninstaller entrypoints without printing a response", async () => {
    const code = 'await import("./bin/list_apps.ts"); await import("./bin/route_uninstall.ts"); await import("./bin/ui_bridge.ts");';
    const cwd = "app-uninstaller/workflow";
    for (const args of [[], ["info.plist"]]) {
      const { stdout } = await execFileAsync(
        process.execPath, ["--input-type=module", "--eval", code, ...args], { cwd, timeout: 10_000 },
      );
      assert.equal(stdout.length, 0);
    }
  });

  it("executes CLI entrypoints when invoked through a path with spaces and symlinks", async () => {
    const spacedParent = path.join(tmpRoot, "Application Support", "Alfred Workflow");
    await fs.mkdir(spacedParent, { recursive: true });
    const symlinkWorkflow = path.join(spacedParent, "linked-workflow");
    const realWorkflow = path.resolve("app-uninstaller/workflow");
    await fs.symlink(realWorkflow, symlinkWorkflow);

    const homeApplications = path.join(homeDir, "Applications");
    await fs.mkdir(homeApplications);
    const listedApp = path.join(homeApplications, "Acme Widget.app");
    await fs.symlink(fakeAppPath, listedApp);
    const { stdout: objectsJson } = await execFileAsync(
      "/usr/bin/plutil",
      ["-extract", "objects", "json", "-o", "-", path.join(symlinkWorkflow, "info.plist")],
    );
    const objects = JSON.parse(objectsJson) as { type: string; config: { script?: string; command?: string; escaping?: number } }[];
    const listScript = objects.find((o) => o.type === "alfred.workflow.input.scriptfilter")?.config.script;
    const routeScript = objects.find((o) => o.type === "alfred.workflow.action.script")?.config.script;
    const terminalAction = objects.find((o) => o.type === "alfred.workflow.action.terminalcommand")?.config;
    assert.ok(listScript);
    assert.ok(routeScript);
    assert.deepEqual(terminalAction, { command: "{query}", escaping: 0 });

    const { stdout: listOut } = await execFileAsync(
      "/bin/sh",
      ["-c", listScript],
      { cwd: symlinkWorkflow, env: { ...process.env, HOME: homeDir, uninstall_engine: "builtin" }, timeout: 10_000 },
    );
    const listJson = JSON.parse(listOut) as {
      items?: { uid: string; title: string; type: string; arg: string }[];
    };
    const item = listJson.items?.find(({ uid }) => uid === listedApp);
    assert.ok(item);
    const { title, type, arg } = item;
    assert.deepEqual({ title, type, arg }, { title: "Acme Widget", type: "file", arg: listedApp });

    const { stdout: routeBuiltinOut } = await execFileAsync(
      "/bin/sh",
      ["-c", `${routeScript}`, "_", listedApp],
      { cwd: symlinkWorkflow, env: { ...process.env, HOME: homeDir, uninstall_engine: "builtin" }, timeout: 10_000 },
    );
    assert.deepEqual(JSON.parse(routeBuiltinOut), {
      alfredworkflow: { arg: listedApp, variables: { route: "builtin" } },
    });

    const { stdout: bridgeOut } = await execFileAsync(
      "/bin/sh",
      [path.join(symlinkWorkflow, "uninstall.alfredui", "scripts", "bridge.sh"), "init", "1", "1", "1", fakeAppPath],
      { cwd: spacedParent, timeout: 10_000 },
    );
    const bridgeJson = JSON.parse(bridgeOut) as {
      update?: { ids?: { header_label?: { text?: string } } };
    };
    assert.equal(bridgeJson.update?.ids?.header_label?.text, "Uninstall Acme Widget (v1.2.3)");
  });
});

describe("Mole uninstall routing and command formatting", () => {
  it("parses workflow engine and Mole data mode options", () => {
    assert.equal(parseUninstallEngine(undefined), "auto");
    assert.equal(parseUninstallEngine("auto"), "auto");
    assert.equal(parseUninstallEngine("BUILTIN"), "builtin");
    assert.equal(parseMoleDataMode(undefined), "default");
    assert.equal(parseMoleDataMode("with_data"), "with_data");
    assert.equal(parseMoleDataMode("with-data"), "with_data");
    assert.equal(parseMoleDataMode("keep_data"), "keep_data");
    assert.equal(parseMoleDataMode("keep-data"), "keep_data");
  });

  it("checks whether an app path falls inside Mole's scanned roots", () => {
    const home = "/Users/kg";
    assert.equal(isMoleDiscoverableAppPath("/Applications/Slack.app", home), true);
    assert.equal(isMoleDiscoverableAppPath("/Applications/Utilities/Tool.app", home), true);
    assert.equal(isMoleDiscoverableAppPath("/Applications/Vendor/Suite/App.app", home), true);
    assert.equal(isMoleDiscoverableAppPath("/Users/kg/Applications/Custom.app", home), true);
    assert.equal(isMoleDiscoverableAppPath("/Library/Input Methods/IME.app", home), true);
    assert.equal(isMoleDiscoverableAppPath("/Users/kg/Library/Input Methods/IME.app", home), true);
    assert.equal(isMoleDiscoverableAppPath("/Volumes/External/Applications/Game.app", home), true);

    assert.equal(isMoleDiscoverableAppPath("/Users/kg/Downloads/Preview.app", home), false);
    assert.equal(isMoleDiscoverableAppPath("/Applications/.staging/App.app", home), false);
    assert.equal(isMoleDiscoverableAppPath("/Applications/A/B/C/TooDeep.app", home), false);
    assert.equal(isMoleDiscoverableAppPath("/Applications/NotAnApp", home), false);
  });

  it("formats cross-shell-safe mo uninstall commands and rejects ambiguous quoting", () => {
    assert.equal(
      buildMoleUninstallCommand("/opt/homebrew/bin/mo", "/Applications/Slack.app", "default"),
      "/opt/homebrew/bin/mo uninstall -- Slack",
    );
    assert.equal(
      buildMoleUninstallCommand("/opt/homebrew/bin/mo", "/Applications/CleanShot X.app", "with_data"),
      "/opt/homebrew/bin/mo uninstall --with-data -- 'CleanShot X'",
    );
    assert.equal(
      buildMoleUninstallCommand("/opt/homebrew/bin/mo", "/Applications/T3 Code (Beta).app", "keep_data"),
      "/opt/homebrew/bin/mo uninstall --keep-data -- 'T3 Code (Beta)'",
    );
    assert.equal(
      buildMoleUninstallCommand("/opt/homebrew/bin/mo", "/Applications/-FlagLike.app", "default"),
      "/opt/homebrew/bin/mo uninstall -- '-FlagLike'",
    );
    assert.equal(
      buildMoleUninstallCommand("/Users/kg/My Tools/mo", "/Applications/Slack.app", "default"),
      "'/Users/kg/My Tools/mo' uninstall -- Slack",
    );

    // Apostrophes, backslashes, and control characters differ between fish and POSIX shells.
    assert.equal(buildMoleUninstallCommand("/opt/homebrew/bin/mo", "/Applications/O'Reilly.app", "default"), null);
    assert.equal(buildMoleUninstallCommand("/opt/homebrew/bin/mo", "/Applications/Back\\Slash.app", "default"), null);
    assert.equal(buildMoleUninstallCommand("/opt/homebrew/bin/mo", "/Applications/Bad\nName.app", "default"), null);
  });

  it("routes to Mole only when enabled, available, unprotected, and discoverable", () => {
    const base = {
      appPath: "/Applications/CleanShot X.app",
      rawArg: "/Applications/CleanShot X.app",
      engine: "auto" as const,
      dataMode: "default" as const,
      moBinary: "/opt/homebrew/bin/mo",
      appExists: true,
      protection: { kind: "none" } as const,
      homeDir: "/Users/kg",
    };

    assert.deepEqual(decideUninstallRoute(base), {
      kind: "mole",
      command: "/opt/homebrew/bin/mo uninstall -- 'CleanShot X'",
    });
    assert.deepEqual(decideUninstallRoute({ ...base, engine: "builtin" }), {
      kind: "builtin",
      appPath: base.appPath,
    });
    assert.deepEqual(decideUninstallRoute({ ...base, moBinary: null }), {
      kind: "builtin",
      appPath: base.appPath,
    });
    assert.deepEqual(decideUninstallRoute({ ...base, appExists: false }), {
      kind: "builtin",
      appPath: base.appPath,
    });
    assert.deepEqual(
      decideUninstallRoute({ ...base, protection: { kind: "self", reason: "Cannot uninstall Alfred" } }),
      { kind: "builtin", appPath: base.appPath },
    );
    assert.deepEqual(decideUninstallRoute({ ...base, appPath: "/Users/kg/Downloads/Temp.app" }), {
      kind: "builtin",
      appPath: "/Users/kg/Downloads/Temp.app",
    });
    assert.deepEqual(decideUninstallRoute({ ...base, appPath: "/Applications/O'Reilly.app" }), {
      kind: "builtin",
      appPath: "/Applications/O'Reilly.app",
    });
  });

  it("discovers an executable mo binary and resolves routes against fixture apps", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "app-uninstaller-mole-test-"));
    try {
      const emptyDir = path.join(root, "empty");
      const badDir = path.join(root, "nonexec");
      const goodDir = path.join(root, "bin");
      const home = path.join(root, "home");
      const homeApps = path.join(home, "Applications");
      const downloads = path.join(home, "Downloads");

      await fs.mkdir(emptyDir, { recursive: true });
      await fs.mkdir(path.join(badDir, "mo"), { recursive: true }); // directory named "mo" must be skipped
      await fs.mkdir(goodDir, { recursive: true });
      await fs.mkdir(homeApps, { recursive: true });
      await fs.mkdir(downloads, { recursive: true });

      const fakeMo = path.join(goodDir, "mo");
      await fs.writeFile(fakeMo, "#!/bin/sh\nexit 0\n");
      await fs.chmod(fakeMo, 0o644);
      assert.equal(await findMoleBinary([emptyDir, badDir, goodDir]), null);

      await fs.chmod(fakeMo, 0o755);
      assert.equal(await findMoleBinary([emptyDir, badDir, goodDir]), fakeMo);

      const userApp = await createFakeApp(homeApps, "CleanShot X.app", {
        CFBundleIdentifier: "pl.maketheweb.cleanshotx",
      });
      const alfredApp = await createFakeApp(homeApps, "Alfred 6.app", {
        CFBundleIdentifier: "com.runningwithcrayons.Alfred",
      });
      const downloadApp = await createFakeApp(downloads, "Unpacked.app", {
        CFBundleIdentifier: "com.example.unpacked",
      });

      assert.deepEqual(
        await buildRoutePayload([userApp], { searchDirs: [goodDir], homeDir: home, dataMode: "with_data" }),
        {
          alfredworkflow: {
            arg: `${fakeMo} uninstall --with-data -- 'CleanShot X'`,
            variables: { route: "mole" },
          },
        },
      );

      assert.deepEqual(
        await resolveUninstallRoute([alfredApp], { searchDirs: [goodDir], homeDir: home }),
        { kind: "builtin", appPath: alfredApp },
      );

      assert.deepEqual(
        await resolveUninstallRoute([downloadApp], { searchDirs: [goodDir], homeDir: home }),
        { kind: "builtin", appPath: downloadApp },
      );

      assert.deepEqual(
        await buildRoutePayload([userApp], { searchDirs: [emptyDir], homeDir: home }),
        {
          alfredworkflow: {
            arg: userApp,
            variables: { route: "builtin" },
          },
        },
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

it("an unreadable applications folder is an error, not an empty list", async (t) => {
  const { listInstalledApps } = await import("../workflow/lib/probe.ts");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "apps-unreadable-"));
  t.after(async () => {
    await fs.chmod(dir, 0o700);
    await fs.rm(dir, { recursive: true, force: true });
  });
  await fs.chmod(dir, 0o000);
  await assert.rejects(listInstalledApps([dir]), /Could not read/);
  // A missing folder (such as ~/Applications) is still skipped quietly.
  assert.deepEqual(await listInstalledApps([path.join(os.tmpdir(), `apps-missing-${process.pid}`)]), []);
});

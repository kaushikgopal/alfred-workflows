/** macOS application bundle inspection, running-process detection, and app listing. */

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { classifyAppProtection, type AppBundle, type AppProtection, type ResolvedAppPath } from "./model.ts";

const execFileAsync = promisify(execFile);

const EMBEDDED_SUBDIRS = [
  "Contents/PlugIns",
  "Contents/Library/LoginItems",
  "Contents/XPCServices",
  "Contents/Helpers",
] as const;

const DEFAULT_CASKROOM_DIRS = [
  "/opt/homebrew/Caskroom",
  "/usr/local/Caskroom",
] as const;

export const DEFAULT_APP_DIRS = [
  "/Applications",
  "/Applications/Utilities",
  path.join(os.homedir(), "Applications"),
] as const;

export interface InspectOptions {
  readonly caskroomDirs?: readonly string[];
  readonly checkRunning?: boolean;
  readonly checkEntitlements?: boolean;
}

export interface InstalledAppSummary {
  readonly path: string;
  readonly name: string;
  readonly bundleId: string | null;
  readonly version: string | null;
}

export async function readPlistJson(plistPath: string): Promise<Record<string, unknown> | null> {
  try {
    const { stdout } = await execFileAsync(
      "/usr/bin/plutil",
      ["-convert", "json", "-o", "-", plistPath],
      { maxBuffer: 2 * 1024 * 1024, timeout: 4000 },
    );
    const parsed: unknown = JSON.parse(stdout);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function stringField(plist: Record<string, unknown> | null, key: string): string | null {
  if (!plist) return null;
  const val = plist[key];
  if (typeof val === "string" && val.trim().length > 0) {
    return val.trim();
  }
  return null;
}

export async function measurePathBytes(targetPath: string): Promise<number> {
  try {
    const stat = await fs.lstat(targetPath);
    if (!stat.isDirectory()) {
      return stat.size;
    }
    const { stdout } = await execFileAsync("/usr/bin/du", ["-sk", targetPath], {
      maxBuffer: 1024 * 1024,
      timeout: 8000,
    });
    const firstToken = stdout.trim().split(/\s+/)[0];
    const kb = Number(firstToken);
    if (Number.isFinite(kb) && kb >= 0) {
      return kb * 1024;
    }
    return stat.size;
  } catch {
    return 0;
  }
}

async function extractEmbeddedBundleIds(appPath: string): Promise<string[]> {
  const ids = new Set<string>();

  await Promise.all(
    EMBEDDED_SUBDIRS.map(async (relDir) => {
      const dirPath = path.join(appPath, relDir);
      let entries;
      try {
        entries = await fs.readdir(dirPath, { withFileTypes: true });
      } catch {
        return;
      }

      await Promise.all(
        entries.map(async (entry) => {
          if (!entry.isDirectory()) return;
          const plistPath = path.join(dirPath, entry.name, "Contents", "Info.plist");
          const plist = await readPlistJson(plistPath);
          const id = stringField(plist, "CFBundleIdentifier");
          if (id) ids.add(id);
        }),
      );
    }),
  );

  return [...ids];
}

export function parseEntitlementsAppGroups(entitlementsXml: string): string[] {
  // Extract <array>...</array> immediately following com.apple.security.application-groups
  const keyPattern = /<key>\s*com\.apple\.security\.application-groups\s*<\/key>\s*<array>([\s\S]*?)<\/array>/i;
  const match = entitlementsXml.match(keyPattern);
  if (!match) return [];

  const groups: string[] = [];
  const stringPattern = /<string>\s*([^<]+?)\s*<\/string>/gi;
  let m: RegExpExecArray | null;
  while ((m = stringPattern.exec(match[1])) !== null) {
    const val = m[1].trim();
    if (val) groups.push(val);
  }
  return groups;
}

async function extractAppGroups(appPath: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(
      "/usr/bin/codesign",
      ["-d", "--entitlements", ":-", appPath],
      { maxBuffer: 2 * 1024 * 1024, timeout: 4000 },
    );
    return parseEntitlementsAppGroups(stdout);
  } catch {
    return [];
  }
}

export async function isAppRunning(appPath: ResolvedAppPath): Promise<boolean> {
  const needle = `${appPath}/Contents/MacOS/`;
  try {
    const { stdout } = await execFileAsync("/usr/bin/pgrep", ["-f", needle], {
      timeout: 3000,
    });
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

export async function detectHomebrewCask(
  appPath: ResolvedAppPath,
  caskroomDirs: readonly string[] = DEFAULT_CASKROOM_DIRS,
): Promise<string | null> {
  const appBasename = path.basename(appPath);

  for (const caskroom of caskroomDirs) {
    let tokens;
    try {
      tokens = await fs.readdir(caskroom, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const tokenEntry of tokens) {
      if (!tokenEntry.isDirectory() || tokenEntry.name.startsWith(".")) continue;
      const tokenDir = path.join(caskroom, tokenEntry.name);

      // Modern Homebrew Cask places a symlink <caskroom>/<token>/<version>/<App.app> -> /Applications/<App.app>
      if (await caskVersionDirLinksApp(tokenDir, appBasename, appPath)) {
        return tokenEntry.name;
      }

      const metaRoot = path.join(tokenDir, ".metadata");
      if (await caskMetadataContainsApp(metaRoot, appBasename)) {
        return tokenEntry.name;
      }
    }
  }
  return null;
}

async function caskVersionDirLinksApp(
  tokenDir: string,
  appBasename: string,
  resolvedApp: ResolvedAppPath,
): Promise<boolean> {
  let entries;
  try {
    entries = await fs.readdir(tokenDir, { withFileTypes: true });
  } catch {
    return false;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const candidate = path.join(tokenDir, entry.name, appBasename);
    try {
      const stat = await fs.lstat(candidate);
      if (stat.isSymbolicLink()) {
        const target = await fs.readlink(candidate);
        if (path.resolve(path.dirname(candidate), target) === resolvedApp) {
          return true;
        }
      }
    } catch {
      // not present in this version dir
    }
  }
  return false;
}

async function caskMetadataContainsApp(metaRoot: string, appBasename: string): Promise<boolean> {
  let versionDirs;
  try {
    versionDirs = await fs.readdir(metaRoot, { withFileTypes: true });
  } catch {
    return false;
  }

  for (const verEntry of versionDirs) {
    if (!verEntry.isDirectory()) continue;
    const verPath = path.join(metaRoot, verEntry.name);
    let tsDirs;
    try {
      tsDirs = await fs.readdir(verPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const tsEntry of tsDirs) {
      if (!tsEntry.isDirectory()) continue;
      const casksDir = path.join(verPath, tsEntry.name, "Casks");
      let caskFiles;
      try {
        caskFiles = await fs.readdir(casksDir);
      } catch {
        continue;
      }
      for (const file of caskFiles) {
        if (!file.endsWith(".json") && !file.endsWith(".rb")) continue;
        try {
          const text = await fs.readFile(path.join(casksDir, file), "utf8");
          if (text.includes(`"${appBasename}"`) || text.includes(`'${appBasename}'`)) {
            return true;
          }
        } catch {
          // ignore unreadable metadata file
        }
      }
    }
  }
  return false;
}

async function inspectAppProtection(appPath: string, bundleId: string | null): Promise<AppProtection> {
  const protection = classifyAppProtection(appPath, bundleId);
  if (protection.kind !== "none") return protection;

  const resolvedPath = await fs.realpath(appPath).catch(() => null);
  return resolvedPath === null ? protection : classifyAppProtection(resolvedPath, null);
}

export async function inspectAppBundle(
  rawAppPath: string,
  options: InspectOptions = {},
): Promise<AppBundle | null> {
  const resolvedPath = path.resolve(rawAppPath);
  if (!resolvedPath.endsWith(".app")) return null;

  try {
    const stat = await fs.stat(resolvedPath);
    if (!stat.isDirectory()) return null;
  } catch {
    return null;
  }

  // The normalized path passed the suffix and directory checks above.
  const appPath = resolvedPath as ResolvedAppPath;
  const infoPlistPath = path.join(appPath, "Contents", "Info.plist");
  const [plist, embeddedBundleIds, appGroups, sizeBytes, running, homebrewCask] =
    await Promise.all([
      readPlistJson(infoPlistPath),
      extractEmbeddedBundleIds(appPath),
      options.checkEntitlements === false ? Promise.resolve([]) : extractAppGroups(appPath),
      measurePathBytes(appPath),
      options.checkRunning === false ? Promise.resolve(false) : isAppRunning(appPath),
      detectHomebrewCask(appPath, options.caskroomDirs),
    ]);

  const fallbackName = path.basename(appPath, ".app");
  const displayName = stringField(plist, "CFBundleDisplayName");
  const bundleName = stringField(plist, "CFBundleName");
  const executableName = stringField(plist, "CFBundleExecutable");
  const bundleId = stringField(plist, "CFBundleIdentifier");
  const version =
    stringField(plist, "CFBundleShortVersionString") ?? stringField(plist, "CFBundleVersion");

  return {
    path: appPath,
    name: displayName ?? bundleName ?? fallbackName,
    bundleName,
    executableName,
    bundleId,
    version,
    embeddedBundleIds,
    appGroups,
    sizeBytes,
    isRunning: running,
    homebrewCask,
    protection: await inspectAppProtection(appPath, bundleId),
  };
}

export async function listInstalledApps(
  appDirs: readonly string[] = DEFAULT_APP_DIRS,
): Promise<InstalledAppSummary[]> {
  const appPaths = new Set<string>();

  await Promise.all(
    appDirs.map(async (dir) => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        if (entry.name.endsWith(".app") && (entry.isDirectory() || entry.isSymbolicLink())) {
          appPaths.add(path.join(dir, entry.name));
        }
      }
    }),
  );

  const summaries = await Promise.all(
    [...appPaths].map(async (appPath): Promise<InstalledAppSummary | null> => {
      const plist = await readPlistJson(path.join(appPath, "Contents", "Info.plist"));
      const bundleId = stringField(plist, "CFBundleIdentifier");
      const protection = await inspectAppProtection(appPath, bundleId);
      if (protection.kind !== "none") return null;

      const fallbackName = path.basename(appPath, ".app");
      const name =
        stringField(plist, "CFBundleDisplayName") ??
        stringField(plist, "CFBundleName") ??
        fallbackName;
      const version =
        stringField(plist, "CFBundleShortVersionString") ?? stringField(plist, "CFBundleVersion");

      return { path: appPath, name, bundleId, version };
    }),
  );

  return summaries
    .filter((item): item is InstalledAppSummary => item !== null)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

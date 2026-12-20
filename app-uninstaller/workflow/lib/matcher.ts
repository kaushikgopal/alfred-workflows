/** Pure matching rules and uninstall planning for macOS application leftovers. */

import path from "node:path";
import {
  ALFRED_BUNDLE_ID,
  ARTIFACT_CATEGORIES,
  SYSTEM_LIBRARY,
  stripTrailingSlashes,
  type AppBundle,
  type ArtifactCategory,
  type DiscoveredArtifact,
  type UninstallConfig,
  type UninstallPlan,
} from "./model.ts";

/**
 * Generic names that must never trigger name-based matching in Library folders
 * to prevent false positives against unrelated apps or system directories.
 */
const GENERIC_NAMES = new Set([
  "app",
  "application",
  "applications",
  "agent",
  "apple",
  "audio",
  "bin",
  "cache",
  "caches",
  "chat",
  "client",
  "cloud",
  "code",
  "config",
  "core",
  "daemon",
  "data",
  "demo",
  "desktop",
  "docs",
  "drive",
  "editor",
  "files",
  "free",
  "helper",
  "home",
  "launcher",
  "library",
  "lite",
  "log",
  "logs",
  "mac",
  "macos",
  "mail",
  "media",
  "music",
  "notes",
  "photos",
  "player",
  "plugin",
  "plugins",
  "preferences",
  "pro",
  "service",
  "services",
  "settings",
  "shared",
  "studio",
  "sync",
  "system",
  "temp",
  "test",
  "text",
  "tmp",
  "tool",
  "tools",
  "updater",
  "viewer",
  "web",
]);

/** Categories where matching by app display/bundle name (exact) is safe and expected. */
const NAME_MATCH_CATEGORIES = new Set<ArtifactCategory>([
  "application_support",
  "caches",
  "preferences",
  "logs",
  "http_storage",
  "webkit",
]);

/** Common file suffixes stripped when comparing an entry stem against an app name. */
const STRIPPABLE_SUFFIXES = [
  ".plist",
  ".binarycookies",
  ".savedstate",
  ".log",
  ".crash",
  ".ips",
  ".bom",
];

interface BundleIdMatchKey {
  readonly spelling: string;
  readonly bundleIdLower: string;
}

interface AppGroupMatchKey {
  readonly groupIdLower: string;
}

interface ExactNameMatchKey {
  readonly nameLower: string;
}

interface VendorSubpathMatchKey {
  readonly vendorLower: string;
  readonly childLower: string;
}

export interface MatchKeys {
  readonly primaryBundleId: BundleIdMatchKey | null;
  readonly embeddedBundleIds: readonly BundleIdMatchKey[];
  readonly appGroups: readonly AppGroupMatchKey[];
  readonly exactNames: readonly ExactNameMatchKey[];
  /** Optional vendor/product pairs for 2-level folders like Application Support/Google/Chrome. */
  readonly vendorSubpaths: readonly VendorSubpathMatchKey[];
}

export interface MatchHit {
  readonly reason: string;
}

function isBundleIdEligibleForMatching(id: string | null | undefined): id is string {
  if (!id) return false;
  const trimmed = id.trim();
  if (trimmed.length < 5) return false;
  const parts = trimmed.split(".").filter(Boolean);
  // Require at least 3 segments (e.g. com.vendor.app) or 2 non-trivial segments
  if (parts.length < 2) return false;
  if (parts.length === 2 && parts[0].length <= 3 && parts[1].length <= 3) return false;
  return true;
}

function bundleIdMatchKey(id: string | null): BundleIdMatchKey | null {
  if (!isBundleIdEligibleForMatching(id)) return null;
  const spelling = id.trim();
  return { spelling, bundleIdLower: spelling.toLowerCase() };
}

function stripKnownSuffix(lowerEntry: string): string {
  for (const suffix of STRIPPABLE_SUFFIXES) {
    if (lowerEntry.endsWith(suffix)) {
      return lowerEntry.slice(0, -suffix.length);
    }
  }
  return lowerEntry;
}

export function buildMatchKeys(app: AppBundle): MatchKeys {
  const primaryBundleId = bundleIdMatchKey(app.bundleId);

  const embeddedIds = new Map<string, BundleIdMatchKey>();
  for (const id of app.embeddedBundleIds) {
    const key = bundleIdMatchKey(id);
    if (key && key.bundleIdLower !== primaryBundleId?.bundleIdLower) {
      embeddedIds.set(key.spelling, key);
    }
  }

  const groupSet = new Set<string>();
  for (const group of app.appGroups) {
    const trimmed = group.trim();
    if (trimmed.length >= 5) {
      groupSet.add(trimmed.toLowerCase());
    }
  }

  const nameSet = new Set<string>();
  const baseNoExt = path.basename(app.path, ".app");
  for (const raw of [app.name, app.bundleName, baseNoExt, app.executableName]) {
    if (!raw) continue;
    const nameLower = raw.trim().toLowerCase();
    if (nameLower.length >= 3 && !GENERIC_NAMES.has(nameLower)) {
      nameSet.add(nameLower);
    }
  }

  // Extract safe 2-level vendor/child pairs (e.g. "Google Chrome" -> Google / Chrome)
  const vendorSubpaths: VendorSubpathMatchKey[] = [];
  const seenPairs = new Set<string>();
  const addPair = (vendor: string, child: string) => {
    const vendorLower = vendor.trim().toLowerCase();
    const childLower = child.trim().toLowerCase();
    if (vendorLower.length < 3 || childLower.length < 3) return;
    if (GENERIC_NAMES.has(childLower)) return;
    const key = `${vendorLower}/${childLower}`;
    if (!seenPairs.has(key)) {
      seenPairs.add(key);
      vendorSubpaths.push({ vendorLower, childLower });
    }
  };

  for (const name of [app.name, baseNoExt]) {
    const words = name.trim().split(/\s+/);
    if (words.length >= 2) {
      addPair(words[0], words.slice(1).join(" "));
    }
  }

  if (primaryBundleId) {
    const parts = primaryBundleId.spelling.split(".");
    if (parts.length >= 3) {
      addPair(parts[1], parts.slice(2).join(" "));
    }
  }

  return {
    primaryBundleId,
    embeddedBundleIds: [...embeddedIds.values()],
    appGroups: [...groupSet].map((groupIdLower) => ({ groupIdLower })),
    exactNames: [...nameSet].map((nameLower) => ({ nameLower })),
    vendorSubpaths,
  };
}

const BUNDLE_ID_SUFFIXES: Partial<Record<ArtifactCategory, readonly string[]>> = {
  preferences: [".plist"],
  saved_state: [".savedstate"],
  http_storage: [".binarycookies"],
  logs: [".log", ".crash", ".ips"],
  launch_agents: [".plist", ".agent.plist", ".daemon.plist"],
  receipts: [".bom", ".plist", ".pkg"],
  extensions: [
    ".app", ".bundle", ".dext", ".inputplugin", ".kext", ".mdimporter", ".plugin",
    ".prefpane", ".qlgenerator", ".saver", ".service", ".systemextension", ".webplugin",
  ],
};

function matchesBundleIdToken(
  lowerEntry: string,
  { bundleIdLower: lowerBundleId }: BundleIdMatchKey,
  category: ArtifactCategory,
): boolean {
  if (lowerEntry === lowerBundleId) return true;
  if (category === "containers" || category === "group_containers") {
    return lowerEntry.replace(/^[a-z0-9]{10}\./, "") === lowerBundleId;
  }
  if (!lowerEntry.startsWith(lowerBundleId)) return false;
  const suffix = lowerEntry.slice(lowerBundleId.length);
  if (BUNDLE_ID_SUFFIXES[category]?.includes(suffix)) return true;
  // ByHost preferences append the computer's UUID or legacy hardware address.
  if (category === "preferences") {
    return /^\.(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{12})\.plist$/.test(suffix);
  }
  // Diagnostic reports can use the bundle ID followed by a timestamp.
  return category === "logs" && /^-\d{4}-\d{2}-\d{2}-\d{6}\.(?:crash|ips)$/.test(suffix);
}

/**
 * Decides whether a single directory entry inside a Library scan root belongs
 * to the target app. Returns null when there is no safe match.
 */
export function matchEntryName(
  entryName: string,
  category: ArtifactCategory,
  keys: MatchKeys,
): MatchHit | null {
  const lowerEntry = entryName.toLowerCase();

  // Never touch Alfred's own files when uninstalling other apps
  if (lowerEntry.includes(ALFRED_BUNDLE_ID)) {
    return null;
  }

  // 1. Exact App Group match (highest confidence for Group Containers)
  for (const { groupIdLower } of keys.appGroups) {
    if (lowerEntry === groupIdLower || lowerEntry.startsWith(`${groupIdLower}.`)) {
      return { reason: "App Group" };
    }
  }

  // 2. Embedded extension / helper / login-item Bundle ID match
  for (const embeddedId of keys.embeddedBundleIds) {
    if (matchesBundleIdToken(lowerEntry, embeddedId, category)) {
      return { reason: "Embedded Extension" };
    }
  }

  // 3. Primary Bundle ID match
  if (keys.primaryBundleId && matchesBundleIdToken(lowerEntry, keys.primaryBundleId, category)) {
    return { reason: "Bundle ID" };
  }

  // 4. Exact app name match (only in categories where name-based folders/files are standard)
  if (NAME_MATCH_CATEGORIES.has(category)) {
    const stem = stripKnownSuffix(lowerEntry);
    for (const { nameLower } of keys.exactNames) {
      if (lowerEntry === nameLower || stem === nameLower) {
        return { reason: "App Name" };
      }
      // Diagnostic reports start with "<AppName>-" or "<AppName>_"
      if (
        category === "logs" &&
        (lowerEntry.startsWith(`${nameLower}-`) || lowerEntry.startsWith(`${nameLower}_`))
      ) {
        return { reason: "App Name" };
      }
    }
  }

  return null;
}

/** Remove duplicate or nested child paths (if parent dir is already selected, drop children). */
export function deduplicateArtifacts(
  artifacts: readonly DiscoveredArtifact[],
): DiscoveredArtifact[] {
  const sortedByDepth = [...artifacts].sort((a, b) => a.path.length - b.path.length);
  const kept: DiscoveredArtifact[] = [];

  for (const item of sortedByDepth) {
    const normalizedPath = stripTrailingSlashes(item.path);
    const covered = kept.some(({ path }) => normalizedPath === path || normalizedPath.startsWith(`${path}/`));
    if (!covered) {
      kept.push({ ...item, path: normalizedPath });
    }
  }

  return kept.sort((a, b) => {
    const orderDiff = ARTIFACT_CATEGORIES[a.category].rank - ARTIFACT_CATEGORIES[b.category].rank;
    if (orderDiff !== 0) return orderDiff;
    if (b.sizeBytes !== a.sizeBytes) return b.sizeBytes - a.sizeBytes;
    return a.path.localeCompare(b.path);
  });
}

export function buildUninstallPlan(
  app: AppBundle,
  discoveredLeftovers: readonly DiscoveredArtifact[],
  config: UninstallConfig,
): UninstallPlan {
  const warnings: string[] = [];
  let blockingError: string | null = null;

  if (app.protection.kind !== "none") {
    blockingError = app.protection.reason;
  }

  const appArtifact: DiscoveredArtifact = {
    path: app.path,
    category: "app",
    sizeBytes: app.sizeBytes,
    matchReason: "Application Bundle",
    requiresAdmin: false,
  };

  // App groups can be shared by other apps, even when their names match this app.
  const shared = discoveredLeftovers.filter(
    (item) => item.category === "group_containers" || item.matchReason === "App Group",
  );
  const selected = config.includeLeftovers
    ? deduplicateArtifacts([appArtifact, ...discoveredLeftovers.filter((item) => !shared.includes(item))])
    : [appArtifact];

  if (config.includeLeftovers && shared.length > 0) {
    warnings.push("Shared app group data was kept because other apps may use it.");
  }

  if (app.isRunning && !config.quitIfRunning) {
    warnings.push("App is currently running — enable 'Quit if running' or quit it manually first.");
  }

  const hasSystemItems = selected.some((item) => item.requiresAdmin);
  if (hasSystemItems) {
    warnings.push("Includes system-level items in /Library — Finder may prompt for Touch ID or password.");
  }

  const hasKernelOrSystemExt = selected.some(
    (item) => item.path.startsWith(`${SYSTEM_LIBRARY.root}/${SYSTEM_LIBRARY.extensions}/`)
      || item.path.startsWith(`${SYSTEM_LIBRARY.root}/${SYSTEM_LIBRARY.launchDaemons}/`),
  );
  if (hasKernelOrSystemExt) {
    warnings.push("System daemon or extension detected — check if the vendor provides an official uninstaller.");
  }

  return {
    app,
    artifacts: selected,
    blockingError,
    warnings,
  };
}

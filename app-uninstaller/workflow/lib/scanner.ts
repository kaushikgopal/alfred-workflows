/** Filesystem scanner that discovers leftover macOS application files safely. */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildMatchKeys, deduplicateArtifacts, matchEntryName } from "./matcher.ts";
import { SYSTEM_LIBRARY, type AppBundle, type ArtifactCategory, type DiscoveredArtifact } from "./model.ts";
import { measurePathBytes } from "./probe.ts";

interface ScanSpec {
  readonly relPath: string;
  readonly category: ArtifactCategory;
  readonly scope: "user" | "system";
  readonly allowVendorSubdir?: boolean;
}

const SCAN_SPECS: readonly ScanSpec[] = [
  // User Library (~/Library)
  { relPath: "Application Support", category: "application_support", scope: "user", allowVendorSubdir: true },
  { relPath: "Caches", category: "caches", scope: "user", allowVendorSubdir: true },
  { relPath: "Preferences", category: "preferences", scope: "user" },
  { relPath: "Preferences/ByHost", category: "preferences", scope: "user" },
  { relPath: "SyncedPreferences", category: "preferences", scope: "user" },
  { relPath: "Containers", category: "containers", scope: "user" },
  { relPath: "Group Containers", category: "group_containers", scope: "user" },
  { relPath: "Saved Application State", category: "saved_state", scope: "user" },
  { relPath: "Logs", category: "logs", scope: "user", allowVendorSubdir: true },
  { relPath: "Logs/DiagnosticReports", category: "logs", scope: "user" },
  { relPath: "HTTPStorages", category: "http_storage", scope: "user" },
  { relPath: "Cookies", category: "http_storage", scope: "user" },
  { relPath: "WebKit", category: "webkit", scope: "user" },
  { relPath: "LaunchAgents", category: "launch_agents", scope: "user" },
  { relPath: "Application Scripts", category: "extensions", scope: "user" },
  { relPath: "QuickLook", category: "extensions", scope: "user" },
  { relPath: "Spotlight", category: "extensions", scope: "user" },
  { relPath: "Services", category: "extensions", scope: "user" },
  { relPath: "PreferencePanes", category: "extensions", scope: "user" },
  { relPath: "Screen Savers", category: "extensions", scope: "user" },
  { relPath: "Input Methods", category: "extensions", scope: "user" },
  { relPath: "Internet Plug-Ins", category: "extensions", scope: "user" },
  { relPath: "Contextual Menu Items", category: "extensions", scope: "user" },

  // System Library (/Library)
  { relPath: "Application Support", category: "application_support", scope: "system", allowVendorSubdir: true },
  { relPath: "Caches", category: "caches", scope: "system" },
  { relPath: "Preferences", category: "preferences", scope: "system" },
  { relPath: "LaunchAgents", category: "launch_agents", scope: "system" },
  { relPath: SYSTEM_LIBRARY.launchDaemons, category: "launch_agents", scope: "system" },
  { relPath: "Logs", category: "logs", scope: "system" },
  { relPath: "PrivilegedHelperTools", category: "extensions", scope: "system" },
  { relPath: "QuickLook", category: "extensions", scope: "system" },
  { relPath: "Spotlight", category: "extensions", scope: "system" },
  { relPath: "PreferencePanes", category: "extensions", scope: "system" },
  { relPath: "Internet Plug-Ins", category: "extensions", scope: "system" },
  { relPath: SYSTEM_LIBRARY.extensions, category: "extensions", scope: "system" },
  { relPath: "Receipts", category: "receipts", scope: "system" },
];

export interface ScanOptions {
  readonly homeDir?: string;
  readonly systemLibraryDir?: string;
}

interface RawCandidate {
  readonly path: string;
  readonly category: ArtifactCategory;
  readonly matchReason: string;
  readonly requiresAdmin: boolean;
}

export async function scanLeftovers(
  app: AppBundle,
  options: ScanOptions = {},
): Promise<DiscoveredArtifact[]> {
  const homeDir = options.homeDir ?? os.homedir();
  const userLibraryDir = path.join(homeDir, "Library");
  const systemLibraryDir = options.systemLibraryDir ?? SYSTEM_LIBRARY.root;
  const keys = buildMatchKeys(app);

  const candidates: RawCandidate[] = [];

  await Promise.all(
    SCAN_SPECS.map(async (spec) => {
      const baseRoot = spec.scope === "user" ? userLibraryDir : systemLibraryDir;
      const scanDir = path.join(baseRoot, spec.relPath);
      const requiresAdmin = spec.scope === "system";

      let entries;
      try {
        entries = await fs.readdir(scanDir, { withFileTypes: true });
      } catch {
        return;
      }

      const vendorDirsToCheck: { dirPath: string; expectedChildLower: string }[] = [];

      for (const entry of entries) {
        if (entry.name === ".DS_Store" || entry.name === ".localized") continue;
        const fullPath = path.join(scanDir, entry.name);
        const hit = matchEntryName(entry.name, spec.category, keys);
        if (hit) {
          candidates.push({
            path: fullPath,
            category: spec.category,
            matchReason: hit.reason,
            requiresAdmin,
          });
          continue;
        }

        // Safe 2-level vendor/product lookup (e.g. Application Support/Google/Chrome)
        // Only inspects inside a matching vendor directory and only matches the specific app child.
        if (spec.allowVendorSubdir && entry.isDirectory()) {
          const entryLower = entry.name.toLowerCase();
          for (const pair of keys.vendorSubpaths) {
            if (pair.vendor.toLowerCase() === entryLower) {
              vendorDirsToCheck.push({
                dirPath: fullPath,
                expectedChildLower: pair.child.toLowerCase(),
              });
            }
          }
        }
      }

      for (const vendorCheck of vendorDirsToCheck) {
        let subEntries;
        try {
          subEntries = await fs.readdir(vendorCheck.dirPath, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const sub of subEntries) {
          if (sub.name.toLowerCase() === vendorCheck.expectedChildLower) {
            candidates.push({
              path: path.join(vendorCheck.dirPath, sub.name),
              category: spec.category,
              matchReason: "Vendor/App Folder",
              requiresAdmin,
            });
          }
        }
      }
    }),
  );

  const measured: DiscoveredArtifact[] = await Promise.all(
    candidates.map(async (c) => ({
      path: c.path,
      category: c.category,
      sizeBytes: await measurePathBytes(c.path),
      matchReason: c.matchReason,
      requiresAdmin: c.requiresAdmin,
    })),
  );

  return deduplicateArtifacts(measured);
}

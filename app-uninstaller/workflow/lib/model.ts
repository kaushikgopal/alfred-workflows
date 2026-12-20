/** Pure domain types, protection rules, and formatting helpers for App Uninstaller. */

export const ARTIFACT_CATEGORIES = {
  app: { label: "Application", rank: 0 },
  application_support: { label: "Application Support", rank: 1 },
  containers: { label: "Containers", rank: 2 },
  group_containers: { label: "Group Containers", rank: 3 },
  caches: { label: "Caches", rank: 4 },
  preferences: { label: "Preferences", rank: 5 },
  launch_agents: { label: "Launch Agents", rank: 6 },
  extensions: { label: "Extensions & Helpers", rank: 7 },
  saved_state: { label: "Saved State", rank: 8 },
  http_storage: { label: "HTTP & Cookies", rank: 9 },
  webkit: { label: "WebKit Data", rank: 10 },
  logs: { label: "Logs", rank: 11 },
  receipts: { label: "Receipts", rank: 12 },
  other: { label: "Other", rank: 13 },
} as const;

export type ArtifactCategory = keyof typeof ARTIFACT_CATEGORIES;

export const SYSTEM_LIBRARY = {
  root: "/Library",
  launchDaemons: "LaunchDaemons",
  extensions: "Extensions",
} as const;

export type AppProtection =
  | { readonly kind: "none" }
  | { readonly kind: "system"; readonly reason: string }
  | { readonly kind: "self"; readonly reason: string };

declare const resolvedAppPath: unique symbol;

/** Lexically resolved bundle path; symbolic links keep their input spelling. */
export type ResolvedAppPath = string & { readonly [resolvedAppPath]: true };

declare const caskToken: unique symbol;

/** Caskroom token whose install was associated with the inspected app. */
export type CaskToken = string & { readonly [caskToken]: true };

export interface AppBundle {
  readonly path: ResolvedAppPath;
  readonly name: string;
  readonly bundleName: string | null;
  readonly executableName: string | null;
  readonly bundleId: string | null;
  readonly version: string | null;
  readonly embeddedBundleIds: readonly string[];
  readonly appGroups: readonly string[];
  readonly sizeBytes: number;
  readonly isRunning: boolean;
  readonly homebrewCask: CaskToken | null;
  readonly protection: AppProtection;
}

export interface DiscoveredArtifact {
  readonly path: string;
  readonly category: ArtifactCategory;
  readonly sizeBytes: number;
  readonly matchReason: string;
  readonly requiresAdmin: boolean;
}

export interface UninstallConfig {
  readonly includeLeftovers: boolean;
  readonly quitIfRunning: boolean;
  readonly unlinkHomebrewCask: boolean;
}

export interface UninstallPlan {
  readonly app: AppBundle;
  readonly artifacts: readonly DiscoveredArtifact[];
  readonly blockingError: string | null;
  readonly warnings: readonly string[];
}

export type ItemOutcomeStatus = "trashed" | "skipped" | "error";

export interface ItemOutcome {
  readonly path: string;
  readonly status: ItemOutcomeStatus;
  readonly message: string;
}

export interface UninstallResult {
  readonly outcomes: readonly ItemOutcome[];
  readonly quitAttempted: boolean;
  readonly quitSucceeded: boolean;
  readonly brewUnlinked: boolean;
  readonly brewError: string | null;
}

export const ALFRED_BUNDLE_ID = "com.runningwithcrayons.alfred";

export function stripTrailingSlashes(filePath: string): string {
  return filePath.replace(/\/+$/, "");
}

export function parseAppPath(rawArgs: readonly string[]): string | null {
  for (const item of rawArgs) {
    if (!item) continue;
    const stripped = item.trim();
    if (!stripped) continue;
    if (stripped.startsWith("[") && stripped.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(stripped);
        if (Array.isArray(parsed)) {
          for (const p of parsed) {
            if (typeof p === "string" && p.trim()) {
              return p.trim();
            }
          }
        }
      } catch {
        // fall through
      }
    }
    if (stripped.includes("\t")) {
      const first = stripped.split("\t").find((p) => p.trim());
      if (first) return first.trim();
    }
    return stripped;
  }
  return null;
}

export function classifyAppProtection(
  appPath: string,
  bundleId: string | null,
): AppProtection {
  const normalized = stripTrailingSlashes(appPath);

  if (
    normalized.startsWith("/System/") ||
    normalized === "/System" ||
    normalized.startsWith("/usr/") ||
    normalized.startsWith("/Library/Apple/")
  ) {
    return {
      kind: "system",
      reason: "Protected macOS system application (SIP-protected)",
    };
  }

  if (bundleId) {
    const lower = bundleId.toLowerCase();
    if (lower === ALFRED_BUNDLE_ID || lower.startsWith(`${ALFRED_BUNDLE_ID}.`)) {
      return {
        kind: "self",
        reason: "Cannot uninstall Alfred while running this workflow inside Alfred",
      };
    }
    if (lower === "com.apple.finder" || lower === "com.apple.systempreferences") {
      return {
        kind: "system",
        reason: "Core macOS system application",
      };
    }
  }

  return { kind: "none" };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1000 && idx < units.length - 1) {
    value /= 1000;
    idx++;
  }
  const formatted = idx === 0 ? String(Math.round(value)) : value >= 100 ? value.toFixed(0) : value.toFixed(1);
  return `${formatted} ${units[idx]}`;
}

export function shortenHome(filePath: string, homeDir: string): string {
  const cleanHome = stripTrailingSlashes(homeDir);
  if (cleanHome && (filePath === cleanHome || filePath.startsWith(`${cleanHome}/`))) {
    return `~${filePath.slice(cleanHome.length)}`;
  }
  return filePath;
}

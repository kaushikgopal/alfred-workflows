/** Pure domain types, protection rules, and formatting helpers for App Uninstaller. */

export type ArtifactCategory =
  | "app"
  | "preferences"
  | "application_support"
  | "caches"
  | "containers"
  | "group_containers"
  | "saved_state"
  | "logs"
  | "http_storage"
  | "webkit"
  | "launch_agents"
  | "extensions"
  | "receipts"
  | "other";

export const CATEGORY_LABEL: Readonly<Record<ArtifactCategory, string>> = {
  app: "Application",
  preferences: "Preferences",
  application_support: "Application Support",
  caches: "Caches",
  containers: "Containers",
  group_containers: "Group Containers",
  saved_state: "Saved State",
  logs: "Logs",
  http_storage: "HTTP & Cookies",
  webkit: "WebKit Data",
  launch_agents: "Launch Agents",
  extensions: "Extensions & Helpers",
  receipts: "Receipts",
  other: "Other",
};

export const CATEGORY_ORDER: Readonly<Record<ArtifactCategory, number>> = {
  app: 0,
  application_support: 1,
  containers: 2,
  group_containers: 3,
  caches: 4,
  preferences: 5,
  launch_agents: 6,
  extensions: 7,
  saved_state: 8,
  http_storage: 9,
  webkit: 10,
  logs: 11,
  receipts: 12,
  other: 13,
};

export type AppProtection =
  | { readonly kind: "none" }
  | { readonly kind: "system"; readonly reason: string }
  | { readonly kind: "self"; readonly reason: string };

declare const resolvedAppPath: unique symbol;

/** Lexically resolved bundle path; symbolic links keep their input spelling. */
export type ResolvedAppPath = string & { readonly [resolvedAppPath]: true };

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
  readonly homebrewCask: string | null;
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

export function classifyAppProtection(
  appPath: string,
  bundleId: string | null,
): AppProtection {
  const normalized = appPath.replace(/\/+$/, "");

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
  const cleanHome = homeDir.replace(/\/+$/, "");
  if (cleanHome && (filePath === cleanHome || filePath.startsWith(`${cleanHome}/`))) {
    return `~${filePath.slice(cleanHome.length)}`;
  }
  return filePath;
}

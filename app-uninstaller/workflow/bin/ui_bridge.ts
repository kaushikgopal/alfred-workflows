#!/usr/bin/env node
/** Alfred 6 UI bridge for 'App Uninstaller'. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { executeUninstall } from "../lib/executor.ts";
import { buildUninstallPlan } from "../lib/matcher.ts";
import {
  CATEGORY_LABEL,
  formatBytes,
  shortenHome,
  type DiscoveredArtifact,
  type ItemOutcome,
  type UninstallConfig,
} from "../lib/model.ts";
import { inspectAppBundle } from "../lib/probe.ts";
import { scanLeftovers } from "../lib/scanner.ts";

export function parseBool(val: string | null | undefined, defaultVal = false): boolean {
  if (val === null || val === undefined || val === "") return defaultVal;
  const s = String(val).trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes" || s === "on";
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

interface UiRow {
  uid: string;
  "row_title.text": string;
  "row_detail.text": string;
  "row_detail.colour": string;
}

interface ComponentUpdates {
  readonly header_label?: { readonly text: string };
  readonly summary_label?: { readonly text: string };
  readonly warning_label?: { readonly text: string; readonly hidden: boolean; readonly colour: string };
  readonly leftovers_check?: { readonly checked: boolean; readonly text: string };
  readonly quit_check?: { readonly checked: boolean; readonly enabled: boolean; readonly hidden: boolean };
  readonly brew_check?: { readonly checked: boolean; readonly enabled: boolean; readonly hidden: boolean; readonly text: string };
  readonly uninstall_btn?: { readonly enabled: boolean; readonly text?: string };
  readonly artifact_list?: { readonly data: { readonly type: "basic"; readonly src: readonly UiRow[] } };
  readonly run_progress?: { readonly hidden: boolean; readonly progress: number };
  readonly status_label?: { readonly text: string; readonly colour: string };
}

function rowFromArtifact(
  artifact: DiscoveredArtifact,
  homeDir: string,
  outcome: ItemOutcome | null = null,
): UiRow {
  const categoryLabel = CATEGORY_LABEL[artifact.category];
  const baseName = path.basename(artifact.path);
  const title = `[${categoryLabel}]  ${baseName}`;
  const shortPath = shortenHome(artifact.path, homeDir);
  const sizeStr = formatBytes(artifact.sizeBytes);

  if (outcome) {
    if (outcome.status === "trashed") {
      return {
        uid: artifact.path,
        "row_title.text": title,
        "row_detail.text": `✓ ${outcome.message} · ${shortPath} (${sizeStr})`,
        "row_detail.colour": "systemGreenColor",
      };
    }
    if (outcome.status === "skipped") {
      return {
        uid: artifact.path,
        "row_title.text": title,
        "row_detail.text": `↷ ${outcome.message} · ${shortPath}`,
        "row_detail.colour": "systemOrangeColor",
      };
    }
    return {
      uid: artifact.path,
      "row_title.text": title,
      "row_detail.text": `✗ ${outcome.message} · ${shortPath}`,
      "row_detail.colour": "systemRedColor",
    };
  }

  const detailParts = [shortPath, sizeStr, artifact.matchReason];
  if (artifact.requiresAdmin) detailParts.push("Admin");

  return {
    uid: artifact.path,
    "row_title.text": title,
    "row_detail.text": detailParts.join(" · "),
    "row_detail.colour": artifact.requiresAdmin ? "systemOrangeColor" : "secondaryLabelColor",
  };
}

function parseReviewedPaths(raw: string): ReadonlySet<string> {
  try {
    const paths: unknown = JSON.parse(raw);
    if (Array.isArray(paths) && paths.every((p) => typeof p === "string")) {
      return new Set(paths);
    }
  } catch {
    // A missing or unreadable preview cannot authorize removal.
  }
  return new Set();
}

function errorResponse(title: string, detail: string): Record<string, unknown> {
  const ids: ComponentUpdates = {
    header_label: { text: title },
    summary_label: { text: detail },
    warning_label: { text: `✗ ${detail}`, hidden: false, colour: "systemRedColor" },
    artifact_list: { data: { type: "basic", src: [] } },
    uninstall_btn: { enabled: false },
    run_progress: { hidden: true, progress: 0.0 },
    status_label: { text: detail, colour: "systemRedColor" },
  };
  return { variables: { reviewed_paths: "[]" }, update: { relayout: true, ids } };
}

function totalArtifactBytes(artifacts: readonly DiscoveredArtifact[]): number {
  return artifacts.reduce((sum, artifact) => sum + artifact.sizeBytes, 0);
}

export async function buildResponse(
  action: string,
  includeLeftoversRaw: string,
  quitIfRunningRaw: string,
  unlinkBrewRaw: string,
  appArgs: readonly string[],
  reviewedPathsRaw = "[]",
): Promise<Record<string, unknown>> {
  const appPath = parseAppPath(appArgs);
  if (!appPath) {
    return errorResponse("App Uninstaller", "No application bundle (.app) was passed.");
  }

  const app = await inspectAppBundle(appPath);
  if (!app) {
    return errorResponse(
      "Application Not Found",
      `Not a valid .app bundle: ${shortenHome(appPath, os.homedir())}`,
    );
  }

  const config: UninstallConfig = {
    includeLeftovers: parseBool(includeLeftoversRaw, true),
    quitIfRunning: parseBool(quitIfRunningRaw, true),
    unlinkHomebrewCask: parseBool(unlinkBrewRaw, true),
  };

  const leftovers = await scanLeftovers(app);
  const plan = buildUninstallPlan(app, leftovers, config);
  const homeDir = os.homedir();

  const headerText = app.version ? `Uninstall ${app.name} (v${app.version})` : `Uninstall ${app.name}`;
  const itemNoun = plan.artifacts.length === 1 ? "item" : "items";
  const summaryParts = [
    app.bundleId ?? "No bundle ID",
    `${plan.artifacts.length} ${itemNoun}`,
    `${formatBytes(totalArtifactBytes(plan.artifacts))} total`,
  ];
  if (app.isRunning) summaryParts.push("Running");
  if (app.homebrewCask) summaryParts.push(`Homebrew Cask: ${app.homebrewCask}`);

  const bannerText = plan.blockingError
    ? `✗ ${plan.blockingError}`
    : plan.warnings.length > 0
      ? `⚠ ${plan.warnings.join("  •  ")}`
      : "";
  const bannerColour = plan.blockingError ? "systemRedColor" : "systemOrangeColor";

  const baseIds: ComponentUpdates = {
    header_label: { text: headerText },
    summary_label: { text: summaryParts.join(" · ") },
    warning_label: { text: bannerText, hidden: !bannerText, colour: bannerColour },
    leftovers_check: {
      checked: config.includeLeftovers,
      text: `Include leftovers (${leftovers.length})`,
    },
    quit_check: {
      checked: config.quitIfRunning,
      enabled: app.isRunning,
      hidden: !app.isRunning,
    },
    brew_check: {
      checked: config.unlinkHomebrewCask,
      enabled: Boolean(app.homebrewCask),
      hidden: !app.homebrewCask,
      text: app.homebrewCask ? `Unlink Homebrew Cask (${app.homebrewCask})` : "Unlink Homebrew Cask",
    },
    uninstall_btn: {
      enabled: !plan.blockingError,
      text: `Move ${plan.artifacts.length} ${itemNoun} to Trash`,
    },
  };

  const selectedPaths = plan.artifacts.map((artifact) => artifact.path);
  // Send the snapshot with the rows it describes. Alfred captures script args
  // at trigger time, even for async actions (alfredapp.com/help/alfredui/actions/#property-args).
  const reviewVariables = { reviewed_paths: JSON.stringify(selectedPaths) };
  const reviewedPaths = parseReviewedPaths(reviewedPathsRaw);
  const needsReview = action === "uninstall" && !plan.blockingError
    && selectedPaths.some((p) => !reviewedPaths.has(p));
  if (action === "init" || action === "refresh" || needsReview) {
    const rows = plan.artifacts.map((a) => rowFromArtifact(a, homeDir));
    const ids: ComponentUpdates = {
      ...baseIds,
      artifact_list: { data: { type: "basic", src: rows } },
      run_progress: { hidden: true, progress: 0.0 },
      status_label: {
        text: plan.blockingError
          ? "Protected application — uninstall disabled"
          : needsReview
            ? "Review the updated list before pressing ↩︎ to uninstall."
            : "Moves items safely to Trash (reversible) · Press ↩︎ to uninstall · ⌘R to rescan",
        colour: plan.blockingError ? "systemRedColor" : "secondaryLabelColor",
      },
    };

    return {
      variables: {
        ...reviewVariables,
        include_leftovers: config.includeLeftovers ? "1" : "0",
        quit_if_running: config.quitIfRunning ? "1" : "0",
        unlink_brew: config.unlinkHomebrewCask ? "1" : "0",
      },
      update: { relayout: true, ids },
    };
  }

  if (action === "uninstall") {
    const result = await executeUninstall(plan, config);
    const outcomeByPath = new Map<string, ItemOutcome>();
    for (const o of result.outcomes) {
      outcomeByPath.set(o.path, o);
    }

    const rows = plan.artifacts.map((a) =>
      rowFromArtifact(a, homeDir, outcomeByPath.get(a.path) ?? null),
    );

    const trashedCount = result.outcomes.filter((o) => o.status === "trashed").length;
    const errorCount = result.outcomes.filter((o) => o.status === "error").length;
    const reclaimedBytes = plan.artifacts
      .filter((a) => outcomeByPath.get(a.path)?.status === "trashed")
      .reduce((sum, a) => sum + a.sizeBytes, 0);

    const statusParts: string[] = [];
    if (trashedCount > 0) {
      statusParts.push(`✓ Moved ${trashedCount} ${trashedCount === 1 ? "item" : "items"} to Trash (${formatBytes(reclaimedBytes)})`);
    }
    if (result.brewUnlinked && app.homebrewCask) {
      statusParts.push(`Homebrew Cask '${app.homebrewCask}' unlinked`);
    } else if (result.brewError) {
      statusParts.push(`Homebrew unlink failed: ${result.brewError}`);
    }
    if (errorCount > 0) {
      statusParts.push(`${errorCount} failed`);
    }

    const statusColour =
      errorCount > 0 || result.brewError
        ? "systemRedColor"
        : trashedCount > 0
          ? "systemGreenColor"
          : "systemOrangeColor";

    const ids: ComponentUpdates = {
      ...baseIds,
      artifact_list: { data: { type: "basic", src: rows } },
      run_progress: { hidden: true, progress: 1.0 },
      status_label: {
        text: statusParts.join(" · ") || "Nothing removed",
        colour: statusColour,
      },
      uninstall_btn: {
        enabled: errorCount > 0,
        text: errorCount > 0 ? "Retry Failed" : "Moved to Trash",
      },
    };

    return { variables: reviewVariables, update: { relayout: true, ids } };
  }

  return {};
}

export async function main(argv: readonly string[]): Promise<number> {
  if (argv.length < 4) {
    process.stdout.write(JSON.stringify({}));
    return 0;
  }
  const [action, includeLeftoversRaw, quitIfRunningRaw, unlinkBrewRaw, ...appArgs] = argv;
  const hasReviewArg = action === "uninstall" && appArgs.at(-2) === "--reviewed-paths";
  const resp = await buildResponse(
    action,
    includeLeftoversRaw,
    quitIfRunningRaw,
    unlinkBrewRaw,
    hasReviewArg ? appArgs.slice(0, -2) : appArgs,
    hasReviewArg ? appArgs.at(-1) : undefined,
  );
  process.stdout.write(JSON.stringify(resp));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}

#!/usr/bin/env node
/** Alfred 6 UI bridge for 'App Uninstaller'. */

import os from "node:os";
import path from "node:path";
import { failureMessage, isInvokedDirectly } from "../lib/entrypoint.ts";
import { executeUninstall, type ExecutionPorts } from "../lib/executor.ts";
import { buildUninstallPlan } from "../lib/matcher.ts";
import {
  ARTIFACT_CATEGORIES,
  formatBytes,
  parseAppPath,
  shortenHome,
  type DiscoveredArtifact,
  type ItemOutcome,
  type UninstallConfig,
} from "../lib/model.ts";
import { inspectAppBundle, type InspectOptions } from "../lib/probe.ts";
import { scanLeftovers, type ScanOptions } from "../lib/scanner.ts";
import { claimRetry, fileIdentity, missing, readRetry, saveRetry } from "../lib/retry.ts";

export { parseAppPath };

export function parseBool(val: string | null | undefined, defaultVal = false): boolean {
  if (val === null || val === undefined || val === "") return defaultVal;
  const s = String(val).trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes" || s === "on";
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
  const categoryLabel = ARTIFACT_CATEGORIES[artifact.category].label;
  const shortPath = shortenHome(artifact.path, homeDir);
  const sizeStr = formatBytes(artifact.sizeBytes);
  const row = (detail: string, colour: string): UiRow => ({
    uid: artifact.path,
    "row_title.text": `[${categoryLabel}]  ${path.basename(artifact.path)}`,
    "row_detail.text": detail,
    "row_detail.colour": colour,
  });

  if (outcome) {
    if (outcome.status === "trashed") {
      return row(`✓ ${outcome.message} · ${shortPath} (${sizeStr})`, "systemGreenColor");
    }
    if (outcome.status === "skipped") {
      return row(`↷ ${outcome.message} · ${shortPath}`, "systemOrangeColor");
    }
    return row(`✗ ${outcome.message} · ${shortPath}`, "systemRedColor");
  }

  const detailParts = [shortPath, sizeStr, artifact.matchReason];
  if (artifact.requiresAdmin) detailParts.push("Admin");

  return row(detailParts.join(" · "), artifact.requiresAdmin ? "systemOrangeColor" : "secondaryLabelColor");
}

function artifactList(rows: readonly UiRow[]): ComponentUpdates["artifact_list"] {
  return { data: { type: "basic", src: rows } };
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
  options: InspectOptions & ScanOptions & { readonly ports?: ExecutionPorts } = {},
): Promise<Record<string, unknown>> {
  const appPath = parseAppPath(appArgs);
  if (!appPath) {
    return errorResponse("App Uninstaller", "No application bundle (.app) was passed.");
  }

  const homeDir = options.homeDir ?? os.homedir();
  const retryDir = path.join(homeDir, "Library/Caches/kau.sh.alfred.appuninstaller/retries");
  const reviewedPaths = parseReviewedPaths(reviewedPathsRaw);
  const token = action !== "init" && [...reviewedPaths].find((p) => p.startsWith("retry:"));
  const retry = token ? await readRetry(retryDir, token, appPath) : null;
  if (token && !retry) return errorResponse("Retry unavailable", "The app changed or the retry expired.");
  const app = retry?.app ?? await inspectAppBundle(appPath, options);
  if (!app) {
    return errorResponse(
      "Application Not Found",
      `Not a valid .app bundle: ${shortenHome(appPath, os.homedir())}`,
    );
  }

  const config: UninstallConfig = {
    includeLeftovers: parseBool(includeLeftoversRaw, true),
    quitIfRunning: !retry && parseBool(quitIfRunningRaw, true),
    unlinkHomebrewCask: !retry && parseBool(unlinkBrewRaw, true),
  };

  const leftovers = await scanLeftovers(app, options);
  const scanned = buildUninstallPlan(app, leftovers, config);
  const failed = new Map(retry?.failed);
  const plan = retry ? {
    ...scanned,
    artifacts: scanned.artifacts.filter((a) => failed.has(a.path) && reviewedPaths.has(a.path)),
  } : scanned;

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
      text: app.homebrewCask ? `Also run brew uninstall --cask --force ${app.homebrewCask}` : "Also uninstall Homebrew Cask",
    },
    uninstall_btn: {
      enabled: !plan.blockingError,
      text: retry ? "Retry Failed" : `Move ${plan.artifacts.length} ${itemNoun} to Trash`,
    },
  };

  const selectedPaths = plan.artifacts.map((artifact) => artifact.path);
  // Alfred captures script args at trigger time, including for async actions.
  // Review both the listed paths and any separate Homebrew uninstall.
  const brewAction = config.unlinkHomebrewCask && app.homebrewCask ? `brew:${app.homebrewCask}` : null;
  const reviewItems = brewAction ? [...selectedPaths, brewAction] : selectedPaths;
  const reviewVariables = { reviewed_paths: retry ? reviewedPathsRaw : JSON.stringify(reviewItems) };
  const needsReview = action === "uninstall" && !plan.blockingError
    && reviewItems.some((p) => !reviewedPaths.has(p));
  if (action === "init" || action === "refresh" || needsReview) {
    const rows = plan.artifacts.map((a) => rowFromArtifact(a, homeDir));
    const ids: ComponentUpdates = {
      ...baseIds,
      artifact_list: artifactList(rows),
      run_progress: { hidden: true, progress: 0.0 },
      status_label: {
        text: plan.blockingError
          ? "Protected application — uninstall disabled"
          : needsReview
            ? brewAction
              ? "Review the updated list and Homebrew action; it may remove files outside this list."
              : "Review the updated list before pressing ↩︎ to uninstall."
            : brewAction
              ? "Homebrew uninstall may remove files outside this list · Press ↩︎ to uninstall"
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
    const identities = new Map(await Promise.all(plan.artifacts.map(async (a) =>
      [a.path, await fileIdentity(a.path)] as const,
    )));
    if (retry && (plan.artifacts.length !== failed.size
      || (!failed.has(app.path) && !(await missing(app.path)))
      || plan.artifacts.some((a) => identities.get(a.path) !== failed.get(a.path)))) {
      const response = errorResponse("Retry not ready", "Check the selected options and items, then retry. Nothing was removed.");
      return { ...response, variables: { reviewed_paths: reviewedPathsRaw },
        update: { relayout: true, ids: { ...baseIds,
          status_label: { text: "Check the selected options and items, then retry. Nothing was removed.", colour: "systemRedColor" },
          uninstall_btn: { enabled: true, text: "Retry Failed" } } } };
    }
    if (retry && token && !(await claimRetry(retryDir, token))) {
      return errorResponse("Retry unavailable", "The retry was already claimed.");
    }
    const result = await executeUninstall(plan, config, options.ports);
    const outcomeByPath = new Map<string, ItemOutcome>();
    for (const o of result.outcomes) {
      outcomeByPath.set(o.path, o);
    }

    const rows = plan.artifacts.map((a) =>
      rowFromArtifact(a, homeDir, outcomeByPath.get(a.path) ?? null),
    );

    const trashedCount = result.outcomes.filter((o) => o.status === "trashed").length;
    const errorCount = result.outcomes.filter((o) => o.status === "error").length;
    const trashedBytes = plan.artifacts
      .filter((a) => outcomeByPath.get(a.path)?.status === "trashed")
      .reduce((sum, a) => sum + a.sizeBytes, 0);

    const statusParts: string[] = [];
    if (trashedCount > 0) {
      statusParts.push(`✓ Moved ${trashedCount} ${trashedCount === 1 ? "item" : "items"} to Trash (${formatBytes(trashedBytes)})`);
    }
    if (result.brewUnlinked && app.homebrewCask) {
      statusParts.push(`Homebrew Cask '${app.homebrewCask}' uninstalled`);
    } else if (result.brewError) {
      statusParts.push(`Homebrew uninstall failed: ${result.brewError}`);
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

    let nextReview = reviewVariables.reviewed_paths;
    let canRetry = errorCount > 0 && !plan.blockingError;
    if (canRetry) {
      const failedItems: [string, string][] = [];
      for (const item of result.outcomes) {
        const identity = identities.get(item.path);
        if (item.status === "error" && identity) failedItems.push([item.path, identity]);
      }
      const failedAppIdentity = failedItems.find(([file]) => file === app.path)?.[1];
      canRetry = failedItems.length === errorCount && (failedAppIdentity
        ? await fileIdentity(app.path) === failedAppIdentity
        : await missing(app.path));
      if (canRetry) {
        try {
          nextReview = await saveRetry(retryDir, {
            app: { ...app, isRunning: false, homebrewCask: null }, failed: failedItems,
          });
        } catch {
          canRetry = false;
        }
      }
      if (!canRetry) statusParts.push("Could not verify a safe retry");
    }

    const ids: ComponentUpdates = {
      ...baseIds,
      artifact_list: artifactList(rows),
      run_progress: { hidden: true, progress: 1.0 },
      status_label: {
        text: statusParts.join(" · ") || "Nothing removed",
        colour: statusColour,
      },
      uninstall_btn: {
        enabled: canRetry,
        text: canRetry ? "Retry Failed" : errorCount ? "Retry unavailable" : "Moved to Trash",
      },
    };

    return { variables: { reviewed_paths: nextReview }, update: { relayout: true, ids } };
  }

  return {};
}

export async function main(argv: readonly string[]): Promise<number> {
  if (argv.length < 4) {
    process.stdout.write(JSON.stringify({}));
    return 0;
  }
  const [action, includeLeftoversRaw, quitIfRunningRaw, unlinkBrewRaw, ...appArgs] = argv;
  const hasReviewArg = appArgs.at(-2) === "--reviewed-paths";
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

if (isInvokedDirectly(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stdout.write(JSON.stringify(errorResponse("Uninstall failed", failureMessage(error))));
  }
}

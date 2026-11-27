/** Side-effecting execution layer: quit app, move items to macOS Trash via Finder, unlink Homebrew Cask. */

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";
import type {
  AppBundle,
  ItemOutcome,
  UninstallConfig,
  UninstallPlan,
  UninstallResult,
} from "./model.ts";
import { isAppRunning } from "./probe.ts";

const execFileAsync = promisify(execFile);

export interface ExecutionPorts {
  readonly quitApp: (app: AppBundle) => Promise<boolean>;
  readonly trashPaths: (paths: readonly string[]) => Promise<ItemOutcome[]>;
  readonly unlinkCask: (token: string) => Promise<{ readonly ok: boolean; readonly error: string | null }>;
  readonly pathExists: (p: string) => Promise<boolean>;
}

async function defaultPathExists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

export async function quitApplication(app: AppBundle): Promise<boolean> {
  try {
    const script = app.bundleId
      ? `on run argv\n  tell application id (item 1 of argv) to quit\nend run`
      : `on run argv\n  tell application (POSIX file (item 1 of argv) as text) to quit\nend run`;
    const arg = app.bundleId ?? app.path;
    await execFileAsync("/usr/bin/osascript", ["-e", script, arg], { timeout: 6000 });
  } catch {
    // App may have already exited or declined AppleScript; check process below
  }

  for (let i = 0; i < 10; i++) {
    const stillRunning = await isAppRunning(app.path);
    if (!stillRunning) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  return !(await isAppRunning(app.path));
}

async function finderDeleteBatch(paths: readonly string[]): Promise<void> {
  const script = [
    "on run argv",
    "  set fileList to {}",
    "  repeat with p in argv",
    "    set end of fileList to (POSIX file (contents of p)) as alias",
    "  end repeat",
    '  tell application "Finder" to delete fileList',
    "end run",
  ].join("\n");

  await execFileAsync("/usr/bin/osascript", ["-e", script, ...paths], {
    timeout: 60_000,
  });
}

export async function moveToTrashViaFinder(paths: readonly string[]): Promise<ItemOutcome[]> {
  if (paths.length === 0) return [];

  // Fast path: move all items in a single Finder transaction (single auth prompt if needed)
  try {
    await finderDeleteBatch(paths);
    return paths.map((p) => ({
      path: p,
      status: "trashed",
      message: "Moved to Trash",
    }));
  } catch {
    // Fall back to individual items so one missing/locked item does not block the rest
  }

  const outcomes: ItemOutcome[] = [];
  for (const p of paths) {
    const exists = await defaultPathExists(p);
    if (!exists) {
      outcomes.push({ path: p, status: "skipped", message: "Already removed" });
      continue;
    }
    try {
      await finderDeleteBatch([p]);
      outcomes.push({ path: p, status: "trashed", message: "Moved to Trash" });
    } catch (err) {
      const msg = err instanceof Error ? err.message.split("\n")[0] : String(err);
      outcomes.push({
        path: p,
        status: "error",
        message: msg.replace(/^Command failed:.*?\n?/, "").trim() || "Failed to move to Trash",
      });
    }
  }
  return outcomes;
}

export async function unlinkHomebrewCask(
  token: string,
): Promise<{ readonly ok: boolean; readonly error: string | null }> {
  const env = {
    ...process.env,
    PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ""}`,
    HOMEBREW_NO_AUTO_UPDATE: "1",
    HOMEBREW_NO_ENV_HINTS: "1",
  };
  try {
    await execFileAsync("brew", ["uninstall", "--cask", "--force", token], {
      env,
      timeout: 30_000,
    });
    return { ok: true, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message.split("\n")[0] : String(err);
    return { ok: false, error: msg || `brew uninstall --cask ${token} failed` };
  }
}

const DEFAULT_PORTS: ExecutionPorts = {
  quitApp: quitApplication,
  trashPaths: moveToTrashViaFinder,
  unlinkCask: unlinkHomebrewCask,
  pathExists: defaultPathExists,
};

export async function executeUninstall(
  plan: UninstallPlan,
  config: UninstallConfig,
  ports: ExecutionPorts = DEFAULT_PORTS,
): Promise<UninstallResult> {
  if (plan.blockingError) {
    return {
      app: plan.app,
      outcomes: plan.artifacts.map((a) => ({
        path: a.path,
        status: "error",
        message: plan.blockingError ?? "Blocked",
      })),
      quitAttempted: false,
      quitSucceeded: false,
      brewUnlinked: false,
      brewError: null,
    };
  }

  let quitAttempted = false;
  let quitSucceeded = true;

  if (plan.app.isRunning && config.quitIfRunning) {
    quitAttempted = true;
    quitSucceeded = await ports.quitApp(plan.app);
    if (!quitSucceeded) {
      return {
        app: plan.app,
        outcomes: plan.artifacts.map((a) => ({
          path: a.path,
          status: "error",
          message: "App did not quit — quit it manually and retry",
        })),
        quitAttempted: true,
        quitSucceeded: false,
        brewUnlinked: false,
        brewError: null,
      };
    }
  }

  const existingPaths: string[] = [];
  const skippedOutcomes: ItemOutcome[] = [];
  for (const artifact of plan.artifacts) {
    if (await ports.pathExists(artifact.path)) {
      existingPaths.push(artifact.path);
    } else {
      skippedOutcomes.push({
        path: artifact.path,
        status: "skipped",
        message: "Already removed",
      });
    }
  }

  const trashOutcomes = await ports.trashPaths(existingPaths);
  const outcomeByPath = new Map<string, ItemOutcome>();
  for (const o of [...skippedOutcomes, ...trashOutcomes]) {
    outcomeByPath.set(o.path, o);
  }

  const orderedOutcomes = plan.artifacts.map(
    (a) =>
      outcomeByPath.get(a.path) ?? {
        path: a.path,
        status: "error" as const,
        message: "Unknown status",
      },
  );

  let brewUnlinked = false;
  let brewError: string | null = null;
  if (config.unlinkHomebrewCask && plan.app.homebrewCask) {
    const appOutcome = outcomeByPath.get(plan.app.path);
    if (appOutcome && (appOutcome.status === "trashed" || appOutcome.status === "skipped")) {
      const brewRes = await ports.unlinkCask(plan.app.homebrewCask);
      brewUnlinked = brewRes.ok;
      brewError = brewRes.error;
    }
  }

  return {
    app: plan.app,
    outcomes: orderedOutcomes,
    quitAttempted,
    quitSucceeded,
    brewUnlinked,
    brewError,
  };
}

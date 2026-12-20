/** Mole (`mo uninstall`) detection, command formatting, and uninstall routing. */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  parseAppPath,
  stripTrailingSlashes,
  type AppProtection,
} from "./model.ts";
import { inspectAppProtection, readPlistJson } from "./probe.ts";

export type UninstallEngine = "auto" | "builtin";

export type MoleDataMode = "default" | "with_data" | "keep_data";

export type UninstallRoute =
  | { readonly kind: "mole"; readonly command: string }
  | { readonly kind: "builtin"; readonly appPath: string };

const DEFAULT_MOLE_SEARCH_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"] as const;

/**
 * Characters whose interpretation inside single quotes differs across fish,
 * zsh, and bash (`'` and `\`), plus ASCII control characters.
 */
const UNSAFE_CROSS_SHELL_CHARS = /['\\\x00-\x1f\x7f]/;
const BARE_BINARY_PATH = /^[A-Za-z0-9._/@:+-]+$/;
const BARE_TARGET_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

export function parseUninstallEngine(raw: string | undefined): UninstallEngine {
  return raw?.trim().toLowerCase() === "builtin" ? "builtin" : "auto";
}

export function parseMoleDataMode(raw: string | undefined): MoleDataMode {
  switch (raw?.trim().toLowerCase()) {
    case "with_data":
    case "with-data":
      return "with_data";
    case "keep_data":
    case "keep-data":
      return "keep_data";
    default:
      return "default";
  }
}

/**
 * Matches Mole's `uninstall_print_app_search_dirs()` and depth-3 scan rules.
 * Apps outside these roots (e.g. `~/Downloads/Foo.app` via Universal Action)
 * are not indexed by `mo uninstall`, so they fall back to the built-in UI.
 */
export function isMoleDiscoverableAppPath(appPath: string, homeDir: string): boolean {
  const normalized = stripTrailingSlashes(path.resolve(appPath));
  if (!/\.app$/i.test(normalized)) return false;

  const cleanHome = stripTrailingSlashes(path.resolve(homeDir));
  const roots = [
    "/Applications",
    `${cleanHome}/Applications`,
    "/Library/Input Methods",
    `${cleanHome}/Library/Input Methods`,
  ];

  const volumeMatch = normalized.match(/^(\/Volumes\/[^/]+\/Applications)\//);
  if (volumeMatch) {
    roots.push(volumeMatch[1]);
  }

  for (const root of roots) {
    const prefix = `${root}/`;
    if (!normalized.startsWith(prefix)) continue;
    const rel = normalized.slice(prefix.length);
    const segments = rel.split("/").filter(Boolean);
    if (segments.length < 1 || segments.length > 3) return false;
    // Mole prunes hidden parent directories (e.g. updater staging dirs).
    const parentDirs = segments.slice(0, -1);
    if (parentDirs.some((seg) => seg.startsWith("."))) return false;
    return true;
  }

  return false;
}

function formatCrossShellToken(value: string, barePattern: RegExp): string | null {
  if (!value || UNSAFE_CROSS_SHELL_CHARS.test(value)) return null;
  if (barePattern.test(value)) return value;
  return `'${value}'`;
}

/**
 * Builds a single-line `mo uninstall` command whose quoting is identical in
 * fish, zsh, and bash. Returns null if the target cannot be represented safely
 * across all three shells, allowing the caller to fall back to the built-in UI.
 */
export function buildMoleUninstallCommand(
  moBinary: string,
  appPath: string,
  dataMode: MoleDataMode,
): string | null {
  const normalizedApp = stripTrailingSlashes(appPath);
  const basename = path.basename(normalizedApp);
  if (!/\.app$/i.test(basename)) return null;

  const targetName = basename.replace(/\.app$/i, "");
  if (!targetName.trim()) return null;

  const binToken = formatCrossShellToken(moBinary, BARE_BINARY_PATH);
  const targetToken = formatCrossShellToken(targetName, BARE_TARGET_NAME);
  if (!binToken || !targetToken) return null;

  const args = [binToken, "uninstall"];
  if (dataMode === "with_data") {
    args.push("--with-data");
  } else if (dataMode === "keep_data") {
    args.push("--keep-data");
  }
  args.push("--", targetToken);
  return args.join(" ");
}

export interface RouteDecisionInput {
  readonly appPath: string | null;
  readonly rawArg: string;
  readonly engine: UninstallEngine;
  readonly dataMode: MoleDataMode;
  readonly moBinary: string | null;
  readonly appExists: boolean;
  readonly protection: AppProtection;
  readonly homeDir: string;
}

export function decideUninstallRoute(input: RouteDecisionInput): UninstallRoute {
  const fallbackPath = input.appPath ?? input.rawArg;
  if (
    !input.appPath ||
    input.engine === "builtin" ||
    !input.moBinary ||
    !input.appExists ||
    input.protection.kind !== "none" ||
    !isMoleDiscoverableAppPath(input.appPath, input.homeDir)
  ) {
    return { kind: "builtin", appPath: fallbackPath };
  }

  const command = buildMoleUninstallCommand(input.moBinary, input.appPath, input.dataMode);
  if (!command) {
    return { kind: "builtin", appPath: fallbackPath };
  }
  return { kind: "mole", command };
}

export async function findMoleBinary(searchDirs?: readonly string[]): Promise<string | null> {
  const rawDirs = searchDirs ?? [
    ...DEFAULT_MOLE_SEARCH_DIRS,
    ...(process.env.PATH ?? "").split(path.delimiter),
  ];
  const seen = new Set<string>();

  for (const dir of rawDirs) {
    const trimmed = dir.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);

    const candidate = path.join(trimmed, "mo");
    try {
      const stat = await fs.stat(candidate);
      if (!stat.isFile()) continue;
      await fs.access(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Not executable in this directory.
    }
  }

  return null;
}

export interface ResolveRouteOptions {
  readonly engine?: UninstallEngine;
  readonly dataMode?: MoleDataMode;
  readonly searchDirs?: readonly string[];
  readonly homeDir?: string;
}

export async function resolveUninstallRoute(
  rawArgs: readonly string[],
  options: ResolveRouteOptions = {},
): Promise<UninstallRoute> {
  const rawArg = rawArgs[0] ?? "";
  const parsedPath = parseAppPath(rawArgs);
  const engine = options.engine ?? parseUninstallEngine(process.env.uninstall_engine);
  const dataMode = options.dataMode ?? parseMoleDataMode(process.env.mole_data_mode);
  const homeDir = options.homeDir ?? os.homedir();

  if (!parsedPath || engine === "builtin") {
    return { kind: "builtin", appPath: parsedPath ?? rawArg };
  }

  const moBinary = await findMoleBinary(options.searchDirs);
  if (!moBinary) {
    return { kind: "builtin", appPath: parsedPath };
  }

  const resolvedPath = path.resolve(parsedPath);
  let appExists = false;
  if (/\.app$/i.test(resolvedPath)) {
    try {
      appExists = (await fs.stat(resolvedPath)).isDirectory();
    } catch {
      appExists = false;
    }
  }

  if (!appExists || !isMoleDiscoverableAppPath(resolvedPath, homeDir)) {
    return { kind: "builtin", appPath: parsedPath };
  }

  const plist = await readPlistJson(path.join(resolvedPath, "Contents", "Info.plist"));
  const rawBundleId = plist?.CFBundleIdentifier;
  const bundleId = typeof rawBundleId === "string" && rawBundleId.trim() ? rawBundleId.trim() : null;
  const protection = await inspectAppProtection(resolvedPath, bundleId);

  return decideUninstallRoute({
    appPath: resolvedPath,
    rawArg,
    engine,
    dataMode,
    moBinary,
    appExists,
    protection,
    homeDir,
  });
}

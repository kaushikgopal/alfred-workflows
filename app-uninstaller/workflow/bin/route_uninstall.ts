#!/usr/bin/env node
/** Routes uninstall requests to Mole (`mo uninstall`) when available, else built-in Alfred UI. */

import { isInvokedDirectly } from "../lib/entrypoint.ts";
import { resolveUninstallRoute, type ResolveRouteOptions } from "../lib/mole.ts";

export interface AlfredRoutePayload {
  readonly alfredworkflow: {
    readonly arg: string;
    readonly variables: {
      readonly route: "mole" | "builtin";
    };
  };
}

export async function buildRoutePayload(
  argv: readonly string[],
  options?: ResolveRouteOptions,
): Promise<AlfredRoutePayload> {
  const decision = await resolveUninstallRoute(argv, options);
  if (decision.kind === "mole") {
    return {
      alfredworkflow: {
        arg: decision.command,
        variables: { route: "mole" },
      },
    };
  }
  return {
    alfredworkflow: {
      arg: decision.appPath,
      variables: { route: "builtin" },
    },
  };
}

export async function main(argv: readonly string[]): Promise<number> {
  const payload = await buildRoutePayload(argv);
  process.stdout.write(JSON.stringify(payload));
  return 0;
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch {
    // Routing must never strand the user; the built-in UI reports its own errors.
    process.stdout.write(JSON.stringify({ alfredworkflow: { arg: process.argv[2] ?? "", variables: { route: "builtin" } } }));
  }
}

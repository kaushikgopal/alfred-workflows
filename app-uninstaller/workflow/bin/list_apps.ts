#!/usr/bin/env node
/** Alfred Script Filter listing installed macOS applications for 'uninstall'. */

import os from "node:os";
import path from "node:path";
import { failureMessage, isInvokedDirectly } from "../lib/entrypoint.ts";
import {
  buildMoleUninstallCommand,
  findMoleBinary,
  isMoleDiscoverableAppPath,
  parseUninstallEngine,
} from "../lib/mole.ts";
import { shortenHome } from "../lib/model.ts";
import { listInstalledApps } from "../lib/probe.ts";

export async function main(): Promise<number> {
  const engine = parseUninstallEngine(process.env.uninstall_engine);
  const [apps, moBinary] = await Promise.all([
    listInstalledApps(),
    engine === "auto" ? findMoleBinary() : Promise.resolve(null),
  ]);
  const home = os.homedir();

  const items = apps.map((app) => {
    const usesMole =
      moBinary !== null &&
      isMoleDiscoverableAppPath(app.path, home) &&
      buildMoleUninstallCommand(moBinary, app.path, "default") !== null;

    const metaParts: string[] = [];
    if (app.version) metaParts.push(`v${app.version}`);
    if (app.bundleId) metaParts.push(app.bundleId);
    metaParts.push(shortenHome(app.path, home));
    if (usesMole) metaParts.push("via Mole");

    const basename = path.basename(app.path, ".app");
    const matchTerms = [app.name, basename, app.bundleId ?? ""].filter(Boolean).join(" ");

    return {
      uid: app.path,
      title: app.name,
      subtitle: metaParts.join(" · "),
      arg: app.path,
      match: matchTerms,
      type: "file",
      icon: {
        type: "fileicon",
        path: app.path,
      },
      text: {
        copy: app.path,
        largetype: `${app.name}\n${app.bundleId ?? ""}\n${app.path}`,
      },
      ...(usesMole
        ? {
            mods: {
              alt: {
                valid: true,
                arg: app.path,
                subtitle: "Review leftovers in built-in Alfred UI",
              },
            },
          }
        : {}),
    };
  });

  if (items.length === 0) {
    items.push({
      uid: "none",
      title: "No uninstallable applications found",
      subtitle: "Checked /Applications and ~/Applications",
      arg: "",
      match: "",
      type: "default",
      icon: { type: "fileicon", path: "/Applications" },
      text: { copy: "", largetype: "No uninstallable applications found" },
    });
  }

  process.stdout.write(JSON.stringify({ items }));
  return 0;
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    process.exitCode = await main();
  } catch (error) {
    process.stdout.write(JSON.stringify({ items: [{ title: "Could not list applications", subtitle: failureMessage(error), valid: false }] }));
  }
}

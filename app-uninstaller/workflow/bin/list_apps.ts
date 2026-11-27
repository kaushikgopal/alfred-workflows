#!/usr/bin/env node
/** Alfred Script Filter listing installed macOS applications for 'uninstall'. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { shortenHome } from "../lib/model.ts";
import { listInstalledApps } from "../lib/probe.ts";

export async function main(): Promise<number> {
  const apps = await listInstalledApps();
  const home = os.homedir();

  const items = apps.map((app) => {
    const metaParts: string[] = [];
    if (app.version) metaParts.push(`v${app.version}`);
    if (app.bundleId) metaParts.push(app.bundleId);
    metaParts.push(shortenHome(app.path, home));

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

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.exitCode = await main();
}

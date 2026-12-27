import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const BINARY = path.resolve("app-uninstaller/workflow/bin/app-uninstaller");

it("keeps shared app group containers out of the default uninstall plan", async () => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "shared-groups-"));
  try {
    const app = path.join(homeDir, "Example.app");
    const contents = path.join(app, "Contents");
    await fs.mkdir(contents, { recursive: true });
    await fs.writeFile(
      path.join(contents, "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleDisplayName</key><string>Example</string>
  <key>CFBundleIdentifier</key><string>com.example.app</string>
</dict></plist>`,
    );
    const groupContainer = path.join(homeDir, "Library/Group Containers/com.example.app");
    const cache = path.join(homeDir, "Library/Caches/com.example.app");
    await fs.mkdir(groupContainer, { recursive: true });
    await fs.mkdir(cache, { recursive: true });

    const { stdout } = await execFileAsync(
      "/usr/bin/sandbox-exec",
      [
        "-p",
        '(version 1) (allow default) (deny process-exec (literal "/usr/bin/osascript") (literal "/usr/bin/du") (literal "/usr/bin/codesign"))',
        BINARY,
        "ui",
        "init",
        "1",
        "0",
        "0",
        app,
      ],
      { env: { ...process.env, HOME: homeDir }, timeout: 10_000 },
    );
    const resp = JSON.parse(stdout) as {
      update: {
        ids: {
          artifact_list: { data: { src: { uid: string }[] } };
          warning_label: { text: string; hidden: boolean };
        };
      };
    };
    assert.deepEqual(
      resp.update.ids.artifact_list.data.src.map((row) => row.uid),
      [app, cache],
    );
    assert.equal(resp.update.ids.warning_label.hidden, false);
    assert.match(resp.update.ids.warning_label.text, /Shared app group data was kept/);
  } finally {
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

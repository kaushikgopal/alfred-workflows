import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("Blood packages switch architectures even with an existing binary", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "blood-pack-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const path of ["scripts/pack.sh", "scripts/build-blood.sh", "nato/src-blood", "nato/workflow/info.plist"]) {
    cpSync(path, join(cwd, path), { recursive: true });
  }

  function packageArchs(...flags: string[]) {
    execFileSync("./scripts/pack.sh", [...flags, "nato"], { cwd });
    const binary = execFileSync("unzip", ["-p", "nato/nato.alfredworkflow", "bin/nato"], { cwd });
    writeFileSync(join(cwd, "packed"), binary);
    return execFileSync("lipo", ["-archs", "packed"], { cwd, encoding: "utf8" }).trim().split(/\s+/).sort();
  }

  assert.deepEqual(packageArchs(), ["arm64"]);
  assert.deepEqual(packageArchs("--universal"), ["arm64", "x86_64"]);
  assert.deepEqual(packageArchs(), ["arm64"]);
});

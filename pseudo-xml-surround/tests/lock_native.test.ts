import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

for (const workflow of ["pseudo-xml-surround", "world-time"]) {
  test(`native JXA lock opens and contends: ${workflow}`, { skip: process.platform !== "darwin" }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-lock-test-"));
    try {
      const sourcePath = path.join(root, workflow, "workflow", workflow === "world-time" ? "fetch_meta.js" : "clipboard.js");
      const source = fs.readFileSync(sourcePath, "utf8").replace("function run(", "function workflowRun(");
      if (workflow === "world-time") {
        fs.copyFileSync(path.join(root, workflow, "workflow", "cache-contract.json"), path.join(dir, "cache-contract.json"));
      }
      const script = path.join(dir, "fixture.js");
      fs.writeFileSync(script, `${source}\nfunction run(args) {
        const path = args[0];
        const first = openLockFile(path);
        if (first < 0) throw new Error('first open failed');
        if ($.flock(first, 6) !== 0) throw new Error('first lock failed');
        const second = openLockFile(path);
        if (second < 0) throw new Error('second open failed');
        if ($.flock(second, 6) === 0) throw new Error('contention not enforced');
        $.close(first);
        if ($.flock(second, 6) !== 0) throw new Error('lock not released');
        $.close(second);
      }`);
      const lock = path.join(dir, "lock");
      const run = () => execFileSync("/usr/bin/osascript", ["-l", "JavaScript", script, lock]);
      run();
      assert.equal(fs.statSync(lock).mode & 0o777, 0o600);
      const inode = fs.statSync(lock).ino;
      fs.chmodSync(lock, 0);
      run();
      assert.equal(fs.statSync(lock).ino, inode);
      assert.equal(fs.statSync(lock).mode & 0o777, 0o600);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("native world-time leaves a recent legacy PID lock untouched", { skip: process.platform !== "darwin" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "world-time-lock-test-"));
  try {
    const lock = path.join(dir, ".lock-testville");
    fs.writeFileSync(lock, "123");
    const city = { slug: "testville", city: "Testville", country: "", lat: null, lon: null,
      customPhoto: null, needPhoto: false, needWeather: false, needGooglePollen: false };
    execFileSync("/usr/bin/osascript", ["-l", "JavaScript", path.join(root, "world-time/workflow/fetch_meta.js"), dir, JSON.stringify([city])]);
    assert.equal(fs.readFileSync(lock, "utf8"), "123");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

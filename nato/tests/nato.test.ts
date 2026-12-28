import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

test("NATO rows preserve order and repeats and all open the full spelling", () => {
  const output = execFileSync("./bin/nato", ["xX7 a!"], {
    cwd: new URL("../workflow/", import.meta.url),
    encoding: "utf8",
  });
  const arg = "X-ray X-ray Seven Space Alfa !";
  assert.deepEqual(JSON.parse(output), {
    skipknowledge: true,
    items: [
      { title: "X — X-ray", arg },
      { title: "X — X-ray", arg },
      { title: "7 — Seven", arg },
      { title: "␣ — Space", arg },
      { title: "A — Alfa", arg },
      { title: "!", arg },
    ],
  });
});

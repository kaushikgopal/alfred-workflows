import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const generatorPath = path.resolve(__dirname, "../workflow/generate-unicode.py");

type CatalogItem = {
  uid: string;
  arg: string;
  icon: { path: string };
};

type GeneratorFixture = {
  root: string;
  workflow: string;
  icons: string;
  bin: string;
  marker: string;
};

function createGeneratorFixture(catalogs: {
  symbols: CatalogItem[];
  emojis: CatalogItem[];
  unicode: CatalogItem[];
}): GeneratorFixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-generator-"));
  const workflow = path.join(root, "workflow");
  const bin = path.join(root, "bin");
  const icons = path.join(workflow, "icons");
  const marker = path.join(root, "swift-called");
  const data = path.join(workflow, "data");
  fs.mkdirSync(icons, { recursive: true });
  fs.mkdirSync(bin);
  fs.mkdirSync(data);
  fs.copyFileSync(generatorPath, path.join(workflow, "generate-unicode.py"));
  fs.writeFileSync(path.join(bin, "swift"), `#!/usr/bin/env python3
import os
import sys

with open(os.environ["FAKE_SWIFT_MARKER"], "a", encoding="utf-8") as marker:
    marker.write("called\\n")
count = len(sys.stdin.read().splitlines())
sys.stdout.write("8 8 120 120\\n" * count)
`);
  fs.chmodSync(path.join(bin, "swift"), 0o755);
  for (const [name, items] of Object.entries(catalogs)) {
    fs.writeFileSync(path.join(data, `${name}.json`), JSON.stringify(items));
  }
  return { root, workflow, icons, bin, marker };
}

function runGenerator(fixture: GeneratorFixture, args = ["--render-icons"]) {
  return spawnSync("python3", [path.join(fixture.workflow, "generate-unicode.py"), ...args], {
    cwd: fixture.workflow,
    env: {
      ...process.env,
      PATH: `${fixture.bin}${path.delimiter}${process.env.PATH ?? ""}`,
      FAKE_SWIFT_MARKER: fixture.marker,
    },
    encoding: "utf8",
    timeout: 15_000,
  });
}

test("render-icons rejects SVG paths outside icons before invoking Swift or writing", () => {
  const attacks = [
    { name: "parent traversal", prepare: (fixture: GeneratorFixture) => ({
      iconPath: "../escaped.svg",
      target: path.join(fixture.root, "escaped.svg"),
    }) },
    { name: "nested traversal", prepare: (fixture: GeneratorFixture) => ({
      iconPath: "icons/../../escaped.svg",
      target: path.join(fixture.root, "escaped.svg"),
    }) },
    { name: "absolute path", prepare: (fixture: GeneratorFixture) => ({
      iconPath: path.join(fixture.root, "absolute.svg"),
      target: path.join(fixture.root, "absolute.svg"),
    }) },
    { name: "symlinked child", prepare: (fixture: GeneratorFixture) => {
      const outside = path.join(fixture.root, "outside");
      fs.mkdirSync(outside);
      fs.symlinkSync(outside, path.join(fixture.icons, "linked"), "dir");
      return { iconPath: "icons/linked/escaped.svg", target: path.join(outside, "escaped.svg") };
    } },
    { name: "symlinked icons directory", prepare: (fixture: GeneratorFixture) => {
      const outside = path.join(fixture.root, "outside");
      fs.mkdirSync(outside);
      fs.rmSync(fixture.icons, { recursive: true });
      fs.symlinkSync(outside, fixture.icons, "dir");
      return { iconPath: "icons/escaped.svg", target: path.join(outside, "escaped.svg") };
    } },
  ];

  for (const attack of attacks) {
    const fixture = createGeneratorFixture({ symbols: [], emojis: [], unicode: [] });
    try {
      const { iconPath, target } = attack.prepare(fixture);
      const item = { uid: "unicode-escape", arg: "A", icon: { path: iconPath } };
      fs.writeFileSync(path.join(fixture.workflow, "data", "symbols.json"), JSON.stringify([item]));
      const result = runGenerator(fixture);

      assert.equal(fs.existsSync(target), false, attack.name);
      assert.equal(fs.existsSync(fixture.marker), false, attack.name);
      assert.equal(result.status, 2, result.stderr);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("unicode-escape: icon path must stay under icons/"));
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  }
});

test("render-icons preserves valid SVG output and leaves curated PNGs untouched", () => {
  const fixture = createGeneratorFixture({
    symbols: [{ uid: "symbol-0001", arg: "↖", icon: { path: "icons/symbol-0001.png" } }],
    emojis: [{ uid: "1F600", arg: "B", icon: { path: "icons/second.svg" } }],
    unicode: [{ uid: "unicode-0041", arg: "A", icon: { path: "icons/first.svg" } }],
  });
  const pngPath = path.join(fixture.icons, "symbol-0001.png");
  const expectedSvg = (char: string, font: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><text x="128" y="128" text-anchor="middle" ${font}>${char}</text></svg>\n`;

  try {
    fs.writeFileSync(pngPath, "curated PNG sentinel");
    const result = runGenerator(fixture);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "Rendered 2 SVG icons\n");
    assert.equal(
      fs.readFileSync(path.join(fixture.icons, "first.svg"), "utf8"),
      expectedSvg("A", 'font-family="-apple-system, sans-serif" font-size="96" font-weight="500" fill="#8c8c8c"')
    );
    assert.equal(
      fs.readFileSync(path.join(fixture.icons, "second.svg"), "utf8"),
      expectedSvg("B", 'font-family="Apple Color Emoji, -apple-system, sans-serif" font-size="96"')
    );
    assert.equal(fs.readFileSync(pngPath, "utf8"), "curated PNG sentinel");
    assert.equal(fs.readFileSync(fixture.marker, "utf8"), "called\ncalled\n");
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("normal generation rejects an escaping SVG path before Swift or changing Unicode rows", () => {
  const fixture = createGeneratorFixture({
    symbols: [{ uid: "unicode-escape", arg: "A", icon: { path: "../escaped.svg" } }],
    emojis: [],
    unicode: [],
  });
  const unicodePath = path.join(fixture.workflow, "data", "unicode.json");
  const originalUnicode = fs.readFileSync(unicodePath, "utf8");

  try {
    const result = runGenerator(fixture, []);

    assert.equal(fs.existsSync(path.join(fixture.root, "escaped.svg")), false);
    assert.equal(fs.existsSync(fixture.marker), false);
    assert.equal(fs.readFileSync(unicodePath, "utf8"), originalUnicode);
    assert.equal(result.status, 2);
    assert.ok(result.stderr.includes("unicode-escape: icon path must stay under icons/"));
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("render-icons reports an item ID when Swift reports no visible ink", () => {
  const fixture = createGeneratorFixture({
    symbols: [],
    emojis: [],
    unicode: [{ uid: "unicode-0041", arg: "A", icon: { path: "icons/unicode-0041.svg" } }],
  });
  fs.writeFileSync(path.join(fixture.bin, "swift"), `#!/usr/bin/env python3
import sys
sys.stdin.read()
sys.stdout.write("no visible ink\\n")
`);
  fs.chmodSync(path.join(fixture.bin, "swift"), 0o755);

  try {
    const result = runGenerator(fixture);

    assert.equal(result.status, 2, result.stderr);
    assert.ok(result.stderr.includes("generate-unicode.py: error: unicode-0041: no visible ink"));
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("render-icons reports nonzero Swift exits through the CLI", () => {
  const fixture = createGeneratorFixture({
    symbols: [],
    emojis: [],
    unicode: [{ uid: "unicode-0041", arg: "A", icon: { path: "icons/unicode-0041.svg" } }],
  });
  fs.writeFileSync(path.join(fixture.bin, "swift"), `#!/usr/bin/env python3
import sys
sys.stdin.read()
sys.stderr.write("measurement failed\\n")
sys.exit(17)
`);
  fs.chmodSync(path.join(fixture.bin, "swift"), 0o755);

  try {
    const result = runGenerator(fixture);

    assert.equal(result.status, 2, result.stderr);
    assert.ok(result.stderr.includes("generate-unicode.py: error: could not measure SVG ink: measurement failed"));
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("normal generation reports nonzero Swift exits before changing catalog files", () => {
  const fixture = createGeneratorFixture({
    symbols: [],
    emojis: [{ uid: "1F600", arg: "😀", icon: { path: "icons/emoji.svg" } }],
    unicode: [],
  });
  fs.writeFileSync(path.join(fixture.bin, "swift"), `#!/usr/bin/env python3
import sys
sys.stdin.read()
sys.stderr.write("measurement failed\\n")
sys.exit(17)
`);
  fs.chmodSync(path.join(fixture.bin, "swift"), 0o755);
  const dataDir = path.join(fixture.workflow, "data");
  const originalCatalogs = Object.fromEntries(
    ["symbols.json", "emojis.json", "unicode.json"].map((name) => [
      name,
      fs.readFileSync(path.join(dataDir, name), "utf8"),
    ]),
  );

  try {
    const result = runGenerator(fixture, []);

    assert.equal(result.status, 2, result.stderr);
    assert.ok(result.stderr.includes("generate-unicode.py: error: could not measure SVG ink: measurement failed"));
    for (const [name, original] of Object.entries(originalCatalogs)) {
      assert.equal(fs.readFileSync(path.join(dataDir, name), "utf8"), original, name);
    }
    assert.deepEqual(fs.readdirSync(fixture.icons), []);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("normal generation reports invalid Swift measurements before changing catalog files", () => {
  const fixture = createGeneratorFixture({
    symbols: [],
    emojis: [{ uid: "1F600", arg: "😀", icon: { path: "icons/emoji.svg" } }],
    unicode: [],
  });
  fs.writeFileSync(path.join(fixture.bin, "swift"), `#!/usr/bin/env python3
import sys
count = len(sys.stdin.read().splitlines())
sys.stdout.write("no visible ink\\n" * count)
`);
  fs.chmodSync(path.join(fixture.bin, "swift"), 0o755);
  const dataDir = path.join(fixture.workflow, "data");
  const originalCatalogs = Object.fromEntries(
    ["symbols.json", "emojis.json", "unicode.json"].map((name) => [
      name,
      fs.readFileSync(path.join(dataDir, name), "utf8"),
    ]),
  );

  try {
    const result = runGenerator(fixture, []);

    assert.equal(result.status, 2, result.stderr);
    assert.ok(result.stderr.includes("generate-unicode.py: error: 1F600: no visible ink"));
    for (const [name, original] of Object.entries(originalCatalogs)) {
      assert.equal(fs.readFileSync(path.join(dataDir, name), "utf8"), original, name);
    }
    assert.deepEqual(fs.readdirSync(fixture.icons), []);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("generation accepts a missing optional Unicode catalog", () => {
  const fixture = createGeneratorFixture({ symbols: [], emojis: [], unicode: [] });
  const unicodePath = path.join(fixture.workflow, "data", "unicode.json");
  fs.unlinkSync(unicodePath);

  try {
    const result = runGenerator(fixture);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "Rendered 0 SVG icons\n");
    assert.equal(fs.existsSync(unicodePath), false);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("Unicode generation excludes duplicates, whitespace, nonprinting characters, and marks", () => {
  const script = `
import importlib.util
import json
import sys

spec = importlib.util.spec_from_file_location("generate_unicode", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.BLOCKS = (
    (0x0041, 0x0041, "duplicate"),
    (0x0020, 0x0020, "whitespace"),
    (0x00AD, 0x00AD, "nonprinting"),
    (0x0300, 0x0300, "mark"),
    (0x0042, 0x0042, "valid"),
)
items = [
    item
    for _, _, _, block_items in module.generate_items({"A"})
    for item in block_items
 ]
print(json.dumps([item["arg"] for item in items]))
`;
  const result = spawnSync("python3", ["-c", script, generatorPath], {
    encoding: "utf8",
    timeout: 15_000,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ["B"]);
});

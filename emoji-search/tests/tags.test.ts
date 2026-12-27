import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workflowDir = path.resolve(__dirname, "../workflow");
const binPath = path.join(workflowDir, "bin/emoji-search");

interface CatalogItem {
  uid: string;
  title: string;
  subtitle: string;
  match: string;
  arg: string;
  icon: { path: string };
}

interface EditorItem {
  title: string;
  subtitle: string;
  arg?: string;
  valid: boolean;
  mods?: { alt?: { valid: boolean; arg: string; subtitle: string } };
}

function runBin(args: string[], env: NodeJS.ProcessEnv = process.env): string {
  return execFileSync(binPath, args, {
    cwd: workflowDir,
    env,
    encoding: "utf-8",
    maxBuffer: 4 * 1024 * 1024,
  });
}

function saveTagsError(env: NodeJS.ProcessEnv): string {
  const result = spawnSync(binPath, ["save-tags", "add:quickbolt"], {
    cwd: workflowDir,
    env,
    encoding: "utf-8",
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).alfredworkflow.variables.tag_error;
}

test("list returns catalog items matching both no-arg and explicit list subcommand", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-list-"));
  const env = { ...process.env, EMOJI_SEARCH_CUSTOM_TAGS_PATH: path.join(dir, "custom-tags.json") };
  try {
    const noArg = JSON.parse(runBin([], env)) as { items: CatalogItem[] };
    const explicit = JSON.parse(runBin(["list"], env)) as { items: CatalogItem[] };
    assert.ok(explicit.items.length > 4000);
    assert.deepEqual(noArg, explicit);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("unknown subcommand exits non-zero and prints Alfred-friendly error JSON", () => {
  const result = spawnSync(binPath, ["bogus-cmd"], {
    cwd: workflowDir,
    encoding: "utf-8",
  });
  assert.notEqual(result.status, 0);
  const parsed = JSON.parse(result.stdout) as { items: EditorItem[] };
  assert.equal(parsed.items[0].title, "Unknown command");
  assert.equal(parsed.items[0].valid, false);
});

test("end-to-end save-tags, edit-tags, and list handle add, remove, built-in overrides, and reset", () => {
  const tmpPrefs = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-prefs-"));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    alfred_preferences: tmpPrefs,
    alfred_workflow_bundleid: "kau.sh.alfred.emojisearch",
    target_glyph: "⚡",
  };
  const savedPath = path.join(tmpPrefs, "workflow-data", "kau.sh.alfred.emojisearch", "custom-tags.json");

  try {
    // 1. Add normalized, deduplicated tags (ignoring existing built-in "zap").
    runBin(["save-tags", "add: Fast, power , zap , fast "], env);
    assert.equal(fs.existsSync(savedPath), true);
    const saved = JSON.parse(fs.readFileSync(savedPath, "utf-8"));
    assert.deepEqual(saved["⚡"], { add: ["fast", "power"], remove: [] });

    // 2. edit-tags lists custom tags first with alt-remove mods, add action, dup check, and reset.
    const emptyView = JSON.parse(runBin(["edit-tags", ""], env)) as { items: EditorItem[] };
    assert.equal(emptyView.items[0].valid, false);
    assert.equal(emptyView.items[1].title, "fast");
    assert.ok(emptyView.items[1].subtitle.startsWith("Custom tag"));
    assert.equal(emptyView.items[1].mods?.alt?.arg, "remove:fast");
    assert.equal(emptyView.items[2].title, "power");
    assert.equal(emptyView.items[emptyView.items.length - 1].arg, "reset");

    const addView = JSON.parse(runBin(["edit-tags", "bolt, speed"], env)) as { items: EditorItem[] };
    assert.equal(addView.items[0].valid, true);
    assert.equal(addView.items[0].arg, "add:bolt,speed");

    const dupView = JSON.parse(runBin(["edit-tags", "zap"], env)) as { items: EditorItem[] };
    assert.equal(dupView.items[0].valid, false);
    assert.ok(dupView.items.some((it) => it.title === "zap" && it.mods?.alt?.arg === "remove:zap"));

    // 3. Remove a custom tag and a built-in tag.
    runBin(["save-tags", "remove:fast"], env);
    runBin(["save-tags", "remove:danger"], env);
    assert.deepEqual(JSON.parse(fs.readFileSync(savedPath, "utf-8"))["⚡"], {
      add: ["power"],
      remove: ["danger"],
    });

    // 4. Verify list reflects custom and removed built-in tags while preserving glyph/codepoints.
    const catalogOut = JSON.parse(runBin(["list"], env)) as { items: CatalogItem[] };
    const bolt = catalogOut.items.find((it) => it.arg === "⚡");
    assert.ok(bolt);
    assert.ok(bolt.subtitle.includes("power"));
    assert.ok(!bolt.subtitle.includes("danger"));
    assert.ok(bolt.match.startsWith("high voltage sign"));
    assert.ok(bolt.match.includes("power"));
    assert.ok(!bolt.match.includes("danger"));
    assert.ok(bolt.match.includes("⚡"));
    assert.ok(bolt.match.includes("U+26A1"));
    assert.ok(bolt.match.includes("26A1"));

    // 5. Re-adding a removed built-in tag restores it without duplicating into add.
    runBin(["save-tags", "add:danger"], env);
    assert.deepEqual(JSON.parse(fs.readFileSync(savedPath, "utf-8"))["⚡"], {
      add: ["power"],
      remove: [],
    });

    // 6. Removing the last custom tag deletes the key entirely.
    runBin(["save-tags", "remove:power"], env);
    assert.deepEqual(JSON.parse(fs.readFileSync(savedPath, "utf-8")), {});

    // 7. Reset removes any override for the glyph.
    runBin(["save-tags", "add:quickbolt"], env);
    runBin(["save-tags", "reset"], env);
    assert.deepEqual(JSON.parse(fs.readFileSync(savedPath, "utf-8")), {});
  } finally {
    fs.rmSync(tmpPrefs, { recursive: true, force: true });
  }
});

test("list updates subtitles, match fields, and codepoints across symbols, emojis, and unicode items", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-types-"));
  const savedPath = path.join(dir, "custom-tags.json");
  fs.writeFileSync(
    savedPath,
    JSON.stringify({
      "↖": { add: ["diagonal-extra"], remove: ["arrow"] },
      "⚡": { add: ["quickbolt"], remove: ["danger"] },
      "ž": { add: ["czech", "caron"], remove: [] },
      "☺️": { add: ["happy"], remove: ["smile"] },
    }),
  );
  const env = { ...process.env, EMOJI_SEARCH_CUSTOM_TAGS_PATH: savedPath };

  try {
    const out = JSON.parse(runBin(["list"], env)) as { items: CatalogItem[] };
    const byArg = new Map(out.items.map((it) => [it.arg, it]));

    const arrow = byArg.get("↖");
    assert.ok(arrow);
    assert.ok(arrow.subtitle.includes("diagonal-extra"));
    assert.ok(arrow.match.includes("U+2196"));
    assert.ok(arrow.match.includes("2196"));

    const bolt = byArg.get("⚡");
    assert.ok(bolt);
    assert.ok(bolt.subtitle.includes("quickbolt"));
    assert.ok(!bolt.subtitle.includes("danger"));
    assert.ok(bolt.match.includes("U+26A1"));

    const z = byArg.get("ž");
    assert.ok(z);
    assert.equal(z.subtitle, "U+017E · Latin Extended-A · Tags: czech, caron");
    assert.ok(z.match.includes("czech caron"));
    assert.ok(z.match.includes("U+017E"));
    assert.ok(z.match.includes("017E"));

    const smile = byArg.get("☺️");
    if (smile) {
      for (const cp of ["U+263A", "263A", "U+FE0F", "FE0F"]) {
        assert.ok(smile.match.includes(cp), cp);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("save-tags respects EMOJI_SEARCH_CUSTOM_TAGS_PATH, alfred_preferences, and alfred_workflow_data", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-paths-"));
  const explicitPath = path.join(dir, "explicit.json");
  const prefsDir = path.join(dir, "prefs");
  const dataDir = path.join(dir, "data");

  try {
    // Explicit override wins over alfred_preferences and alfred_workflow_data.
    runBin(["save-tags", "add:one"], {
      ...process.env,
      EMOJI_SEARCH_CUSTOM_TAGS_PATH: explicitPath,
      alfred_preferences: prefsDir,
      alfred_workflow_data: dataDir,
      target_glyph: "⚡",
    });
    assert.equal(fs.existsSync(explicitPath), true);
    assert.equal(fs.existsSync(prefsDir), false);
    assert.equal(fs.existsSync(dataDir), false);

    // alfred_preferences wins over alfred_workflow_data.
    runBin(["save-tags", "add:two"], {
      ...process.env,
      EMOJI_SEARCH_CUSTOM_TAGS_PATH: "",
      alfred_preferences: prefsDir,
      alfred_workflow_data: dataDir,
      alfred_workflow_bundleid: "kau.sh.alfred.emojisearch",
      target_glyph: "⚡",
    });
    assert.equal(
      fs.existsSync(path.join(prefsDir, "workflow-data", "kau.sh.alfred.emojisearch", "custom-tags.json")),
      true,
    );
    assert.equal(fs.existsSync(dataDir), false);

    // alfred_workflow_data is used when alfred_preferences is unset.
    runBin(["save-tags", "add:three"], {
      ...process.env,
      EMOJI_SEARCH_CUSTOM_TAGS_PATH: "",
      alfred_preferences: "",
      alfred_workflow_data: dataDir,
      target_glyph: "⚡",
    });
    assert.equal(fs.existsSync(path.join(dataDir, "custom-tags.json")), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("tag entry points ignore a selected glyph missing from the catalog", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-missing-glyph-"));
  const savedPath = path.join(dir, "custom-tags.json");
  const env = {
    ...process.env,
    EMOJI_SEARCH_CUSTOM_TAGS_PATH: savedPath,
    target_glyph: "not-a-catalog-item",
  };

  try {
    const editor = JSON.parse(runBin(["edit-tags", ""], env));
    assert.deepEqual(editor.items, [
      {
        title: "No emoji selected",
        subtitle: "Trigger with ⌘↵ on any emoji or symbol in Emoji Search",
        valid: false,
      },
    ]);

    const output = runBin(["save-tags", "add:quickbolt"], env);
    assert.deepEqual(JSON.parse(output), { alfredworkflow: { arg: "", variables: { tag_error: "" } } });
    assert.equal(fs.existsSync(savedPath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("save-tags refuses malformed or unsupported saved data without changing its bytes", () => {
  const invalidFiles = [
    '{"saved":{"add":["kept"],"remove":[]},"broken":',
    "",
    "   ",
    "[]",
    "null",
    '"saved"',
  ];

  for (const original of invalidFiles) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-invalid-tags-"));
    const savedPath = path.join(dir, "custom-tags.json");
    fs.writeFileSync(savedPath, original);
    const env = {
      ...process.env,
      EMOJI_SEARCH_CUSTOM_TAGS_PATH: savedPath,
      target_glyph: "⚡",
    };

    try {
      assert.equal(saveTagsError(env), "Invalid custom tags file");
      assert.equal(fs.readFileSync(savedPath, "utf-8"), original);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("save-tags refuses unreadable saved data without replacing it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-unreadable-tags-"));
  const savedPath = path.join(dir, "custom-tags.json");
  const original = '{"saved":{"add":["kept"],"remove":[]}}';
  fs.writeFileSync(savedPath, original);
  fs.chmodSync(savedPath, 0o000);
  const env = {
    ...process.env,
    EMOJI_SEARCH_CUSTOM_TAGS_PATH: savedPath,
    target_glyph: "⚡",
  };

  try {
    assert.equal(saveTagsError(env), "Could not read custom tags file");
  } finally {
    fs.chmodSync(savedPath, 0o600);
  }

  try {
    assert.equal(fs.readFileSync(savedPath, "utf-8"), original);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("save-tags preserves unrelated overrides and sorts keys in UTF-16 order", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-valid-tags-"));
  const savedPath = path.join(dir, "custom-tags.json");
  const existing = { "🧪": { add: ["favorite"], remove: [] } };
  fs.writeFileSync(savedPath, JSON.stringify(existing));
  const env = {
    ...process.env,
    EMOJI_SEARCH_CUSTOM_TAGS_PATH: savedPath,
    target_glyph: "⚡",
  };

  try {
    runBin(["save-tags", "add:quickbolt"], env);
    const raw = fs.readFileSync(savedPath, "utf-8");
    const parsed = JSON.parse(raw);
    assert.deepEqual(parsed, {
      "⚡": { add: ["quickbolt"], remove: [] },
      "🧪": { add: ["favorite"], remove: [] },
    });
    assert.deepEqual(Object.keys(parsed), ["⚡", "🧪"]);
    assert.equal(raw, JSON.stringify(parsed, null, 2) + "\n");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a broken custom tags file is shown in Alfred instead of failing silently", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-broken-tags-"));
  const savedPath = path.join(dir, "custom-tags.json");
  fs.writeFileSync(savedPath, "{ not json");
  const env = { ...process.env, EMOJI_SEARCH_CUSTOM_TAGS_PATH: savedPath, target_glyph: "⚡" };

  try {
    // Search still lists every emoji, with the problem at the top.
    const search = JSON.parse(runBin(["list"], env));
    assert.equal(search.items[0].title, "Custom tags could not be loaded");
    assert.equal(search.items[0].valid, false);
    assert.ok(search.items.some((item: CatalogItem) => item.arg === "⚡"));

    // A failed save reports its reason, and the editor shows it.
    const saved = JSON.parse(runBin(["save-tags", "add:quickbolt"], env));
    assert.equal(saved.alfredworkflow.variables.tag_error, "Invalid custom tags file");
    const editor = JSON.parse(
      runBin(["edit-tags", ""], { ...env, tag_error: saved.alfredworkflow.variables.tag_error }),
    );
    assert.deepEqual(editor.items[0], {
      title: "Could not save tags",
      subtitle: "Invalid custom tags file",
      valid: false,
    });
    assert.equal(fs.readFileSync(savedPath, "utf-8"), "{ not json");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const rendererScript = path.join(workflowDir, "render-symbol-icons.swift");

function runSymbolRenderer(args: string[], input: string) {
  return spawnSync("swift", [rendererScript, ...args], {
    cwd: workflowDir,
    input,
    encoding: "utf-8",
  });
}

test("render-symbol-icons requires an output directory and two nonempty tab-separated fields", () => {
  const missingDirectory = runSymbolRenderer([], "");
  assert.notEqual(missingDirectory.status, 0);
  assert.match(missingDirectory.stderr, /missing output directory argument/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-render-input-"));
  const outputDir = path.join(dir, "icons");
  fs.mkdirSync(outputDir);

  try {
    for (const input of [
      "symbol-2196\n",
      "\t↖\n",
      "symbol-2196\t\n",
      "symbol-2196\t↖\textra\n",
    ]) {
      const result = runSymbolRenderer([outputDir], input);
      assert.notEqual(result.status, 0, JSON.stringify(input));
      assert.match(result.stderr, /expected ID<TAB>glyph with nonempty fields/);
      assert.deepEqual(fs.readdirSync(outputDir), []);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("render-symbol-icons rejects unsafe IDs before writing outside the requested directory", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-render-id-"));
  const outputDir = path.join(dir, "icons");
  fs.mkdirSync(outputDir);
  const escapedPath = path.join(dir, "escaped.png");

  try {
    for (const id of ["unknown", "symbol-123", "unicode-1234567", "../escaped", "/absolute"]) {
      const result = runSymbolRenderer([outputDir], `symbol-2196\t↖\n${id}\tA\n`);
      assert.notEqual(result.status, 0, id);
      assert.match(result.stderr, /invalid icon ID/);
      assert.equal(fs.existsSync(escapedPath), false);
      assert.deepEqual(fs.readdirSync(outputDir), ["symbol-2196.png"]);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("render-symbol-icons refuses output symlinks that escape the requested directory", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-render-link-"));
  const outputDir = path.join(dir, "icons");
  const outsideDir = path.join(dir, "outside");
  const outputPath = path.join(outputDir, "symbol-2196.png");
  const outsideFile = path.join(outsideDir, "existing.png");
  const danglingTarget = path.join(outsideDir, "not-created.png");
  fs.mkdirSync(outputDir);
  fs.mkdirSync(outsideDir);
  fs.writeFileSync(outsideFile, "keep this file");

  try {
    for (const target of [outsideFile, danglingTarget]) {
      fs.symlinkSync(target, outputPath);
      const result = runSymbolRenderer([outputDir], "symbol-2196\t↖\n");
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /outside the requested directory|symbolic link/);
      assert.equal(fs.readFileSync(outsideFile, "utf-8"), "keep this file");
      assert.equal(fs.existsSync(danglingTarget), false);
      fs.unlinkSync(outputPath);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("render-symbol-icons writes valid symbol and Unicode PNGs to the requested directory", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-render-valid-"));
  const outputDir = path.join(dir, "icons");
  fs.mkdirSync(outputDir);

  try {
    fs.writeFileSync(path.join(outputDir, "symbol-2196.png"), "replace this file");
    const result = runSymbolRenderer(
      [outputDir, "ignored-extra"],
      "symbol-2196\t↖\nunicode-017E\tž\n",
    );
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(fs.readdirSync(outputDir).sort(), ["symbol-2196.png", "unicode-017E.png"]);
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.deepEqual(fs.readFileSync(path.join(outputDir, "symbol-2196.png")).subarray(0, 8), pngSignature);
    assert.deepEqual(fs.readFileSync(path.join(outputDir, "unicode-017E.png")).subarray(0, 8), pngSignature);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

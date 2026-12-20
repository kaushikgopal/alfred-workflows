import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workflowDir = path.resolve(__dirname, "../workflow");

function loadCommonJs<T>(filePath: string): T {
  const src = fs.readFileSync(filePath, "utf8");
  const mod: { exports: unknown } = { exports: {} };
  const fn = new Function("module", "exports", src);
  fn(mod, mod.exports);
  return mod.exports as T;
}

interface CatalogItem {
  uid: string;
  title: string;
  subtitle: string;
  match: string;
  arg: string;
  icon: { path: string };
}

interface CustomTagEntry {
  add: string[];
  remove: string[];
}

type CustomTagsMap = Record<string, CustomTagEntry | string[]>;

interface TagsModule {
  normalizeTag(raw: string): string;
  parseTagInput(raw: string): string[];
  extractBuiltInTags(item: CatalogItem): string[];
  resolveTags(item: CatalogItem, map: CustomTagsMap): {
    builtIn: string[];
    keptBuiltIn: string[];
    custom: string[];
    removed: string[];
    effective: string[];
    hasOverrides: boolean;
  };
  applyCustomTagsToItem(item: CatalogItem, map: CustomTagsMap): CatalogItem;
  applyCustomTags(items: CatalogItem[], map: CustomTagsMap): CatalogItem[];
  addTags(map: CustomTagsMap, item: CatalogItem, rawInput: string): { map: Record<string, CustomTagEntry>; added: string[] };
  removeTag(map: CustomTagsMap, item: CatalogItem, rawTag: string): { map: Record<string, CustomTagEntry>; removed: boolean };
  resetTags(map: CustomTagsMap, glyph: string): { map: Record<string, CustomTagEntry>; changed: boolean };
  buildTagEditorItems(item: CatalogItem | null, map: CustomTagsMap, rawQuery: string): {
    items: Array<{
      title: string;
      subtitle: string;
      arg?: string;
      valid: boolean;
      mods?: { alt?: { valid: boolean; arg: string; subtitle: string } };
    }>;
  };
}

interface IoModule {
  resolveCustomTagsPath(env: Record<string, string | undefined>, workflowDir?: string): string;
}

const tags = loadCommonJs<TagsModule>(path.join(workflowDir, "lib/tags.js"));
const io = loadCommonJs<IoModule>(path.join(workflowDir, "lib/jxa_io.js"));


const LIGHTNING: CatalogItem = {
  uid: "26A1",
  title: "High Voltage Sign ⚡",
  subtitle: "Tags: danger, electric, electricity, high, lightning, nature, thunder, thunderbolt, voltage, zap",
  match: "high voltage sign #7 : danger, electric, electricity, high, lightning, nature, thunder, thunderbolt, voltage, zap",
  arg: "⚡",
  icon: { path: "icons/26a1.svg" },
};

const ARROW_SPACED: CatalogItem = {
  uid: "symbol-2196",
  title: "Northwest Arrow ↖",
  subtitle: "Tags: arrow up left diagonal northwest",
  match: "arrow up left diagonal northwest",
  arg: "↖",
  icon: { path: "icons/symbol-2196.png" },
};

const ARROW_COMMA: CatalogItem = {
  uid: "symbol-2192",
  title: "Right Arrow →",
  subtitle: "Tags: arrow, right, forward, next, direction",
  match: "arrow  right  forward  next  direction",
  arg: "→",
  icon: { path: "icons/symbol-2192.png" },
};

const UNICODE_Z: CatalogItem = {
  uid: "unicode-017E",
  title: "Latin Small Letter Z With Caron ž",
  subtitle: "U+017E · Latin Extended-A",
  match: "LATIN SMALL LETTER Z WITH CARON U+017E 017E ž",
  arg: "ž",
  icon: { path: "icons/unicode-017E.svg" },
};

test("extractBuiltInTags handles emojis, spaced symbols, comma symbols, and unicode items", () => {
  assert.deepEqual(tags.extractBuiltInTags(LIGHTNING), [
    "danger", "electric", "electricity", "high", "lightning",
    "nature", "thunder", "thunderbolt", "voltage", "zap",
  ]);
  assert.deepEqual(tags.extractBuiltInTags(ARROW_SPACED), [
    "arrow", "up", "left", "diagonal", "northwest",
  ]);
  assert.deepEqual(tags.extractBuiltInTags(ARROW_COMMA), [
    "arrow", "right", "forward", "next", "direction",
  ]);
  assert.deepEqual(tags.extractBuiltInTags(UNICODE_Z), []);
});

test("addTags, removeTag, and resetTags compose cleanly and clean up empty entries", () => {
  const { map: m1, added } = tags.addTags({}, LIGHTNING, " Fast, power , zap , fast ");
  assert.deepEqual(added, ["fast", "power"]);
  assert.deepEqual(m1["⚡"], { add: ["fast", "power"], remove: [] });

  // Removing a custom tag deletes it from add.
  const { map: m2, removed: r1 } = tags.removeTag(m1, LIGHTNING, "fast");
  assert.equal(r1, true);
  assert.deepEqual(m2["⚡"], { add: ["power"], remove: [] });

  // Removing a built-in tag records it in remove.
  const { map: m3, removed: r2 } = tags.removeTag(m2, LIGHTNING, "danger");
  assert.equal(r2, true);
  assert.deepEqual(m3["⚡"], { add: ["power"], remove: ["danger"] });

  // Re-adding a removed built-in tag restores it without duplicating into add.
  const { map: m4, added: a2 } = tags.addTags(m3, LIGHTNING, "danger");
  assert.deepEqual(a2, ["danger"]);
  assert.deepEqual(m4["⚡"], { add: ["power"], remove: [] });

  // Removing the last custom tag deletes the key entirely.
  const { map: m5 } = tags.removeTag(m4, LIGHTNING, "power");
  assert.equal("⚡" in m5, false);

  // resetTags deletes any override for the glyph.
  const { map: m6, changed } = tags.resetTags(m3, "⚡");
  assert.equal(changed, true);
  assert.equal("⚡" in m6, false);
});

test("applyCustomTags updates subtitle and match across all item types and preserves untouched items", () => {
  const custom: CustomTagsMap = {
    "⚡": { add: ["fast"], remove: ["danger"] },
    "ž": { add: ["czech", "caron"], remove: [] },
  };
  const untouchedBefore: CatalogItem = { ...ARROW_SPACED, icon: { ...ARROW_SPACED.icon } };
  const merged = tags.applyCustomTags([LIGHTNING, ARROW_SPACED, UNICODE_Z], custom);

  assert.equal(merged[1].subtitle, untouchedBefore.subtitle);
  assert.equal(merged[1].arg, untouchedBefore.arg);
  assert.ok(merged[0].subtitle.includes("fast"));
  assert.ok(!merged[0].subtitle.includes("danger"));
  assert.ok(merged[0].match.startsWith("high voltage sign #7 : "));
  assert.ok(merged[0].match.includes("fast"));
  assert.ok(!merged[0].match.includes("danger"));

  assert.equal(merged[2].subtitle, "U+017E · Latin Extended-A · Tags: czech, caron");
  assert.equal(merged[2].match, "LATIN SMALL LETTER Z WITH CARON U+017E 017E ž czech caron");
});

test("all catalogs match their glyph and code points before and after tag edits", () => {
  const multiCodePoint: CatalogItem = {
    uid: "263A-FE0F", title: "White Smiling Face ☺️", subtitle: "Tags: smile",
    match: "white smiling face #1 : smile", arg: "☺️", icon: { path: "icons/263a-fe0f.svg" },
  };
  const items = [ARROW_SPACED, LIGHTNING, UNICODE_Z, multiCodePoint];
  const cases: CustomTagsMap[] = [
    {},
    {
      "↖": { add: ["diagonal"], remove: ["arrow"] },
      "⚡": { add: ["quickbolt"], remove: ["danger"] },
      "ž": { add: ["czech"], remove: [] },
      "☺️": { add: ["happy"], remove: ["smile"] },
    },
  ];
  for (const overrides of cases) {
    const results = tags.applyCustomTags(items, overrides);
    for (const [index, codepoints] of [[0, ["U+2196", "2196"]], [1, ["U+26A1", "26A1"]], [2, ["U+017E", "017E"]], [3, ["U+263A", "263A", "U+FE0F", "FE0F"]]] as const) {
      assert.ok(results[index].match.includes(items[index].arg));
      for (const codepoint of codepoints) assert.ok(results[index].match.includes(codepoint), codepoint);
    }
  }
});

test("buildTagEditorItems lists tags with alt-remove mods, supports adding, and shows reset", () => {
  const custom: CustomTagsMap = { "⚡": { add: ["fast"], remove: [] } };

  const emptyView = tags.buildTagEditorItems(LIGHTNING, custom, "");
  assert.equal(emptyView.items[0].valid, false);
  assert.equal(emptyView.items[1].title, "fast");
  assert.ok(emptyView.items[1].subtitle.startsWith("Custom tag"));
  assert.equal(emptyView.items[1].mods?.alt?.arg, "remove:fast");
  assert.equal(emptyView.items[emptyView.items.length - 1].arg, "reset");

  const addView = tags.buildTagEditorItems(LIGHTNING, custom, "bolt, speed");
  assert.equal(addView.items[0].valid, true);
  assert.equal(addView.items[0].arg, "add:bolt,speed");

  const dupView = tags.buildTagEditorItems(LIGHTNING, custom, "zap");
  assert.equal(dupView.items[0].valid, false);
  assert.ok(dupView.items.some((it) => it.title === "zap" && it.mods?.alt?.arg === "remove:zap"));
});

test("resolveCustomTagsPath prefers explicit override, then synced alfred_preferences, then alfred_workflow_data", () => {
  assert.equal(
    io.resolveCustomTagsPath({ EMOJI_SEARCH_CUSTOM_TAGS_PATH: "/tmp/custom.json", alfred_preferences: "/prefs" }),
    "/tmp/custom.json"
  );
  assert.equal(
    io.resolveCustomTagsPath({ alfred_preferences: "/Users/kg/Sync/Alfred.alfredpreferences" }),
    "/Users/kg/Sync/Alfred.alfredpreferences/workflow-data/kau.sh.alfred.emojisearch/custom-tags.json"
  );
  assert.equal(
    io.resolveCustomTagsPath({ alfred_workflow_data: "/Users/kg/Data" }),
    "/Users/kg/Data/custom-tags.json"
  );
});

test("end-to-end JXA scripts save custom tags into synced alfred_preferences and reflect them in emoji.js", () => {
  const tmpPrefs = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-prefs-"));
  const env = {
    ...process.env,
    alfred_preferences: tmpPrefs,
    alfred_workflow_bundleid: "kau.sh.alfred.emojisearch",
    target_glyph: "⚡",
  };

  try {
    // 1. Add a tag via save_tags.js
    execFileSync("./save_tags.js", ["add:quickbolt"], { cwd: workflowDir, env, encoding: "utf-8" });

    const savedPath = path.join(tmpPrefs, "workflow-data", "kau.sh.alfred.emojisearch", "custom-tags.json");
    assert.equal(fs.existsSync(savedPath), true);
    const saved = JSON.parse(fs.readFileSync(savedPath, "utf-8"));
    assert.deepEqual(saved["⚡"], { add: ["quickbolt"], remove: [] });

    // 2. Verify edit_tags.js lists the new custom tag first
    const editorOut = JSON.parse(
      execFileSync("./edit_tags.js", [""], { cwd: workflowDir, env, encoding: "utf-8" })
    );
    assert.equal(editorOut.items[1].title, "quickbolt");

    // 3. Verify emoji.js merges the custom tag into ⚡
    const catalogOut = JSON.parse(
      execFileSync("./emoji.js", [], { cwd: workflowDir, env, encoding: "utf-8", maxBuffer: 4 * 1024 * 1024 })
    );
    const bolt = catalogOut.items.find((it: CatalogItem) => it.arg === "⚡");
    assert.ok(bolt);
    assert.ok(bolt.match.includes("quickbolt"));
    assert.ok(bolt.subtitle.includes("quickbolt"));

    // 4. Remove the tag via save_tags.js
    execFileSync("./save_tags.js", ["remove:quickbolt"], { cwd: workflowDir, env, encoding: "utf-8" });
    const afterRemove = JSON.parse(fs.readFileSync(savedPath, "utf-8"));
    assert.deepEqual(afterRemove, {});
    // 5. Reset an existing override via save_tags.js.
    execFileSync("./save_tags.js", ["add:quickbolt"], { cwd: workflowDir, env, encoding: "utf-8" });
    execFileSync("./save_tags.js", ["reset"], { cwd: workflowDir, env, encoding: "utf-8" });
    const afterReset = JSON.parse(fs.readFileSync(savedPath, "utf-8"));
    assert.deepEqual(afterReset, {});

  } finally {
    fs.rmSync(tmpPrefs, { recursive: true, force: true });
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
    const editor = JSON.parse(
      execFileSync("./edit_tags.js", [""], { cwd: workflowDir, env, encoding: "utf-8" })
    );
    assert.deepEqual(editor.items, [
      {
        title: "No emoji selected",
        subtitle: "Trigger with ⌘↵ on any emoji or symbol in Emoji Search",
        valid: false,
      },
    ]);

    const output = execFileSync("./save_tags.js", ["add:quickbolt"], {
      cwd: workflowDir,
      env,
      encoding: "utf-8",
    });
    assert.deepEqual(JSON.parse(output), { alfredworkflow: { arg: "", variables: { tag_error: "" } } });
    assert.equal(fs.existsSync(savedPath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Alfred hides Run Script errors, so save_tags.js reports failures to the editor instead.
function saveTagsError(env: NodeJS.ProcessEnv): string {
  const result = spawnSync("./save_tags.js", ["add:quickbolt"], {
    cwd: workflowDir,
    env,
    encoding: "utf-8",
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).alfredworkflow.variables.tag_error;
}

test("save_tags.js refuses malformed or unsupported saved data without changing its bytes", () => {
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

test("save_tags.js refuses unreadable saved data without replacing it", () => {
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

test("save_tags.js preserves unrelated overrides when adding to a valid file", () => {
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
    execFileSync("./save_tags.js", ["add:quickbolt"], { cwd: workflowDir, env, encoding: "utf-8" });
    assert.deepEqual(JSON.parse(fs.readFileSync(savedPath, "utf-8")), {
      "🧪": { add: ["favorite"], remove: [] },
      "⚡": { add: ["quickbolt"], remove: [] },
    });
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

test("a broken custom tags file is shown in Alfred instead of failing silently", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "emoji-search-broken-tags-"));
  const savedPath = path.join(dir, "custom-tags.json");
  fs.writeFileSync(savedPath, "{ not json");
  const env = { ...process.env, EMOJI_SEARCH_CUSTOM_TAGS_PATH: savedPath, target_glyph: "⚡" };
  const run = (script: string, args: string[], extra = {}) =>
    execFileSync(script, args, { cwd: workflowDir, env: { ...env, ...extra }, encoding: "utf-8", maxBuffer: 4 * 1024 * 1024 });
  try {
    // Search still lists every emoji, with the problem at the top.
    const search = JSON.parse(run("./emoji.js", []));
    assert.equal(search.items[0].title, "Custom tags could not be loaded");
    assert.equal(search.items[0].valid, false);
    assert.ok(search.items.some((item: CatalogItem) => item.arg === "⚡"));

    // A failed save reports its reason, and the editor shows it.
    const saved = JSON.parse(run("./save_tags.js", ["add:quickbolt"]));
    assert.equal(saved.alfredworkflow.variables.tag_error, "Invalid custom tags file");
    const editor = JSON.parse(run("./edit_tags.js", [""], { tag_error: saved.alfredworkflow.variables.tag_error }));
    assert.deepEqual(editor.items[0], { title: "Could not save tags", subtitle: "Invalid custom tags file", valid: false });
    assert.equal(fs.readFileSync(savedPath, "utf-8"), "{ not json");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

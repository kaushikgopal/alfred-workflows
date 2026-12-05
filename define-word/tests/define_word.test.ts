import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { formatDatamuseDef, queryDatamuseSoundsLike, readCachedDatamuse } from "../workflow/lib/datamuse.ts";
import {
  annotateHydratedPhoneticItem,
  buildPhoneticAlfredItem,
  mergeDictionaryAndPhonetic,
  selectNewPhoneticCandidates,
  type AlfredItem,
  type AlfredResponse,
} from "../workflow/lib/merge.ts";
import { doubleMetaphone, editDistance } from "../workflow/lib/metaphone.ts";
import {
  buildPhoneticIndex,
  findOfflinePhoneticMatches,
  lookupOfflinePhoneticCached,
} from "../workflow/lib/offline_phonetic.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFINE_CLI = path.resolve(__dirname, "../workflow/bin/define.ts");

function sharesMetaphoneKey(a: string, b: string): boolean {
  const [ap, as] = doubleMetaphone(a);
  const [bp, bs] = doubleMetaphone(b);
  const aKeys = new Set([ap, as].filter(Boolean));
  const bKeys = new Set([bp, bs].filter(Boolean));
  for (const k of aKeys) {
    if (bKeys.has(k)) return true;
  }
  return false;
}

describe("doubleMetaphone & editDistance", () => {
  it("matches classic phonetic misspellings and homophones", () => {
    const pairs: readonly [string, string][] = [
      ["jirraf", "giraffe"],
      ["flem", "phlegm"],
      ["newmonia", "pneumonia"],
      ["soodo", "pseudo"],
      ["faze", "phase"],
      ["enuf", "enough"],
      ["sykology", "psychology"],
      ["nite", "knight"],
    ];

    for (const [misspelled, target] of pairs) {
      assert.equal(
        sharesMetaphoneKey(misspelled, target),
        true,
        `expected "${misspelled}" (${doubleMetaphone(misspelled).join("/")}) to match "${target}" (${doubleMetaphone(target).join("/")})`,
      );
    }
  });

  it("computes Levenshtein edit distance accurately", () => {
    assert.equal(editDistance("giraffe", "giraffe"), 0);
    assert.equal(editDistance("girafe", "giraffe"), 1);
    assert.equal(editDistance("kitten", "sitting"), 3);
  });
});

describe("offline phonetic index", () => {
  it("ranks close phonetic matches first and excludes the query itself", () => {
    const index = buildPhoneticIndex([
      "giraffe",
      "giraffoid",
      "phlegm",
      "phlegmatic",
      "pneumonia",
      "pseudo",
      "phase",
      "faze",
      "zebra",
    ]);

    const jirrafMatches = findOfflinePhoneticMatches("jirraf", index, 5);
    assert.equal(jirrafMatches[0]?.word, "giraffe");

    const flemMatches = findOfflinePhoneticMatches("flem", index, 5);
    assert.equal(flemMatches[0]?.word, "phlegm");

    const fazeMatches = findOfflinePhoneticMatches("faze", index, 5);
    assert.equal(
      fazeMatches.some((m) => m.word === "faze"),
      false,
    );
    assert.equal(fazeMatches[0]?.word, "phase");
  });

  it("caches sharded index on disk and reloads only needed shards", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-idx-"));
    try {
      const dictPath = path.join(tmpDir, "words.txt");
      fs.writeFileSync(dictPath, "giraffe\nphlegm\nProperNoun\n123\na\n", "utf8");

      const first = lookupOfflinePhoneticCached("jirraf", tmpDir, 5, dictPath);
      assert.equal(first[0]?.word, "giraffe");

      // Delete source dict to verify the cached shards are used on reload
      fs.unlinkSync(dictPath);
      const cached = lookupOfflinePhoneticCached("flem", tmpDir, 5, dictPath);
      assert.equal(cached[0]?.word, "phlegm");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("datamuse client", () => {
  it("formats Datamuse tab-delimited definitions cleanly", () => {
    assert.equal(formatDatamuseDef("n\ta large African mammal"), "(n.) a large African mammal");
    assert.equal(formatDatamuseDef("plain definition"), "plain definition");
  });

  it("parses API results, caches them, and degrades cleanly on network failure", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-dm-"));
    try {
      let calls = 0;
      const mockFetch = (async () => {
        calls++;
        return new Response(
          JSON.stringify([
            { word: "giraffe", score: 100, defs: ["n\ta tall African mammal"] },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as unknown as typeof fetch;

      const res1 = await queryDatamuseSoundsLike("jirraf", {
        cacheDir: tmpDir,
        fetchImpl: mockFetch,
      });
      assert.equal(res1.ok, true);
      assert.equal(res1.source, "api");
      assert.equal(res1.words[0]?.word, "giraffe");
      assert.equal(res1.words[0]?.defs[0], "(n.) a tall African mammal");

      // Second query should hit cache
      const res2 = await queryDatamuseSoundsLike("jirraf", {
        cacheDir: tmpDir,
        fetchImpl: mockFetch,
      });
      assert.equal(res2.source, "cache");
      assert.equal(calls, 1);

      // Network failure returns ok: false and optionally caches a short-lived error sentinel
      const failingFetch = (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch;
      const res3 = await queryDatamuseSoundsLike("newmonia", {
        cacheDir: tmpDir,
        cacheErrors: true,
        fetchImpl: failingFetch,
      });
      assert.equal(res3.ok, false);
      assert.equal(res3.source, "error");

      const errCached = readCachedDatamuse("newmonia", tmpDir);
      assert.deepEqual(errCached, { hit: true, ok: false });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("merge and formatting", () => {
  it("puts phonetic matches at the top when DefineWord only returns the fallback item", () => {
    const defineItems: AlfredItem[] = [
      {
        title: "jirraf",
        subtitle: "Open 'jirraf' in Dictionary App",
        arg: "dict://jirraf",
        valid: true,
      },
    ];
    const phoneticItems: AlfredItem[] = [
      buildPhoneticAlfredItem(
        { word: "giraffe", defs: ["(n.) a tall African mammal"], source: "datamuse" },
        "jirraf",
      ),
    ];

    const merged = mergeDictionaryAndPhonetic(defineItems, phoneticItems);
    assert.equal(merged.items[0]?.title, "giraffe");
    assert.match(merged.items[0]?.subtitle ?? "", /Sounds like "jirraf"/);
    assert.equal(merged.items[1]?.title, "jirraf");
  });

  it("keeps exact local dictionary results first and deduplicates phonetic hits", () => {
    const defineItems: AlfredItem[] = [
      {
        title: "faze",
        subtitle: "disturb or disconcert",
        arg: "dict://faze",
        valid: true,
      },
    ];

    const selected = selectNewPhoneticCandidates("faze", defineItems, [
      { word: "faze", source: "datamuse" },
      { word: "phase", defs: ["(n.) a distinct period"], source: "datamuse" },
    ]);
    assert.deepEqual(
      selected.map((c) => c.word),
      ["phase"],
    );

    const hydrated = annotateHydratedPhoneticItem(
      {
        title: "phase",
        subtitle: "a distinct period",
        arg: "dict://phase",
        quicklookurl: "/tmp/phase.html",
        valid: true,
      },
      "faze",
      "offline",
    );
    assert.equal(hydrated.quicklookurl, "/tmp/phase.html");
    assert.match(hydrated.subtitle ?? "", /Sounds like "faze"/);

    const merged = mergeDictionaryAndPhonetic(defineItems, [hydrated]);
    assert.equal(merged.items[0]?.title, "faze");
    assert.equal(merged.items[1]?.title, "phase");
  });
});

describe("CLI end-to-end (offline mode)", () => {
  it("finds and defines 'giraffe' for phonetic query 'jirraf' completely offline", () => {
    const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-e2e-"));
    try {
      const stdout = execFileSync(process.execPath, [DEFINE_CLI, "jirraf"], {
        encoding: "utf8",
        env: {
          ...process.env,
          alfred_workflow_cache: tmpCache,
          dict: "New Oxford American Dictionary",
          dicts: "New Oxford American Dictionary",
          phonetic_search: "1",
          phonetic_api: "0",
        },
      });
      const parsed = JSON.parse(stdout) as AlfredResponse;
      assert.ok(parsed.items.length >= 2);
      assert.equal(parsed.items[0]?.title, "giraffe");
      assert.match(parsed.items[0]?.subtitle ?? "", /Sounds like "jirraf"/);
      assert.ok(parsed.items[0]?.quicklookurl, "expected hydrated QuickLook preview URL");
    } finally {
      fs.rmSync(tmpCache, { recursive: true, force: true });
    }
  });
});

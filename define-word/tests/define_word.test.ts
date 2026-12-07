import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  formatDatamuseDef,
  queryDatamuseSoundsLike,
  readCachedDatamuse,
  type DatamuseResult,
} from "../workflow/lib/datamuse.ts";
import {
  annotateHydratedPhoneticItem,
  buildPhoneticAlfredItem,
  mergeDictionaryAndPhonetic,
  selectNewPhoneticCandidates,
  type AlfredItem,
  type AlfredResponse,
  type PhoneticBatch,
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

    assert.deepEqual(Object.keys(index).sort(), ["primary", "secondary"]);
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
      fs.writeFileSync(dictPath, "giraffe\nphlegm\nGiraffe\nProperNoun\n123\na\nabcdefghijklmnopqrstu\n giraffe \nphlegm\n", "utf8");

      const first = lookupOfflinePhoneticCached("jirraf", tmpDir, 5, dictPath);
      assert.deepEqual(first, [{ word: "giraffe", score: 225.5 }]);
      const shardsDir = path.join(tmpDir, "phonetic-shards-v2");
      const cachedWords: string[] = [];
      for (const name of fs.readdirSync(shardsDir).filter((name) => name !== "manifest.json")) {
        const shard = JSON.parse(fs.readFileSync(path.join(shardsDir, name), "utf8")) as {
          primary: Record<string, string[]>;
          secondary: Record<string, string[]>;
        };
        for (const buckets of [shard.primary, shard.secondary]) {
          for (const bucket of Object.values(buckets)) {
            assert.equal(new Set(bucket).size, bucket.length);
            cachedWords.push(...bucket);
          }
        }
      }
      assert.ok(cachedWords.every((word) => /^[a-z]{2,20}$/.test(word)));
      assert.deepEqual([...new Set(cachedWords)].sort(), ["giraffe", "phlegm"]);

      // Delete source dict to verify the cached shards are used on reload
      fs.unlinkSync(dictPath);
      const cached = lookupOfflinePhoneticCached("flem", tmpDir, 5, dictPath);
      assert.deepEqual(cached, [{ word: "phlegm", score: 233 }]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rebuilds malformed required shards from the word list", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-corrupt-shard-"));
    try {
      const dictPath = path.join(tmpDir, "words.txt");
      const shardsDir = path.join(tmpDir, "phonetic-shards-v2");
      fs.writeFileSync(dictPath, "giraffe\n", "utf8");
      const expected = [{ word: "giraffe", score: 225.5 }];
      assert.deepEqual(lookupOfflinePhoneticCached("jirraf", tmpDir, 5, dictPath), expected);

      const shardId = doubleMetaphone("jirraf")[0]?.[0] ?? "_";
      fs.writeFileSync(path.join(shardsDir, `${shardId}.json`), "{", "utf8");

      assert.deepEqual(lookupOfflinePhoneticCached("jirraf", tmpDir, 5, dictPath), expected);
      fs.unlinkSync(dictPath);
      assert.deepEqual(lookupOfflinePhoneticCached("jirraf", tmpDir, 5, dictPath), expected);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rebuilds unreadable required shards in memory when cache writes fail", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-unreadable-shard-"));
    try {
      const dictPath = path.join(tmpDir, "words.txt");
      const shardsDir = path.join(tmpDir, "phonetic-shards-v2");
      fs.writeFileSync(dictPath, "giraffe\n", "utf8");
      const expected = [{ word: "giraffe", score: 225.5 }];
      assert.deepEqual(lookupOfflinePhoneticCached("jirraf", tmpDir, 5, dictPath), expected);

      const shardId = doubleMetaphone("jirraf")[0]?.[0] ?? "_";
      const shardPath = path.join(shardsDir, `${shardId}.json`);
      fs.unlinkSync(shardPath);
      fs.mkdirSync(shardPath);

      assert.deepEqual(lookupOfflinePhoneticCached("jirraf", tmpDir, 5, dictPath), expected);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("reports a corrupt shard when the word list is unavailable", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-missing-dictionary-"));
    try {
      const dictPath = path.join(tmpDir, "words.txt");
      const shardsDir = path.join(tmpDir, "phonetic-shards-v2");
      fs.writeFileSync(dictPath, "giraffe\n", "utf8");
      lookupOfflinePhoneticCached("jirraf", tmpDir, 5, dictPath);

      const shardId = doubleMetaphone("jirraf")[0]?.[0] ?? "_";
      fs.writeFileSync(path.join(shardsDir, `${shardId}.json`), "{", "utf8");
      fs.unlinkSync(dictPath);

      assert.throws(
        () => lookupOfflinePhoneticCached("jirraf", tmpDir, 5, dictPath),
        { message: `Cannot rebuild corrupt offline phonetic shard ${shardId}; word list is unavailable` },
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps an absent required shard as a cache miss", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-missing-shard-"));
    try {
      const dictPath = path.join(tmpDir, "words.txt");
      const shardsDir = path.join(tmpDir, "phonetic-shards-v2");
      fs.writeFileSync(dictPath, "giraffe\n", "utf8");
      assert.deepEqual(lookupOfflinePhoneticCached("jirraf", tmpDir, 5, dictPath), [
        { word: "giraffe", score: 225.5 },
      ]);

      fs.unlinkSync(dictPath);
      const shardId = doubleMetaphone("jirraf")[0]?.[0] ?? "_";
      fs.unlinkSync(path.join(shardsDir, `${shardId}.json`));

      assert.deepEqual(lookupOfflinePhoneticCached("jirraf", tmpDir, 5, dictPath), []);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("does not build shards when normalization shortens a query below two letters", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-short-normalized-query-"));
    try {
      const dictPath = path.join(tmpDir, "words.txt");
      fs.writeFileSync(dictPath, "giraffe\n", "utf8");

      assert.deepEqual(lookupOfflinePhoneticCached("a-", tmpDir, 5, dictPath), []);
      assert.equal(fs.existsSync(path.join(tmpDir, "phonetic-shards-v2")), false);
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

  it("rejects contradictory results and mixed phonetic batches at compile time", () => {
    const apiSuccess: DatamuseResult = { ok: true, source: "api", words: [] };
    const failure: DatamuseResult = { ok: false, source: "error", words: [] };

    // @ts-expect-error A successful result cannot have an error source.
    const successWithError: DatamuseResult = { ok: true, source: "error", words: [] };
    // @ts-expect-error An error result cannot contain words.
    const errorWithWords: DatamuseResult = {
      ok: false,
      source: "error",
      words: [{ word: "giraffe", score: 1, defs: [] }],
    };
    const mixedBatch: Extract<PhoneticBatch, { source: "datamuse" }> = {
      source: "datamuse",
      candidates: [
        { word: "giraffe", defs: [], source: "datamuse" },
        // @ts-expect-error Offline candidates cannot enter a Datamuse batch.
        { word: "phase", source: "offline" },
      ],
    };

    assert.equal(apiSuccess.ok, true);
    assert.equal(failure.words.length, 0);
    const typecheck = spawnSync("npm", ["run", "typecheck"], {
      cwd: path.resolve(__dirname, "../.."),
      encoding: "utf8",
    });
    assert.equal(typecheck.status, 0, typecheck.stdout + typecheck.stderr);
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

  it("keeps cache TTLs, short-key bypass, and error sentinels opt-in", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-dm-"));
    try {
      const okFetch = (async () =>
        new Response(JSON.stringify([{ word: "giraffe", score: 1 }]), { status: 200 })) as unknown as typeof fetch;
      const badFetch = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
      const day = 24 * 60 * 60 * 1000;
      const cases = [
        { key: " JirRaf ", fetchImpl: okFetch, cacheErrors: false, ttl: day, hit: { hit: true, ok: true, words: [{ word: "giraffe", score: 1, defs: [] }] } },
        { key: "newmonia", fetchImpl: badFetch, cacheErrors: true, ttl: 30_000, hit: { hit: true, ok: false } },
      ];
      for (const c of cases) {
        const before = Date.now();
        const result = await queryDatamuseSoundsLike(c.key, { cacheDir: tmpDir, fetchImpl: c.fetchImpl, cacheErrors: c.cacheErrors });
        if (c.key === "newmonia") {
          assert.deepEqual(result, { ok: false, source: "error", words: [] });
        }
        const after = Date.now();
        const key = c.key.trim().toLowerCase();
        assert.deepEqual(readCachedDatamuse(key, tmpDir, before + c.ttl - 1), c.hit);
        assert.deepEqual(readCachedDatamuse(key, tmpDir, after + c.ttl), { hit: false });
      }
      await queryDatamuseSoundsLike("offline", { cacheDir: tmpDir, fetchImpl: badFetch });
      assert.deepEqual(readCachedDatamuse("offline", tmpDir), { hit: false });
      assert.deepEqual(await queryDatamuseSoundsLike("j", { cacheDir: tmpDir, fetchImpl: badFetch }), {
        ok: true,
        source: "cache",
        words: [],
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("does not let a late error sentinel replace a fresh result for the same query", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-dm-"));
    try {
      let failSlowFetch: () => void = () => {};
      const slowFailing = (async () =>
        new Promise((_, reject) => {
          failSlowFetch = () => reject(new Error("timeout"));
        })) as unknown as typeof fetch;
      const okFetch = (async () =>
        new Response(JSON.stringify([{ word: "giraffe", score: 1 }]), { status: 200 })) as unknown as typeof fetch;
      const slow = queryDatamuseSoundsLike("jirraf", { cacheDir: tmpDir, cacheErrors: true, fetchImpl: slowFailing });
      await queryDatamuseSoundsLike("jirraf", { cacheDir: tmpDir, cacheErrors: true, fetchImpl: okFetch });
      failSlowFetch();
      await slow;
      assert.deepEqual(readCachedDatamuse("jirraf", tmpDir), {
        hit: true,
        ok: true,
        words: [{ word: "giraffe", score: 1, defs: [] }],
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps every query's entry when worker processes write the cache at once", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-dm-"));
    try {
      const defs = ["n\t" + "x".repeat(400)];
      for (let i = 0; i < 150; i++) {
        const fill = (async () =>
          new Response(JSON.stringify([{ word: `w${i}`, score: 1, defs }]), { status: 200 })) as unknown as typeof fetch;
        await queryDatamuseSoundsLike(`pre${i}`, { cacheDir: tmpDir, fetchImpl: fill });
      }
      const lib = path.resolve(__dirname, "../workflow/lib/datamuse.ts");
      const worker = `
        const { queryDatamuseSoundsLike } = await import(process.env.DM_LIB);
        const fetchImpl = async () => {
          await new Promise((r) => setTimeout(r, Number(process.env.DM_AT) - Date.now()));
          return new Response(JSON.stringify([{ word: process.env.DM_KEY + "x", score: 1 }]), { status: 200 });
        };
        await queryDatamuseSoundsLike(process.env.DM_KEY, { cacheDir: process.env.DM_DIR, fetchImpl, timeoutMs: 10000 });`;
      const keys = ["aa", "bb", "cc", "dd", "ee", "ff", "gg", "hh"];
      const at = String(Date.now() + 1500);
      await Promise.all(
        keys.map(
          (key) =>
            new Promise((resolve, reject) => {
              const child = spawn(process.execPath, ["--input-type=module", "-e", worker], {
                env: { ...process.env, DM_LIB: lib, DM_DIR: tmpDir, DM_KEY: key, DM_AT: at },
                stdio: "ignore",
              });
              child.on("error", reject);
              child.on("exit", resolve);
            }),
        ),
      );
      const missing = keys.filter((key) => !readCachedDatamuse(key, tmpDir).hit);
      assert.deepEqual(missing, []);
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

    const selected = selectNewPhoneticCandidates("faze", defineItems, {
      source: "datamuse",
      candidates: [
        { word: "faze", defs: [], source: "datamuse" },
        { word: "phase", defs: ["(n.) a distinct period"], source: "datamuse" },
      ],
    });
    assert.deepEqual(
      selected.candidates.map((c) => c.word),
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

describe("CLI background Datamuse fetch marker", () => {
  const MARKER = "inflight-jirraf.lock";

  // An unreachable proxy makes each Datamuse request fail fast, so workers cache the error sentinel.
  function cacheEntries(cacheDir: string): string[] {
    const dir = path.join(cacheDir, "datamuse-cache-v2");
    return fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => path.join(dir, name)) : [];
  }

  function runDefine(cacheDir: string): AlfredResponse {
    const stdout = execFileSync(process.execPath, [DEFINE_CLI, "jirraf"], {
      encoding: "utf8",
      env: {
        ...process.env,
        alfred_workflow_cache: cacheDir,
        dict: "New Oxford American Dictionary",
        dicts: "New Oxford American Dictionary",
        phonetic_search: "1",
        phonetic_api: "1",
        NODE_USE_ENV_PROXY: "1",
        HTTPS_PROXY: "http://127.0.0.1:9",
        HTTP_PROXY: "http://127.0.0.1:9",
        NO_PROXY: "",
      },
    });
    return JSON.parse(stdout) as AlfredResponse;
  }

  async function waitFor(done: () => boolean, ms: number): Promise<void> {
    const deadline = Date.now() + ms;
    while (!done() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  }

  function ageFile(file: string): void {
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(file, past, past);
  }

  it("starts a new fetch when a finished fetch's cache entry has expired", async () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-marker-"));
    const marker = path.join(cacheDir, MARKER);
    try {
      assert.equal(runDefine(cacheDir).rerun, 0.15);
      assert.ok(fs.existsSync(marker), "first lookup should mark its fetch in flight");
      await waitFor(() => cacheEntries(cacheDir).length > 0, 10_000);
      await waitFor(() => !fs.existsSync(marker), 2_000);

      for (const entry of cacheEntries(cacheDir)) fs.writeFileSync(entry, JSON.stringify({ ts: 0, words: [] }));
      const second = runDefine(cacheDir);
      assert.equal(second.rerun, 0.15);
      assert.ok(fs.existsSync(marker), "expired lookup should start a new fetch");
      await waitFor(() => !fs.existsSync(marker), 10_000);
    } finally {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("waits for a fetch still in flight and falls back offline once it is stale", () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-marker-"));
    const marker = path.join(cacheDir, MARKER);
    try {
      fs.writeFileSync(marker, String(Date.now()));
      const waiting = runDefine(cacheDir);
      assert.equal(waiting.rerun, 0.2);
      assert.ok(fs.existsSync(marker));
      assert.ok(!fs.existsSync(path.join(cacheDir, "datamuse-cache-v2")), "no new fetch while one is in flight");

      ageFile(marker);
      const fallback = runDefine(cacheDir);
      assert.equal(fallback.rerun, undefined);
      assert.equal(fallback.items[0]?.title, "giraffe");
      assert.ok(!fs.existsSync(marker));
      assert.ok(!fs.existsSync(path.join(cacheDir, "datamuse-cache-v2")), "offline fallback should not fetch");
    } finally {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("keeps the marker when the worker cannot write the cache, so the next lookup falls back offline", async () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-marker-"));
    const marker = path.join(cacheDir, MARKER);
    try {
      fs.writeFileSync(path.join(cacheDir, "datamuse-cache-v2"), "not a directory");
      assert.equal(runDefine(cacheDir).rerun, 0.15);
      await waitFor(() => !fs.existsSync(marker), 1_500);
      assert.ok(fs.existsSync(marker), "marker should survive a fetch that cached nothing");

      ageFile(marker);
      const fallback = runDefine(cacheDir);
      assert.equal(fallback.rerun, undefined);
      assert.equal(fallback.items[0]?.title, "giraffe");
    } finally {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});

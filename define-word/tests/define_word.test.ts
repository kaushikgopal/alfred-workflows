import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

interface AlfredMod {
  readonly valid?: boolean;
  readonly arg?: string;
  readonly subtitle?: string;
}

interface AlfredItem {
  readonly title: string;
  readonly subtitle?: string;
  readonly arg?: string;
  readonly valid?: boolean;
  readonly quicklookurl?: string;
  readonly mods?: Record<string, AlfredMod>;
}

interface AlfredResponse {
  readonly rerun?: number;
  readonly items: readonly AlfredItem[];
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFINE_WORD_BIN = path.resolve(__dirname, "../workflow/bin/define-word");

function runBinary(args: readonly string[], env: NodeJS.ProcessEnv): AlfredResponse {
  const stdout = execFileSync(DEFINE_WORD_BIN, [...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return JSON.parse(stdout) as AlfredResponse;
}

describe("define-word binary CLI", () => {
  it("returns Alfred JSON error for missing or unknown subcommand", () => {
    const missing = runBinary([], {});
    assert.equal(missing.items[0]?.valid, false);
    assert.equal(missing.items[0]?.title, "Define Word failed");

    const unknown = runBinary(["bogus"], {});
    assert.equal(unknown.items[0]?.valid, false);
    assert.match(unknown.items[0]?.subtitle ?? "", /Unknown subcommand/);
  });

  it("finds and defines 'giraffe' for phonetic query 'jirraf' completely offline", () => {
    const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-e2e-"));
    try {
      const parsed = runBinary(["define", "jirraf"], {
        alfred_workflow_cache: tmpCache,
        dict: "New Oxford American Dictionary",
        dicts: "New Oxford American Dictionary",
        phonetic_search: "1",
        phonetic_api: "0",
      });
      assert.ok(parsed.items.length >= 2);
      assert.equal(parsed.items[0]?.title, "giraffe");
      assert.match(parsed.items[0]?.subtitle ?? "", /Sounds like "jirraf"/);
      assert.ok(parsed.items[0]?.quicklookurl, "expected hydrated QuickLook preview URL");
    } finally {
      fs.rmSync(tmpCache, { recursive: true, force: true });
    }
  });

  it("keeps exact local dictionary results first and bypasses phonetic search when disabled", () => {
    const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-exact-"));
    try {
      const disabled = runBinary(["define", "jirraf"], {
        alfred_workflow_cache: tmpCache,
        dict: "New Oxford American Dictionary",
        dicts: "New Oxford American Dictionary",
        phonetic_search: "0",
      });
      assert.equal(disabled.rerun, undefined);
      assert.equal(disabled.items[0]?.title, "jirraf");
      assert.match(disabled.items[0]?.subtitle ?? "", /Open 'jirraf' in Dictionary App/);
    } finally {
      fs.rmSync(tmpCache, { recursive: true, force: true });
    }
  });
});

describe("define-word binary Datamuse cache & background fetch marker", () => {
  const MARKER = "inflight-jirraf.lock";

  function cacheEntries(cacheDir: string): string[] {
    const dir = path.join(cacheDir, "datamuse-cache-v2");
    return fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => path.join(dir, name)) : [];
  }

  function runDefine(cacheDir: string, extraEnv: NodeJS.ProcessEnv = {}): AlfredResponse {
    return runBinary(["define", "jirraf"], {
      alfred_workflow_cache: cacheDir,
      dict: "New Oxford American Dictionary",
      dicts: "New Oxford American Dictionary",
      phonetic_search: "1",
      phonetic_api: "1",
      HTTPS_PROXY: "http://127.0.0.1:9",
      HTTP_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "",
      ...extraEnv,
    });
  }

  async function waitFor(done: () => boolean, ms: number): Promise<void> {
    const deadline = Date.now() + ms;
    while (!done() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  }

  function ageFile(file: string): void {
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(file, past, past);
  }

  it("populates cache from Datamuse API override and renders phonetic matches on pass 2", async () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "define-word-dm-http-"));
    const server = http.createServer((req, res) => {
      assert.match(req.url ?? "", /sl=jirraf/);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ word: "giraffe", score: 100, defs: ["n\ta tall African mammal"] }]));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const apiUrl = `http://127.0.0.1:${addr.port}/words`;

    try {
      const pass1 = runDefine(cacheDir, {
        DEFINE_WORD_DATAMUSE_API: apiUrl,
        HTTPS_PROXY: "",
        HTTP_PROXY: "",
        NO_PROXY: "127.0.0.1",
      });
      assert.equal(pass1.rerun, 0.15);
      await waitFor(() => cacheEntries(cacheDir).length > 0, 10_000);
      await waitFor(() => !fs.existsSync(path.join(cacheDir, MARKER)), 2_000);

      const pass2 = runDefine(cacheDir, {
        DEFINE_WORD_DATAMUSE_API: apiUrl,
        HTTPS_PROXY: "",
        HTTP_PROXY: "",
        NO_PROXY: "127.0.0.1",
      });
      assert.equal(pass2.rerun, undefined);
      assert.equal(pass2.items[0]?.title, "giraffe");
      assert.match(pass2.items[0]?.subtitle ?? "", /Sounds like "jirraf"/);
    } finally {
      server.close();
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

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

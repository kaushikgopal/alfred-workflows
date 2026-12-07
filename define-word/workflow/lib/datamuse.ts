import fs from "node:fs";
import path from "node:path";

export interface DatamuseWord {
  readonly word: string;
  readonly score: number;
  readonly defs: readonly string[];
}

export type DatamuseResult =
  | {
      readonly ok: true;
      readonly source: "api" | "cache";
      readonly words: readonly DatamuseWord[];
    }
  | {
      readonly ok: false;
      readonly source: "error";
      readonly words: readonly [];
    };

export type DatamuseCacheLookup =
  | { readonly hit: false }
  | { readonly hit: true; readonly ok: true; readonly words: readonly DatamuseWord[] }
  | { readonly hit: true; readonly ok: false };

interface RawDatamuseEntry {
  word?: unknown;
  score?: unknown;
  defs?: unknown;
}

interface CacheRecord {
  readonly ts: number;
  readonly words: readonly DatamuseWord[];
}

type CacheKind = "ok" | "error";

const CACHE_DIRNAME = "datamuse-cache-v2";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const ERROR_CACHE_TTL_MS = 30 * 1000;
const MAX_CACHE_ENTRIES = 200;
const DEFAULT_TIMEOUT_MS = 450;

/**
 * Formats a Datamuse definition string ("n\ta large mammal") into "(n.) a large mammal".
 */
export function formatDatamuseDef(raw: string): string {
  const tabIdx = raw.indexOf("\t");
  if (tabIdx === -1) return raw.trim();
  const pos = raw.slice(0, tabIdx).trim();
  const body = raw.slice(tabIdx + 1).trim();
  if (!pos) return body;
  return `(${pos}.) ${body}`;
}

export function parseDatamusePayload(payload: unknown): readonly DatamuseWord[] {
  if (!Array.isArray(payload)) return [];
  const results: DatamuseWord[] = [];
  for (const item of payload as readonly RawDatamuseEntry[]) {
    if (typeof item?.word !== "string") continue;
    const word = item.word.trim();
    if (!word) continue;
    const score = typeof item.score === "number" ? item.score : 0;
    const defs = Array.isArray(item.defs)
      ? item.defs
          .filter((d): d is string => typeof d === "string" && d.trim().length > 0)
          .map(formatDatamuseDef)
      : [];
    results.push({ word, score, defs });
  }
  return results;
}

// One file per query and kind: concurrent workers never rewrite another key's entry,
// and an error sentinel never replaces a good result for the same key.
function entryPath(cacheDir: string, key: string, kind: CacheKind): string {
  return path.join(cacheDir, CACHE_DIRNAME, `${encodeURIComponent(key)}.${kind}.json`);
}

function readEntry(cacheDir: string, key: string, kind: CacheKind): CacheRecord | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(entryPath(cacheDir, key, kind), "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as CacheRecord;
    }
  } catch {
    // Missing or corrupt entry is a miss.
  }
  return null;
}

function trimCache(dir: string): void {
  const files = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
  if (files.length <= MAX_CACHE_ENTRIES) return;
  const stale = files
    .map((name) => ({ name, mtime: fs.statSync(path.join(dir, name), { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(MAX_CACHE_ENTRIES);
  for (const { name } of stale) fs.rmSync(path.join(dir, name), { force: true });
}

function writeEntry(cacheDir: string, key: string, kind: CacheKind, record: CacheRecord): void {
  try {
    const target = entryPath(cacheDir, key, kind);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmpPath = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(record), "utf8");
    fs.renameSync(tmpPath, target);
    trimCache(path.dirname(target));
  } catch {
    // Cache write failures are non-fatal.
  }
}

/**
 * Synchronous local cache lookup (~0.1ms) used to decide whether to render
 * immediately or trigger a background fetch + Alfred rerun.
 */
export function readCachedDatamuse(
  rawQuery: string,
  cacheDir: string,
  now: number = Date.now(),
): DatamuseCacheLookup {
  const key = rawQuery.trim().toLowerCase();
  if (key.length < 2) return { hit: true, ok: true, words: [] };

  const good = readEntry(cacheDir, key, "ok");
  if (good && now - good.ts < CACHE_TTL_MS) {
    return { hit: true, ok: true, words: good.words };
  }
  const failed = readEntry(cacheDir, key, "error");
  if (failed && now - failed.ts < ERROR_CACHE_TTL_MS) {
    return { hit: true, ok: false };
  }
  return { hit: false };
}

export interface DatamuseOptions {
  readonly cacheDir?: string;
  readonly timeoutMs?: number;
  readonly max?: number;
  readonly cacheErrors?: boolean;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Queries Datamuse's "sounds like" endpoint (sl=) with inline definitions (md=d).
 * Uses a local cache and strict timeout so Alfred stays responsive offline.
 */
export async function queryDatamuseSoundsLike(
  rawQuery: string,
  options: DatamuseOptions = {},
): Promise<DatamuseResult> {
  const key = rawQuery.trim().toLowerCase();
  if (key.length < 2) {
    return { ok: true, source: "cache", words: [] };
  }

  const cacheDir = options.cacheDir;
  const now = Date.now();
  if (cacheDir) {
    const cached = readCachedDatamuse(key, cacheDir, now);
    if (cached.hit) {
      return cached.ok
        ? { ok: true, source: "cache", words: cached.words }
        : { ok: false, source: "error", words: [] };
    }
  }

  const max = options.max ?? 10;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? fetch;
  const url = `https://api.datamuse.com/words?sl=${encodeURIComponent(key)}&md=d&max=${max}`;

  try {
    const response = await fetchFn(url, {
      headers: { "User-Agent": "Alfred-DefineWord-Phonetic/1.0" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      if (cacheDir && options.cacheErrors) {
        writeEntry(cacheDir, key, "error", { ts: now, words: [] });
      }
      return { ok: false, source: "error", words: [] };
    }
    const payload = (await response.json()) as unknown;
    const words = parseDatamusePayload(payload);

    if (cacheDir) {
      writeEntry(cacheDir, key, "ok", { ts: now, words });
    }

    return { ok: true, source: "api", words };
  } catch {
    if (cacheDir && options.cacheErrors) {
      writeEntry(cacheDir, key, "error", { ts: now, words: [] });
    }
    return { ok: false, source: "error", words: [] };
  }
}

/**
 * Runs the background cache-population policy without exposing cache-error
 * persistence to the worker that invokes it.
 */
export function populateDatamuseCache(
  rawQuery: string,
  options: Omit<DatamuseOptions, "cacheErrors"> = {},
): Promise<DatamuseResult> {
  return queryDatamuseSoundsLike(rawQuery, { ...options, cacheErrors: true });
}

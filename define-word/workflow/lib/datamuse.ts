import fs from "node:fs";
import path from "node:path";

export interface DatamuseWord {
  readonly word: string;
  readonly score: number;
  readonly defs: readonly string[];
}

export interface DatamuseResult {
  readonly ok: boolean;
  readonly source: "api" | "cache" | "error";
  readonly words: readonly DatamuseWord[];
}

interface RawDatamuseEntry {
  word?: unknown;
  score?: unknown;
  defs?: unknown;
}

interface CacheRecord {
  readonly ts: number;
  readonly words: readonly DatamuseWord[];
}

type CacheMap = Record<string, CacheRecord>;

const CACHE_FILENAME = "datamuse-cache-v1.json";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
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

function readCache(cacheDir: string): CacheMap {
  const cachePath = path.join(cacheDir, CACHE_FILENAME);
  try {
    if (!fs.existsSync(cachePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as CacheMap;
    }
  } catch {
    // Ignore corrupt cache.
  }
  return {};
}

function writeCache(cacheDir: string, cache: CacheMap): void {
  const cachePath = path.join(cacheDir, CACHE_FILENAME);
  try {
    const entries = Object.entries(cache)
      .sort((a, b) => b[1].ts - a[1].ts)
      .slice(0, MAX_CACHE_ENTRIES);
    const trimmed = Object.fromEntries(entries);
    fs.mkdirSync(cacheDir, { recursive: true });
    const tmpPath = `${cachePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(trimmed), "utf8");
    fs.renameSync(tmpPath, cachePath);
  } catch {
    // Cache write failures are non-fatal.
  }
}

export interface DatamuseOptions {
  readonly cacheDir?: string;
  readonly timeoutMs?: number;
  readonly max?: number;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Queries Datamuse's "sounds like" endpoint (sl=) with inline definitions (md=d).
 * Uses a short local cache and strict timeout so Alfred stays responsive offline.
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
    const cache = readCache(cacheDir);
    const hit = cache[key];
    if (hit && now - hit.ts < CACHE_TTL_MS) {
      return { ok: true, source: "cache", words: hit.words };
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
      return { ok: false, source: "error", words: [] };
    }
    const payload = (await response.json()) as unknown;
    const words = parseDatamusePayload(payload);

    if (cacheDir) {
      const cache = readCache(cacheDir);
      cache[key] = { ts: now, words };
      writeCache(cacheDir, cache);
    }

    return { ok: true, source: "api", words };
  } catch {
    return { ok: false, source: "error", words: [] };
  }
}

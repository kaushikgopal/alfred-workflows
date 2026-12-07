import fs from "node:fs";
import path from "node:path";
import { doubleMetaphone, editDistance } from "./metaphone.ts";

export interface PhoneticIndex {
  readonly version: number;
  readonly primary: Record<string, string[]>;
  readonly secondary: Record<string, string[]>;
}

export interface OfflinePhoneticMatch {
  readonly word: string;
  readonly score: number;
}

const INDEX_VERSION = 2;
const SHARDS_DIRNAME = `phonetic-shards-v${INDEX_VERSION}`;
const MANIFEST_FILENAME = "manifest.json";
const DEFAULT_DICT_PATH = "/usr/share/dict/words";
const LOWERCASE_WORD_RE = /^[a-z]{2,20}$/;

function shardIdForKey(key: string): string {
  const ch = key[0] ?? "_";
  return /^[A-Z0]$/.test(ch) ? ch : "_";
}

/**
 * Builds an in-memory Double Metaphone index from an iterable of words.
 */
export function buildPhoneticIndex(words: Iterable<string>): PhoneticIndex {
  const primary: Record<string, string[]> = Object.create(null);
  const secondary: Record<string, string[]> = Object.create(null);
  const seen = new Set<string>();

  for (const raw of words) {
    const word = raw.trim();
    if (!LOWERCASE_WORD_RE.test(word) || seen.has(word)) continue;
    seen.add(word);

    const [p, s] = doubleMetaphone(word);
    if (p) {
      let bucket = primary[p];
      if (!bucket) {
        bucket = [];
        primary[p] = bucket;
      }
      bucket.push(word);
    }
    if (s && s !== p) {
      let bucket = secondary[s];
      if (!bucket) {
        bucket = [];
        secondary[s] = bucket;
      }
      bucket.push(word);
    }
  }

  return { version: INDEX_VERSION, primary, secondary };
}

function writeShardedIndex(shardsDir: string, index: PhoneticIndex): void {
  const shards: Record<string, { primary: Record<string, string[]>; secondary: Record<string, string[]> }> =
    Object.create(null);

  const ensureShard = (id: string) => {
    let shard = shards[id];
    if (!shard) {
      shard = { primary: Object.create(null), secondary: Object.create(null) };
      shards[id] = shard;
    }
    return shard;
  };

  for (const [key, words] of Object.entries(index.primary)) {
    ensureShard(shardIdForKey(key)).primary[key] = words;
  }
  for (const [key, words] of Object.entries(index.secondary)) {
    ensureShard(shardIdForKey(key)).secondary[key] = words;
  }

  fs.mkdirSync(shardsDir, { recursive: true });
  for (const [id, data] of Object.entries(shards)) {
    const shardPath = path.join(shardsDir, `${id}.json`);
    const tmpPath = `${shardPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data), "utf8");
    fs.renameSync(tmpPath, shardPath);
  }

  const manifestPath = path.join(shardsDir, MANIFEST_FILENAME);
  const tmpManifest = `${manifestPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpManifest, JSON.stringify({ version: INDEX_VERSION }), "utf8");
  fs.renameSync(tmpManifest, manifestPath);
}

function hasValidShardedIndex(shardsDir: string): boolean {
  const manifestPath = path.join(shardsDir, MANIFEST_FILENAME);
  try {
    if (!fs.existsSync(manifestPath)) return false;
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { version?: unknown };
    return parsed.version === INDEX_VERSION;
  } catch {
    return false;
  }
}

type PhoneticShard = {
  primary: Record<string, string[]>;
  secondary: Record<string, string[]>;
};

type ShardReadResult =
  | { kind: "available"; shard: PhoneticShard }
  | { kind: "missing" }
  | { kind: "corrupt" };

function readShard(shardsDir: string, shardId: string): ShardReadResult {
  const shardPath = path.join(shardsDir, `${shardId}.json`);
  let contents: string;
  try {
    contents = fs.readFileSync(shardPath, "utf8");
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return { kind: "missing" };
    }
    return { kind: "corrupt" };
  }

  try {
    return { kind: "available", shard: JSON.parse(contents) as PhoneticShard };
  } catch {
    return { kind: "corrupt" };
  }
}

/**
 * Ensures the sharded Double Metaphone index exists on disk (building once from
 * macOS's built-in /usr/share/dict/words) and loads ONLY the 1-2 shards needed
 * for the query (~5-10ms instead of parsing the entire dictionary).
 */
export function lookupOfflinePhoneticCached(
  rawQuery: string,
  cacheDir: string,
  limit: number = 8,
  dictPath: string = DEFAULT_DICT_PATH,
): readonly OfflinePhoneticMatch[] {
  const query = rawQuery.trim().toLowerCase().replace(/[^a-z]/g, "");
  if (query.length < 2) return [];

  const [qPrimary, qSecondary] = doubleMetaphone(query);
  if (!qPrimary && !qSecondary) return [];

  const shardsDir = path.join(cacheDir, SHARDS_DIRNAME);
  let inMemoryFallback: PhoneticIndex | null = null;

  if (!hasValidShardedIndex(shardsDir)) {
    if (!fs.existsSync(dictPath)) return [];
    const rawWords = fs.readFileSync(dictPath, "utf8").split(/\r?\n/);
    const built = buildPhoneticIndex(rawWords);
    try {
      writeShardedIndex(shardsDir, built);
    } catch {
      inMemoryFallback = built;
    }
  }

  if (inMemoryFallback) {
    return findOfflinePhoneticMatches(query, inMemoryFallback, limit);
  }

  const shardIds = new Set<string>();
  if (qPrimary) shardIds.add(shardIdForKey(qPrimary));
  if (qSecondary) shardIds.add(shardIdForKey(qSecondary));

  const primary: Record<string, string[]> = Object.create(null);
  const secondary: Record<string, string[]> = Object.create(null);

  for (const id of shardIds) {
    const result = readShard(shardsDir, id);
    if (result.kind === "missing") continue;
    if (result.kind === "corrupt") {
      let rawWords: string;
      try {
        rawWords = fs.readFileSync(dictPath, "utf8");
      } catch {
        throw new Error(`Cannot rebuild corrupt offline phonetic shard ${id}; word list is unavailable`);
      }

      const rebuilt = buildPhoneticIndex(rawWords.split(/\r?\n/));
      try {
        writeShardedIndex(shardsDir, rebuilt);
      } catch {
        // The rebuilt in-memory index can still serve this lookup.
      }
      return findOfflinePhoneticMatches(query, rebuilt, limit);
    }
    const { shard } = result;
    if (qPrimary && shard.primary[qPrimary]) primary[qPrimary] = shard.primary[qPrimary];
    if (qSecondary && shard.primary[qSecondary]) primary[qSecondary] = shard.primary[qSecondary];
    if (qPrimary && shard.secondary[qPrimary]) secondary[qPrimary] = shard.secondary[qPrimary];
    if (qSecondary && shard.secondary[qSecondary]) secondary[qSecondary] = shard.secondary[qSecondary];
  }

  return findOfflinePhoneticMatches(query, { version: INDEX_VERSION, primary, secondary }, limit);
}

/**
 * Finds and ranks offline phonetic matches for a query word using Double Metaphone
 * keys and edit/length proximity.
 */
export function findOfflinePhoneticMatches(
  rawQuery: string,
  index: PhoneticIndex,
  limit: number = 8,
): readonly OfflinePhoneticMatch[] {
  const query = rawQuery.trim().toLowerCase().replace(/[^a-z]/g, "");
  if (query.length < 2) return [];

  const [qPrimary, qSecondary] = doubleMetaphone(query);
  if (!qPrimary && !qSecondary) return [];

  // Map candidate word -> best match tier (lower tier = stronger phonetic match)
  const candidates = new Map<string, number>();
  const addBucket = (words: readonly string[] | undefined, tier: number): void => {
    if (!words) return;
    for (const word of words) {
      if (word === query) continue;
      const existing = candidates.get(word);
      if (existing === undefined || tier < existing) {
        candidates.set(word, tier);
      }
    }
  };

  addBucket(index.primary[qPrimary], 0);
  if (qSecondary && qSecondary !== qPrimary) {
    addBucket(index.primary[qSecondary], 1);
  }
  addBucket(index.secondary[qPrimary], 1);
  if (qSecondary && qSecondary !== qPrimary) {
    addBucket(index.secondary[qSecondary], 2);
  }

  const scored: OfflinePhoneticMatch[] = [];
  for (const [word, tier] of candidates) {
    const dist = editDistance(query, word);
    const lenDiff = Math.abs(query.length - word.length);
    const sameFirstChar = word[0] === query[0] ? 1 : 0;

    // Higher score is better: prioritize exact primary phonetic tier, low edit distance,
    // close length, and shorter root words over long obscure derivatives.
    const score =
      (3 - tier) * 100 -
      dist * 14 -
      lenDiff * 8 -
      word.length * 1.5 +
      sameFirstChar * 6;

    scored.push({ word, score });
  }

  scored.sort((a, b) => b.score - a.score || a.word.localeCompare(b.word));
  return scored.slice(0, limit);
}

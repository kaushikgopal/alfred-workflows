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

const INDEX_VERSION = 1;
const INDEX_FILENAME = `phonetic-index-v${INDEX_VERSION}.json`;
const DEFAULT_DICT_PATH = "/usr/share/dict/words";
const LOWERCASE_WORD_RE = /^[a-z]{2,20}$/;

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

/**
 * Loads the cached Double Metaphone index, or builds and caches it from macOS's
 * built-in /usr/share/dict/words on first offline use.
 */
export function loadOrBuildOfflineIndex(
  cacheDir: string,
  dictPath: string = DEFAULT_DICT_PATH,
): PhoneticIndex | null {
  const indexPath = path.join(cacheDir, INDEX_FILENAME);

  try {
    if (fs.existsSync(indexPath)) {
      const parsed = JSON.parse(fs.readFileSync(indexPath, "utf8")) as Partial<PhoneticIndex>;
      if (parsed.version === INDEX_VERSION && parsed.primary && parsed.secondary) {
        return parsed as PhoneticIndex;
      }
    }
  } catch {
    // Rebuild on corrupt cache.
  }

  if (!fs.existsSync(dictPath)) return null;

  const rawWords = fs.readFileSync(dictPath, "utf8").split(/\r?\n/);
  const index = buildPhoneticIndex(rawWords);

  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    const tmpPath = `${indexPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(index), "utf8");
    fs.renameSync(tmpPath, indexPath);
  } catch {
    // Cache write failure is non-fatal.
  }

  return index;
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

#!/usr/bin/env node
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { queryDatamuseSoundsLike } from "../lib/datamuse.ts";
import {
  annotateHydratedPhoneticItem,
  buildPhoneticAlfredItem,
  mergeDictionaryAndPhonetic,
  partitionDefineWordItems,
  selectNewPhoneticCandidates,
  type AlfredItem,
  type AlfredResponse,
  type PhoneticCandidate,
} from "../lib/merge.ts";
import {
  findOfflinePhoneticMatches,
  loadOrBuildOfflineIndex,
} from "../lib/offline_phonetic.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW_DIR = path.resolve(__dirname, "..");
const DEFINE_WORD_BIN = path.join(WORKFLOW_DIR, "DefineWord");

function runDefineWord(query: string, env: NodeJS.ProcessEnv): Promise<readonly AlfredItem[]> {
  return new Promise((resolve) => {
    execFile(
      DEFINE_WORD_BIN,
      [query],
      { cwd: WORKFLOW_DIR, env, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout.trim()) {
          resolve([]);
          return;
        }
        try {
          const parsed = JSON.parse(stdout) as Partial<AlfredResponse>;
          resolve(Array.isArray(parsed.items) ? parsed.items : []);
        } catch {
          resolve([]);
        }
      },
    );
  });
}

function isTruthyEnv(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value.trim() === "") return defaultValue;
  return value !== "0" && value.toLowerCase() !== "false";
}

function getCacheDir(env: NodeJS.ProcessEnv): string {
  return env.alfred_workflow_cache?.trim() || path.join(os.tmpdir(), "define-word-phonetic-cache");
}

function shouldRunPhonetic(query: string): boolean {
  const trimmed = query.trim();
  // Skip empty, 1-char, command-like, or long multi-word queries
  if (trimmed.length < 2 || trimmed.length > 40) return false;
  if (trimmed.startsWith(":")) return false;
  return /^[a-zA-Z' -]+$/.test(trimmed);
}

async function fetchPhoneticCandidates(
  query: string,
  cacheDir: string,
  useApi: boolean,
): Promise<readonly PhoneticCandidate[]> {
  if (useApi) {
    const apiResult = await queryDatamuseSoundsLike(query, { cacheDir, max: 10 });
    if (apiResult.ok && apiResult.words.length > 0) {
      return apiResult.words.map((w) => ({
        word: w.word,
        defs: w.defs,
        source: "datamuse" as const,
      }));
    }
  }

  // Offline fallback (or API returned nothing / timed out)
  const index = loadOrBuildOfflineIndex(cacheDir);
  if (!index) return [];
  const offlineMatches = findOfflinePhoneticMatches(query, index, 8);
  return offlineMatches.map((m) => ({
    word: m.word,
    source: "offline" as const,
  }));
}

async function hydrateCandidates(
  query: string,
  candidates: readonly PhoneticCandidate[],
  hydrateCount: number,
  env: NodeJS.ProcessEnv,
): Promise<readonly AlfredItem[]> {
  const toHydrate = candidates.slice(0, hydrateCount);
  const rest = candidates.slice(hydrateCount);

  const hydratedLists = await Promise.all(
    toHydrate.map(async (cand): Promise<readonly AlfredItem[]> => {
      const items = await runDefineWord(cand.word, env);
      const { realItems } = partitionDefineWordItems(items);
      // Prefer exact-title match from DefineWord so we don't pull unrelated spellcheck noise
      const exact = realItems.filter(
        (item) => item.title.trim().toLowerCase() === cand.word.trim().toLowerCase(),
      );
      if (exact.length > 0) {
        return [annotateHydratedPhoneticItem(exact[0], query, cand.source)];
      }
      if (cand.defs && cand.defs.length > 0) {
        return [buildPhoneticAlfredItem(cand, query)];
      }
      return [];
    }),
  );

  const items: AlfredItem[] = [];
  for (const list of hydratedLists) {
    items.push(...list);
  }
  for (const cand of rest) {
    // Only include unhydrated candidates if they have a definition (Datamuse)
    // or if we haven't found many items yet.
    if ((cand.defs && cand.defs.length > 0) || items.length < 3) {
      items.push(buildPhoneticAlfredItem(cand, query));
    }
  }
  return items;
}

async function main(): Promise<void> {
  const query = process.argv[2] ?? "";
  const env = process.env;
  const cacheDir = getCacheDir(env);
  const phoneticEnabled = isTruthyEnv(env.phonetic_search, true);
  const apiEnabled = isTruthyEnv(env.phonetic_api, true);

  if (!phoneticEnabled || !shouldRunPhonetic(query)) {
    const items = await runDefineWord(query, env);
    process.stdout.write(JSON.stringify({ items }));
    return;
  }

  // Run local DefineWord and phonetic lookup concurrently
  const [defineItems, rawCandidates] = await Promise.all([
    runDefineWord(query, env),
    fetchPhoneticCandidates(query, cacheDir, apiEnabled),
  ]);

  const { realItems } = partitionDefineWordItems(defineItems);
  const maxPhonetic = realItems.length > 0 ? 5 : 7;
  const candidates = selectNewPhoneticCandidates(query, realItems, rawCandidates, maxPhonetic);

  if (candidates.length === 0) {
    process.stdout.write(JSON.stringify({ items: defineItems }));
    return;
  }

  // When DefineWord had no local match OR results came from offline Double Metaphone
  // (which has no inline defs), hydrate the top candidates with DefineWord so they get
  // full Oxford definitions and native QuickLook HTML previews.
  const needsHydration =
    realItems.length === 0 || candidates.some((c) => !c.defs || c.defs.length === 0);
  const hydrateCount = needsHydration ? Math.min(4, candidates.length) : 0;

  const phoneticItems =
    hydrateCount > 0
      ? await hydrateCandidates(query, candidates, hydrateCount, env)
      : candidates.map((c) => buildPhoneticAlfredItem(c, query));

  const merged = mergeDictionaryAndPhonetic(defineItems, phoneticItems);
  process.stdout.write(JSON.stringify(merged));
}

main().catch(() => {
  process.stdout.write(JSON.stringify({ items: [] }));
});

#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readCachedDatamuse } from "../lib/datamuse.ts";
import {
  annotateHydratedPhoneticItem,
  buildPhoneticAlfredItem,
  mergeDictionaryAndPhonetic,
  partitionDefineWordItems,
  selectNewPhoneticCandidates,
  type AlfredItem,
  type AlfredResponse,
  type PhoneticCandidate,
  type PhoneticBatch,
} from "../lib/merge.ts";
import { lookupOfflinePhoneticCached } from "../lib/offline_phonetic.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW_DIR = path.resolve(__dirname, "..");
const DEFINE_WORD_BIN = path.join(WORKFLOW_DIR, "DefineWord");
const FETCH_SCRIPT = path.join(__dirname, "fetch_datamuse.ts");

const INFLIGHT_MAX_AGE_MS = 1200;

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
  if (trimmed.length < 2 || trimmed.length > 40) return false;
  if (trimmed.startsWith(":")) return false;
  return /^[a-zA-Z' -]+$/.test(trimmed);
}

function inflightMarkerPath(cacheDir: string, query: string): string {
  const safeKey = query.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_");
  return path.join(cacheDir, `inflight-${safeKey}.lock`);
}

function readInflightAgeMs(markerPath: string): number | null {
  try {
    const stat = fs.statSync(markerPath);
    return Date.now() - stat.mtimeMs;
  } catch {
    return null;
  }
}

function spawnBackgroundDatamuseFetch(query: string, cacheDir: string, markerPath: string): void {
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(markerPath, String(Date.now()), "utf8");
    const child = spawn(process.execPath, [FETCH_SCRIPT, query, cacheDir, markerPath], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
  } catch {
    // Non-fatal: next lookup will fall back cleanly.
  }
}

function offlineCandidates(query: string, cacheDir: string): PhoneticBatch {
  const matches = lookupOfflinePhoneticCached(query, cacheDir, 8);
  return {
    source: "offline",
    candidates: matches.map((m) => ({ word: m.word, source: "offline" as const })),
  };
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
      const exact = realItems.filter(
        (item) => item.title.trim().toLowerCase() === cand.word.trim().toLowerCase(),
      );
      if (exact.length > 0) {
        return [annotateHydratedPhoneticItem(exact[0], query, cand.source)];
      }
      if (cand.source === "datamuse" && cand.defs.length > 0) {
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
    if ((cand.source === "datamuse" && cand.defs.length > 0) || items.length < 3) {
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

  const cached = apiEnabled ? readCachedDatamuse(query, cacheDir) : null;
  const defineItems = await runDefineWord(query, env);
  const { realItems } = partitionDefineWordItems(defineItems);

  let rawCandidates: PhoneticBatch;

  if (!apiEnabled) {
    rawCandidates = offlineCandidates(query, cacheDir);
  } else if (cached?.hit) {
    rawCandidates =
      cached.ok && cached.words.length > 0
        ? {
            source: "datamuse",
            candidates: cached.words.map((w) => ({ word: w.word, defs: w.defs, source: "datamuse" as const })),
          }
        : offlineCandidates(query, cacheDir);
  } else {
    // Unified two-pass rendering for all uncached queries (exact words & misspellings):
    // Pass 1 returns local DefineWord results immediately (zero network wait while typing)
    // and spawns a detached worker to populate the Datamuse cache for Pass 2 (rerun).
    const marker = inflightMarkerPath(cacheDir, query);
    const age = readInflightAgeMs(marker);

    if (age === null) {
      spawnBackgroundDatamuseFetch(query, cacheDir, marker);
      const response: AlfredResponse = { rerun: 0.15, items: defineItems };
      process.stdout.write(JSON.stringify(response));
      return;
    }

    if (age < INFLIGHT_MAX_AGE_MS) {
      const response: AlfredResponse = { rerun: 0.2, items: defineItems };
      process.stdout.write(JSON.stringify(response));
      return;
    }

    // Background fetch timed out or died without writing cache; fall back offline without looping.
    try {
      fs.unlinkSync(marker);
    } catch {
      // Ignore cleanup error.
    }
    rawCandidates = offlineCandidates(query, cacheDir);
  }

  const maxPhonetic = realItems.length > 0 ? 5 : 7;
  const candidates = selectNewPhoneticCandidates(query, realItems, rawCandidates, maxPhonetic);

  if (candidates.candidates.length === 0) {
    process.stdout.write(JSON.stringify({ items: defineItems }));
    return;
  }

  // Only hydrate via DefineWord when there are no local matches (misspellings)
  // or when candidates came from offline Double Metaphone (which lacks inline defs).
  const needsHydration = realItems.length === 0 || candidates.source === "offline";
  const hydrateCount = needsHydration ? Math.min(3, candidates.candidates.length) : 0;

  const phoneticItems =
    hydrateCount > 0
      ? await hydrateCandidates(query, candidates.candidates, hydrateCount, env)
      : candidates.candidates.map((c) => buildPhoneticAlfredItem(c, query));

  const merged = mergeDictionaryAndPhonetic(defineItems, phoneticItems);
  process.stdout.write(JSON.stringify(merged));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stdout.write(JSON.stringify({ items: [{ title: "Define Word failed", subtitle: message, valid: false }] }));
});

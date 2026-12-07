#!/usr/bin/env node
/**
 * Detached background worker spawned by define.ts so exact-match Alfred lookups
 * return immediately while Datamuse populates the local cache for the next rerun.
 */
import fs from "node:fs";
import { queryDatamuseSoundsLike, readCachedDatamuse } from "../lib/datamuse.ts";

const query = process.argv[2] ?? "";
const cacheDir = process.argv[3] ?? "";
const markerPath = process.argv[4] ?? "";

// Clear the in-flight marker only once the cache answers this query. When nothing was
// cached, the marker stays so define.ts falls back offline instead of rerunning forever.
function clearMarkerIfCached(): void {
  if (!markerPath || !readCachedDatamuse(query, cacheDir).hit) return;
  fs.rmSync(markerPath, { force: true });
}

if (query.trim().length >= 2 && cacheDir) {
  queryDatamuseSoundsLike(query, {
    cacheDir,
    max: 10,
    timeoutMs: 800,
    cacheErrors: true,
  })
    .catch(() => {
      // Non-fatal background fetch error.
    })
    .finally(clearMarkerIfCached);
}

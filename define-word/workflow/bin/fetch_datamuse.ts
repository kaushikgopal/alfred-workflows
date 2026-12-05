#!/usr/bin/env node
/**
 * Detached background worker spawned by define.ts so exact-match Alfred lookups
 * return immediately while Datamuse populates the local cache for the next rerun.
 */
import { queryDatamuseSoundsLike } from "../lib/datamuse.ts";

const query = process.argv[2] ?? "";
const cacheDir = process.argv[3] ?? "";

if (query.trim().length >= 2 && cacheDir) {
  queryDatamuseSoundsLike(query, {
    cacheDir,
    max: 10,
    timeoutMs: 800,
    cacheErrors: true,
  }).catch(() => {
    // Non-fatal background fetch error.
  });
}

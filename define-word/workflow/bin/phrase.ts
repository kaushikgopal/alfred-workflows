#!/usr/bin/env node
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { trimCache } from "../lib/cache.ts";
import { phraseItem, preview } from "../lib/phrase_preview.ts";
import { searchPhrases } from "../lib/phrase_search.ts";

const cache = process.env.alfred_workflow_cache;
const dir = cache && path.join(cache, "phrases");
const active = new Set<string>();

function savePreview(html: string): string | undefined {
  if (!dir) return;
  const file = path.join(dir, `${createHash("sha256").update(html).digest("hex")}.html`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(file)) fs.writeFileSync(file, html);
    active.add(path.basename(file));
    return file;
  } catch {
    // Quick Look can still open the source URL when the cache isn't writable.
    return;
  }
}

try {
  const result = await searchPhrases(process.argv[2] ?? "", process.env.phrase_session);
  const items = result.phrases.map((p) =>
    phraseItem(p, p.definitions.length ? savePreview(preview(p)) : undefined),
  );
  if (dir && active.size) {
    try {
      trimCache(dir, /^[a-f0-9]{64}\.html$/, active);
    } catch (error) {
      if (!(error instanceof Error && "code" in error)) throw error;
      // A filesystem error during eviction must not hide this search's results.
    }
  }
  process.stdout.write(
    JSON.stringify({
      skipknowledge: true,
      variables: { phrase_session: result.session },
      rerun: result.session ? 0.1 : undefined,
      items: items.length ? items : [{ title: result.message, valid: false }],
    }),
  );
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stdout.write(JSON.stringify({ items: [{ title: "Phrase search failed", subtitle: message, valid: false }] }));
}

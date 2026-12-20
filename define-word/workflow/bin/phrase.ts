#!/usr/bin/env node
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { phraseItem, preview } from "../lib/phrase_preview.ts";
import { searchPhrases } from "../lib/phrase_search.ts";

function savePreview(html: string): string | undefined {
  const cache = process.env.alfred_workflow_cache;
  if (!cache) return;
  const dir = path.join(cache, "phrases");
  const file = path.join(dir, `${createHash("sha256").update(html).digest("hex")}.html`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(file)) fs.writeFileSync(file, html);
    return file;
  } catch {
    // Quick Look can still open the source URL when the cache isn't writable.
    return;
  }
}

const result = await searchPhrases(process.argv[2] ?? "", process.env.phrase_session);
const items = result.phrases.map((p) =>
  phraseItem(p, p.definitions.length ? savePreview(preview(p)) : undefined),
);
process.stdout.write(
  JSON.stringify({
    skipknowledge: true,
    variables: { phrase_session: result.session },
    rerun: result.session ? 0.1 : undefined,
    items: items.length ? items : [{ title: result.message, valid: false }],
  }),
);

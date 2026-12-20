import fs from "node:fs";
import path from "node:path";

const MAX_CACHE_ENTRIES = 200;

// Keep the files Alfred can still open, even if they predate the other entries.
export function trimCache(dir: string, pattern: RegExp, active: ReadonlySet<string> = new Set()): void {
  const files = fs.readdirSync(dir).filter((name) => pattern.test(name));
  const excess = files.length - MAX_CACHE_ENTRIES;
  if (excess <= 0) return;
  const stale = files
    .filter((name) => !active.has(name))
    .map((name) => ({
      name,
      mtime: fs.statSync(path.join(dir, name), { throwIfNoEntry: false })?.mtimeMs ?? 0,
    }))
    .sort((a, b) => a.mtime - b.mtime)
    .slice(0, excess);
  for (const { name } of stale) fs.rmSync(path.join(dir, name), { force: true });
}

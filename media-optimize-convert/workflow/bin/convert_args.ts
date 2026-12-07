const FORMAT_TOKEN_RE = /^format:([a-z0-9_-]+)$/i;

function splitRawArgs(rawArgs: readonly string[]): string[] {
  const out: string[] = [];
  for (const item of rawArgs) {
    if (!item) continue;
    const stripped = item.trim();
    if (stripped.startsWith("[") && stripped.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(stripped);
        if (Array.isArray(parsed)) {
          for (const p of parsed) {
            if (typeof p === "string" && p.trim()) {
              out.push(p.trim());
            }
          }
          continue;
        }
      } catch {
        // fall through to raw parsing
      }
    }
    if (item.includes("\t")) {
      for (const part of item.split("\t")) {
        if (part.trim()) out.push(part.trim());
      }
    } else {
      out.push(item);
    }
  }
  return out;
}

export function extractRequestedFormat(rawArgs: readonly string[]): string | null {
  for (const token of splitRawArgs(rawArgs)) {
    const match = FORMAT_TOKEN_RE.exec(token);
    if (match) return match[1].toLowerCase();
  }
  return null;
}

export function parseFileArgs(rawArgs: readonly string[]): string[] {
  const out = splitRawArgs(rawArgs).filter((p) => !FORMAT_TOKEN_RE.test(p));

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const p of out) {
    if (!seen.has(p)) {
      seen.add(p);
      unique.push(p);
    }
  }
  return unique;
}

export function parseBool(val: string | null | undefined, defaultVal = false): boolean {
  if (val === null || val === undefined || val === "") return defaultVal;
  const s = String(val).trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes" || s === "on";
}

export function parseFormat(val: string): string {
  if (!val) return "webp";
  const s = val.trim();
  if (s.startsWith("{") && s.endsWith("}")) {
    try {
      const obj: unknown = JSON.parse(s);
      if (obj && typeof obj === "object" && "value" in obj && (obj as { value?: unknown }).value) {
        return String((obj as { value: unknown }).value).toLowerCase();
      }
    } catch {
      // fall through
    }
  }
  return s.toLowerCase();
}

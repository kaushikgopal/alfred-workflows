import { parseDatamusePayload } from "./datamuse.ts";

export interface Phrase {
  readonly title: string;
  readonly source: "Wiktionary" | "Datamuse" | "Free Dictionary API";
  readonly kind: string;
  readonly definitions: readonly string[];
  readonly example?: string;
}

function kindOf(labels: string): string | undefined {
  if (/\bsimile\b/i.test(labels)) return "Simile";
  if (/\bproverb\b/i.test(labels)) return "Proverb";
  if (/\bidiomatic\b/i.test(labels)) return "Idiom";
  if (/\bmetaphor(?:ical)?\b/i.test(labels)) return "Metaphor";
  if (/\bfigurative(?:ly)?\b/i.test(labels)) return "Figurative";
}

function normalize(text: string): string {
  return text.toLowerCase().replaceAll("’", "'").replace(/\s+/g, " ").trim();
}

export function selectPhrases(query: string, phrases: readonly Phrase[]): Phrase[] {
  const words = normalize(query).match(/[\p{L}\p{M}]+/gu) ?? [];
  const seen = new Set<string>();
  return phrases.filter(({ title }) => {
    const key = normalize(title);
    const tokens: string[] = key.match(/[\p{L}\p{M}]+/gu) ?? [];
    if (tokens.length < 2 || seen.has(key)) return false;
    // Consume each match so “fire fire” requires two occurrences, in any positions.
    for (const word of words) {
      const index = tokens.indexOf(word);
      if (index < 0) return false;
      tokens.splice(index, 1);
    }
    seen.add(key);
    return true;
  });
}

// Only render plain text. Unknown templates are not reliable glosses.
function plainText(raw: string): string {
  const text = raw
    .replace(/<ref\b.*?<\/ref>/gi, "")
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_, word, label) => label || word)
    .replace(/''+/g, "")
    .replace(/\{\{(?:lb|label|senseid|qualifier|q|i|gloss)\|[^{}]*\}\}/gi, "")
    .replace(/\{\{(?:l|m|w|link)\|(?:en\|)?([^|{}]+)\}\}/gi, "$1")
    .replace(/\{\{(?:syn of|synonym of|alternative form of|alt form)\|en\|([^|{}]+)\}\}/gi, "See $1")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  return /\{\{|\}\}|\[\[|<ref/.test(text) ? "" : text;
}

function wikiPhrase(title: string, content: string): Phrase {
  const english = content.split(/^==\s*English\s*==\s*$/m)[1]?.split(/^==[^=]/m)[0] ?? "";
  const senses = [];
  for (const block of english.split(/^# /m).slice(1)) {
    const line = block.split("\n", 1)[0];
    const definition = plainText(line);
    if (!definition) continue;
    const labels = line.match(/\{\{(?:lb|label)\|en\|[^{}]+\}\}/gi)?.join(" ") ?? "";
    const example = block.match(/^#:\s*\{\{(?:ux|uxi|usex)\|en\|(.+)\}\}\s*$/m)?.[1];
    senses.push({
      definition,
      kind: kindOf(labels),
      example: example && plainText(example.split(/\|\w+=/)[0]),
    });
  }
  const marked = senses.filter((s) => s.kind);
  const selected = marked.length ? marked : senses;
  return {
    title,
    source: "Wiktionary",
    kind: selected[0]?.kind ?? (/===+Proverb===+/i.test(english) ? "Proverb" : "Expression"),
    definitions: selected.slice(0, 4).map((s) => s.definition),
    ...(selected[0]?.example ? { example: selected[0].example } : {}),
  };
}

// null means the source could not answer; [] means a successful search with no matches.
export function wiktionaryPhrases(data: unknown): Phrase[] | null {
  if (!data || typeof data !== "object" || "error" in data) return null;
  if (!("query" in data) && "batchcomplete" in data && data.batchcomplete === true) return [];
  if (
    !("query" in data) ||
    !data.query ||
    typeof data.query !== "object" ||
    !("pages" in data.query) ||
    !Array.isArray(data.query.pages)
  )
    return null;
  const results = [];
  for (const page of data.query.pages) {
    const raw = page?.revisions?.[0]?.slots?.main?.content;
    if (typeof page?.title !== "string" || typeof raw !== "string" || typeof page.index !== "number")
      continue;
    results.push({ index: page.index, phrase: wikiPhrase(page.title, raw) });
  }
  if (data.query.pages.length && !results.length) return null;
  return results.sort((a, b) => a.index - b.index).map((row) => row.phrase);
}

export function datamusePhrases(data: unknown): Phrase[] | null {
  if (!Array.isArray(data)) return null;
  const words = parseDatamusePayload(data);
  if (data.length && !words.length) return null;
  return words.flatMap(({ word, defs }) => {
    const senses = defs.flatMap((def) => {
      const match = def.match(/^(?:\([^)]*\.\) )?\(([^)]+)\)\s*(.+)$/);
      const kind = match && kindOf(match[1]);
      return kind ? [{ kind, definition: match[2] }] : [];
    });
    return senses.length
      ? [
          {
            title: word,
            source: "Datamuse",
            kind: senses[0].kind,
            definitions: senses.map((s) => s.definition).slice(0, 4),
          },
        ]
      : [];
  });
}

export function dictionaryPhrase(title: string, data: unknown): Phrase[] | null {
  if (!data || typeof data !== "object" || !("entries" in data) || !Array.isArray(data.entries)) return null;
  for (const entry of data.entries) {
    if (!Array.isArray(entry?.senses)) return null;
    for (const sense of entry.senses) {
      if (
        typeof sense?.definition !== "string" ||
        !sense.definition.trim() ||
        (sense.tags !== undefined &&
          (!Array.isArray(sense.tags) || sense.tags.some((t: unknown) => typeof t !== "string")))
      )
        return null;
      const kind = kindOf([entry.partOfSpeech, ...(sense.tags ?? [])].join(" "));
      if (kind) {
        const example = sense.examples?.[0];
        return [
          {
            title,
            kind,
            source: "Free Dictionary API",
            definitions: [sense.definition.replace(/^\([^)]+\) /, "")],
            example: typeof example === "string" ? example : undefined,
          },
        ];
      }
    }
  }
  return [];
}

export interface AlfredMod {
  readonly valid?: boolean;
  readonly arg?: string;
  readonly subtitle?: string;
  readonly icon?: unknown;
}

export interface AlfredItem {
  readonly title: string;
  readonly subtitle?: string;
  readonly arg?: string;
  readonly valid?: boolean;
  readonly autocomplete?: string;
  readonly quicklookurl?: string;
  readonly icon?: unknown;
  readonly text?: {
    readonly copy?: string;
    readonly largetype?: string;
  };
  readonly mods?: Record<string, AlfredMod>;
}

export interface AlfredResponse {
  readonly rerun?: number;
  readonly items: readonly AlfredItem[];
}

export interface DatamuseCandidate {
  readonly word: string;
  readonly defs: readonly string[];
  readonly source: "datamuse";
}

export interface OfflineCandidate {
  readonly word: string;
  readonly source: "offline";
}

export type PhoneticCandidate = DatamuseCandidate | OfflineCandidate;

export type PhoneticBatch =
  | { readonly source: "datamuse"; readonly candidates: readonly DatamuseCandidate[] }
  | { readonly source: "offline"; readonly candidates: readonly OfflineCandidate[] };

/**
 * Detects the generic "Open '<word>' in Dictionary App" fallback item emitted
 * by DefineWord when no local dictionary entry matched the query.
 */
export function isOpenInDictionaryFallback(item: AlfredItem): boolean {
  const sub = item.subtitle ?? "";
  return sub.startsWith("Open '") && sub.endsWith("' in Dictionary App");
}

/**
 * Splits DefineWord items into real dictionary/spellcheck entries and the
 * generic "Open in Dictionary App" fallback item.
 */
export function partitionDefineWordItems(items: readonly AlfredItem[]): {
  readonly realItems: readonly AlfredItem[];
  readonly fallbackItems: readonly AlfredItem[];
} {
  const realItems: AlfredItem[] = [];
  const fallbackItems: AlfredItem[] = [];
  for (const item of items) {
    if (isOpenInDictionaryFallback(item)) {
      fallbackItems.push(item);
    } else {
      realItems.push(item);
    }
  }
  return { realItems, fallbackItems };
}

/**
 * Decorates a local DefineWord item (preserving QuickLook, Large Type, copy text,
 * and modifiers) so the user can see it came from phonetic matching.
 */
export function annotateHydratedPhoneticItem(
  item: AlfredItem,
  query: string,
  source: "datamuse" | "offline",
): AlfredItem {
  const prefix = `Sounds like "${query}"`;
  const existingSub = item.subtitle?.trim() ?? "";
  const subtitle = existingSub ? `${prefix} · ${existingSub}` : prefix;
  const ctrl = item.mods?.ctrl;
  const sourceLabel = source === "offline" ? "Offline phonetic" : "Phonetic";
  const ctrlSub = ctrl?.subtitle ? `${sourceLabel} · ${ctrl.subtitle}` : sourceLabel;

  return {
    ...item,
    subtitle,
    mods: {
      ...(item.mods ?? {}),
      ctrl: {
        valid: true,
        arg: item.arg,
        ...(ctrl ?? {}),
        subtitle: ctrlSub,
      },
    },
  };
}

/**
 * Builds an Alfred item from a Datamuse or offline phonetic candidate when a
 * full local DefineWord entry is not available.
 */
export function buildPhoneticAlfredItem(
  candidate: PhoneticCandidate,
  query: string,
): AlfredItem {
  const defs = candidate.source === "datamuse" ? candidate.defs : [];
  const firstDef = defs[0] ?? "Open in Dictionary App";
  const prefix = `Sounds like "${query}"`;
  const allDefsText =
    defs.length > 0 ? `${candidate.word}\n\n${defs.join("\n")}` : candidate.word;
  const copyText =
    defs.length > 0 ? `${candidate.word}: ${defs.join(" | ")}` : candidate.word;
  const dictUrl = `dict://${candidate.word}`;
  const sourceLabel =
    candidate.source === "offline" ? "Offline phonetic (Double Metaphone)" : "Datamuse (Sounds like)";

  return {
    title: candidate.word,
    subtitle: `${prefix} · ${firstDef}`,
    arg: dictUrl,
    valid: true,
    autocomplete: candidate.word,
    text: {
      copy: copyText,
      largetype: allDefsText,
    },
    mods: {
      ctrl: {
        valid: true,
        arg: dictUrl,
        subtitle: sourceLabel,
      },
    },
  };
}

/**
 * Filters phonetic candidates against words already shown by DefineWord (and the
 * query itself) and caps the list.
 */
function selectCandidates<T extends PhoneticCandidate>(
  query: string,
  existingRealItems: readonly AlfredItem[],
  candidates: readonly T[],
  maxPhonetic: number,
): readonly T[] {
  const seen = new Set<string>();
  seen.add(query.trim().toLowerCase());
  for (const item of existingRealItems) {
    seen.add(item.title.trim().toLowerCase());
  }

  const chosen: T[] = [];
  for (const candidate of candidates) {
    const key = candidate.word.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    chosen.push(candidate);
    if (chosen.length >= maxPhonetic) break;
  }
  return chosen;
}

export function selectNewPhoneticCandidates(
  query: string,
  existingRealItems: readonly AlfredItem[],
  batch: PhoneticBatch,
  maxPhonetic: number = 6,
): PhoneticBatch {
  if (batch.source === "datamuse") {
    return {
      source: "datamuse",
      candidates: selectCandidates(query, existingRealItems, batch.candidates, maxPhonetic),
    };
  }
  return {
    source: "offline",
    candidates: selectCandidates(query, existingRealItems, batch.candidates, maxPhonetic),
  };
}

/**
 * Merges DefineWord results with phonetic matches:
 * - When local dictionary entries exist: exact/spellcheck results first, phonetic below.
 * - When no local entry matched: phonetic matches move to the top, above "Open in Dictionary App".
 */
export function mergeDictionaryAndPhonetic(
  defineWordItems: readonly AlfredItem[],
  phoneticItems: readonly AlfredItem[],
): AlfredResponse {
  const { realItems, fallbackItems } = partitionDefineWordItems(defineWordItems);

  if (realItems.length > 0) {
    return {
      items: [...realItems, ...phoneticItems, ...fallbackItems],
    };
  }

  if (phoneticItems.length > 0) {
    return {
      items: [...phoneticItems, ...fallbackItems],
    };
  }

  return { items: defineWordItems };
}

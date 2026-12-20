import {
  datamusePhrases,
  dictionaryPhrase,
  selectPhrases,
  wiktionaryPhrases,
  type Phrase,
} from "./phrases.ts";

async function request(url: URL, fetchImpl: typeof fetch): Promise<unknown> {
  const response = await fetchImpl(url, {
    headers: { "User-Agent": "DefineWord/1.4 (https://github.com/kaushikgopal/alfred-workflows)" },
    signal: AbortSignal.timeout(1800),
  });
  if (!response.ok) throw new Error(`${url.hostname}: HTTP ${response.status}`);
  return response.json();
}

function searchWiki(query: string, fetchImpl: typeof fetch) {
  const url = new URL("https://en.wiktionary.org/w/api.php");
  const titleTerms = query
    .split(" ")
    .map((word) => `intitle:"${word}"`)
    .join(" ");
  url.search = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    generator: "search",
    gsrlimit: "20",
    gsrsearch: `${titleTerms} incategory:English_idioms|English_similes|English_proverbs`,
    prop: "revisions",
    rvprop: "content",
    rvslots: "main",
  }).toString();
  return request(url, fetchImpl).then(wiktionaryPhrases);
}

function searchMore(query: string, fetchImpl: typeof fetch) {
  const url = new URL("https://api.datamuse.com/words");
  url.search = new URLSearchParams({ sp: `*${query}*`, md: "d", max: "500" }).toString();
  return request(url, fetchImpl).then(datamusePhrases);
}

function lookup(title: string, fetchImpl: typeof fetch) {
  const url = new URL(`https://freedictionaryapi.com/api/v1/entries/en/${encodeURIComponent(title)}`);
  return request(url, fetchImpl).then((data) => dictionaryPhrase(title, data));
}

// Alfred carries session variables across reruns AND edits. Never merge two queries.
function previousResults(query: string, session: string): { phrases: Phrase[]; failed: boolean } | undefined {
  if (!session) return;
  try {
    const state = JSON.parse(session);
    if (
      state?.query === query &&
      Array.isArray(state.phrases) &&
      state.phrases.every(
        (p: Phrase) =>
          typeof p?.title === "string" &&
          typeof p.kind === "string" &&
          p.source === "Wiktionary" &&
          (p.example === undefined || typeof p.example === "string") &&
          Array.isArray(p.definitions) &&
          p.definitions.every((d) => typeof d === "string"),
      )
    )
      return state;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

export async function searchPhrases(input: string, session = "", fetchImpl = fetch) {
  const query = input.trim().toLowerCase().replaceAll("’", "'").replace(/\s+/g, " ");
  if (!/^[\p{L}][\p{L}\p{M}' -]{0,79}$/u.test(query)) {
    return { phrases: [], message: "Enter a word or short phrase", session: "" };
  }
  const state = previousResults(query, session);
  if (!state) {
    const phrases = await searchWiki(query, fetchImpl)
      .then((rows) => selectPhrases(query, rows))
      .catch(() => null);
    return {
      phrases: phrases ?? [],
      message: "Looking for more expressions…",
      session: JSON.stringify({ query, phrases: phrases ?? [], failed: !phrases }),
    };
  }

  // Free Dictionary only accepts exact titles. Use it for a missing gloss or an exact phrase.
  const previous = state.phrases;
  const missing =
    previous.find((p) => !p.definitions.length)?.title ??
    (query.includes(" ") && !previous.some((p) => p.title.toLowerCase() === query) ? query : undefined);
  const [extra, exact] = await Promise.all([
    searchMore(query, fetchImpl).catch(() => null),
    missing ? lookup(missing, fetchImpl).catch(() => []) : [],
  ]);
  const primary = previous.map((p) => (p.title === missing && exact.length ? exact[0] : p));
  const phrases = selectPhrases(query, [...primary, ...exact, ...(extra ?? [])]).slice(0, 32);
  const unavailable = !extra || state.failed;
  return {
    phrases,
    session: "",
    message: unavailable ? "Search incomplete. Try again." : "No matching expressions",
  };
}

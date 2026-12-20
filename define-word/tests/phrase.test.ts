import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { searchPhrases } from "../workflow/lib/phrase_search.ts";
import { preview, phraseItem } from "../workflow/lib/phrase_preview.ts";

function page(index: number, title: string, definition: string) {
  const content = `==English==\n===Noun===\n${definition}\n==French==\n# {{lb|fr|idiomatic}} Unrelated.`;
  return { index, title, revisions: [{ slots: { main: { content } } }] };
}

const wiki = {
  query: {
    pages: [
      page(2, "hot as fire", "# {{lb|en|simile}} Very [[hot]]."),
      page(
        1,
        "on fire",
        `# Being burned.\n# {{lb|en|idiomatic}} [[overwhelmed|Overwhelmed]] with [[emotion]].\n#: {{ux|en|She was '''on fire'''!}}`,
      ),
      page(3, "spread like wildfire", "# {{lb|en|simile}} Spread quickly."),
    ],
  },
};
const extra = [
  { word: "On Fire", defs: ["adj\t(idiomatic) Duplicate."] },
  { word: "fire alarm", defs: ["n\tA warning."] },
  { word: "fire in the belly", defs: ["n\t(figuratively) Enthusiasm."] },
];

const respond =
  (data: unknown): typeof fetch =>
  async () =>
    Response.json(data);
const offline: typeof fetch = async () => {
  throw new TypeError("fetch failed");
};

test("second pass appends only new figurative matches, preserving search order and selection", async () => {
  const first = await searchPhrases(" Fire ", "", respond(wiki));
  assert.deepEqual(
    first.phrases.map((p) => p.title),
    ["on fire", "hot as fire"],
  );
  assert.deepEqual(first.phrases[0], {
    title: "on fire",
    kind: "Idiom",
    source: "Wiktionary",
    definitions: ["Overwhelmed with emotion."],
    example: "She was on fire!",
  });
  assert.equal(first.phrases[1].kind, "Simile");
  const second = await searchPhrases("fire", first.session, respond(extra));
  assert.deepEqual(second.phrases, [
    ...first.phrases,
    { title: "fire in the belly", kind: "Figurative", source: "Datamuse", definitions: ["Enthusiasm."] },
  ]);
  assert.equal(second.session, "");
});

test("editing the query discards pending results and starts a new Wiktionary search", async () => {
  const first = await searchPhrases("fire", "", respond(wiki));
  const next = await searchPhrases(
    "ice",
    first.session,
    respond({ query: { pages: [page(1, "break the ice", "# {{lb|en|idiomatic}} Start a conversation.")] } }),
  );
  assert.deepEqual(
    next.phrases.map((p) => p.title),
    ["break the ice"],
  );
});

test("a failed source does not hide matches from the other source", async () => {
  const first = await searchPhrases("fire", "", respond(wiki));
  assert.deepEqual((await searchPhrases("fire", first.session, offline)).phrases, first.phrases);
  const failed = await searchPhrases("fire", "", offline);
  const backup = await searchPhrases("fire", failed.session, respond(extra));
  assert.deepEqual(
    backup.phrases.map((p) => p.title),
    ["On Fire", "fire in the belly"],
  );
  const both = await searchPhrases("fire", failed.session, offline);
  assert.equal(both.session, "");
  assert.equal(both.message, "Search incomplete. Try again.");
});

test("an exact phrase can be found via Free Dictionary even when search returns nothing", async () => {
  const first = await searchPhrases("break the ice", "", respond({ batchcomplete: true }));
  const second = await searchPhrases("break the ice", first.session, async (url) =>
    String(url) === "https://freedictionaryapi.com/api/v1/entries/en/break%20the%20ice"
      ? Response.json({
          entries: [{ senses: [{ tags: ["idiomatic"], definition: "(idiomatic) Make introductions." }] }],
        })
      : Response.json([]),
  );
  assert.deepEqual(
    second.phrases.map((p) => p.definitions),
    [["Make introductions."]],
  );
});

test("HTML escapes remote data, while paste uses plain text and Return opens the article", () => {
  const phrase = {
    title: "fire & ice",
    kind: "Idiom",
    source: "Wiktionary",
    definitions: ["<script>bad()</script>"],
  } as const;
  const html = preview(phrase);
  assert.match(html, /fire &amp; ice/);
  assert.match(html, /&lt;script&gt;bad\(\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  const item = phraseItem(phrase, "/cache/fire.html");
  assert.equal(item.quicklookurl, "/cache/fire.html");
  assert.equal(item.mods?.cmd.arg, "fire & ice");
  assert.equal(item.arg, "https://en.wiktionary.org/wiki/fire_%26_ice#English");
});

test("one title search matches separated words in either order, including on rerun", async () => {
  const first = await searchPhrases("Fire HOT", "", async (url) => {
    const search = new URL(String(url)).searchParams.get("gsrsearch");
    return Response.json(
      search?.startsWith('intitle:"fire" intitle:"hot" ') ? wiki : { batchcomplete: true },
    );
  });
  assert.deepEqual(
    first.phrases.map((p) => p.title),
    ["hot as fire"],
  );
  const second = await searchPhrases("fire hot", first.session, respond(extra));
  assert.deepEqual(second.phrases, first.phrases);
});

test("repeated words must occur more than once", async () => {
  const result = await searchPhrases("fire fire", "", respond(wiki));
  assert.deepEqual(result.phrases, []);
});

test("Datamuse discovers separated words in either order when Wiktionary is offline", async () => {
  for (const query of ["ice break", "break ice"]) {
    const first = await searchPhrases(query, "", offline);
    const second = await searchPhrases(query, first.session, async (input) => {
      const url = new URL(String(input));
      if (url.hostname === "freedictionaryapi.com") return Response.json({ entries: [] });
      const needle = url.searchParams.get("sp")?.replaceAll("*", "") ?? "";
      const matches = ["break the ice", "break a leg", "break the icebox"].filter((word) =>
        word.includes(needle),
      );
      return Response.json(matches.map((word) => ({ word, defs: ["v\t(idiomatic) Start talking."] })));
    });
    assert.deepEqual(
      second.phrases.map((p) => p.title),
      ["break the ice"],
    );
  }
});

test("a failed or malformed exact lookup is not a successful empty search", async () => {
  const first = await searchPhrases("ice break", "", respond({ batchcomplete: true }));
  for (const response of [
    new Response(null, { status: 503 }),
    new Response("{"),
    Response.json({}),
    Response.json({ entries: [{ senses: [{ tags: ["idiomatic"] }] }] }),
  ]) {
    const second = await searchPhrases("ice break", first.session, async (input) =>
      String(input).includes("datamuse.com") ? Response.json([]) : response,
    );
    assert.equal(second.message, "Search incomplete. Try again.");
  }
  const empty = await searchPhrases("ice break", first.session, async (input) =>
    String(input).includes("datamuse.com") ? Response.json([]) : Response.json({ entries: [] }),
  );
  assert.equal(empty.message, "No matching expressions");
});

test("preview eviction protects current Quick Look files and ignores unrelated files", (t) => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), "phrase-test-"));
  t.after(() => fs.rmSync(cache, { recursive: true, force: true }));
  const dir = path.join(cache, "phrases");
  const cli = fileURLToPath(new URL("../workflow/bin/phrase.ts", import.meta.url));
  const stub = `globalThis.fetch = async () => Response.json(${JSON.stringify(wiki)})`;
  function search() {
    const json = execFileSync(
      process.execPath,
      ["--import", `data:text/javascript,${encodeURIComponent(stub)}`, cli, "fire"],
      { encoding: "utf8", env: { ...process.env, alfred_workflow_cache: cache, phrase_session: "" } },
    );
    return JSON.parse(json).items[0].quicklookurl;
  }
  const active = search();
  fs.utimesSync(active, 1, 1);
  fs.writeFileSync(path.join(dir, "unrelated.html"), "keep");
  for (let i = 0; i < 205; i++)
    fs.writeFileSync(path.join(dir, `${i.toString(16).padStart(64, "0")}.html`), "old");
  assert.equal(search(), active);
  assert.match(fs.readFileSync(active, "utf8"), /Overwhelmed with emotion/);
  assert.equal(fs.readFileSync(path.join(dir, "unrelated.html"), "utf8"), "keep");
  assert.equal(fs.readdirSync(dir).length, 201);
});

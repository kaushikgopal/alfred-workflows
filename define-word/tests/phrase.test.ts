import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFINE_WORD_BIN = path.resolve(__dirname, "../workflow/bin/define-word");

interface PhraseOutput {
  readonly skipknowledge: boolean;
  readonly rerun?: number;
  readonly variables: { readonly phrase_session: string };
  readonly items: readonly {
    readonly title: string;
    readonly subtitle?: string;
    readonly arg?: string;
    readonly valid?: boolean;
    readonly quicklookurl?: string;
    readonly mods?: {
      readonly cmd?: { readonly arg?: string };
      readonly ctrl?: { readonly subtitle?: string };
    };
  }[];
}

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

type Handler = (url: URL, res: http.ServerResponse) => void;

async function withMockServer(handler: Handler, fn: (base: string) => Promise<void>) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    handler(url, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(base);
  } finally {
    server.close();
  }
}

function sendJson(res: http.ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}

async function runPhrase(
  query: string,
  base: string,
  opts: { session?: string; cache?: string } = {},
): Promise<PhraseOutput> {
  const { stdout } = await execFileAsync(DEFINE_WORD_BIN, ["phrase", query], {
    encoding: "utf8",
    env: {
      ...process.env,
      alfred_workflow_cache: opts.cache ?? "",
      phrase_session: opts.session ?? "",
      DEFINE_WORD_WIKTIONARY_API: `${base}/w/api.php`,
      DEFINE_WORD_DATAMUSE_API: `${base}/words`,
      DEFINE_WORD_FREE_DICT_API: `${base}/entries/en`,
      NO_PROXY: "127.0.0.1",
      HTTP_PROXY: "",
      HTTPS_PROXY: "",
    },
  });
  return JSON.parse(stdout) as PhraseOutput;
}

test("second pass appends only new figurative matches, preserving search order and selection", async () => {
  await withMockServer(
    (url, res) => {
      if (url.pathname === "/w/api.php") sendJson(res, wiki);
      else if (url.pathname === "/words") sendJson(res, extra);
      else sendJson(res, { entries: [] });
    },
    async (base) => {
      const first = await runPhrase(" Fire ", base);
      assert.equal(first.skipknowledge, true);
      assert.equal(first.rerun, 0.1);
      assert.deepEqual(
        first.items.map((p) => p.title),
        ["on fire", "hot as fire"],
      );
      assert.equal(first.items[0]?.subtitle, "Idiom · Overwhelmed with emotion.");
      assert.equal(first.items[1]?.subtitle, "Simile · Very hot.");

      const second = await runPhrase("fire", base, { session: first.variables.phrase_session });
      assert.equal(second.rerun, undefined);
      assert.equal(second.variables.phrase_session, "");
      assert.deepEqual(
        second.items.map((p) => p.title),
        ["on fire", "hot as fire", "fire in the belly"],
      );
      assert.equal(second.items[2]?.mods?.ctrl?.subtitle, "Datamuse");
    },
  );
});

test("editing the query discards pending results and starts a new Wiktionary search", async () => {
  await withMockServer(
    (url, res) => {
      if (url.pathname === "/w/api.php") {
        const gsr = url.searchParams.get("gsrsearch") ?? "";
        if (gsr.includes('intitle:"ice"')) {
          sendJson(res, {
            query: { pages: [page(1, "break the ice", "# {{lb|en|idiomatic}} Start a conversation.")] },
          });
        } else {
          sendJson(res, wiki);
        }
      } else {
        sendJson(res, []);
      }
    },
    async (base) => {
      const first = await runPhrase("fire", base);
      const next = await runPhrase("ice", base, { session: first.variables.phrase_session });
      assert.deepEqual(
        next.items.map((p) => p.title),
        ["break the ice"],
      );
    },
  );
});

test("a failed source does not hide matches from the other source", async () => {
  let failAll = false;
  await withMockServer(
    (url, res) => {
      if (failAll) {
        res.writeHead(503);
        res.end();
        return;
      }
      if (url.pathname === "/w/api.php") sendJson(res, wiki);
      else sendJson(res, extra);
    },
    async (base) => {
      const first = await runPhrase("fire", base);
      failAll = true;
      const keepFirst = await runPhrase("fire", base, { session: first.variables.phrase_session });
      assert.deepEqual(
        keepFirst.items.map((p) => p.title),
        ["on fire", "hot as fire"],
      );

      const failed = await runPhrase("fire", base);
      failAll = false;
      const backup = await runPhrase("fire", base, { session: failed.variables.phrase_session });
      assert.deepEqual(
        backup.items.map((p) => p.title),
        ["On Fire", "fire in the belly"],
      );

      failAll = true;
      const both = await runPhrase("fire", base, { session: failed.variables.phrase_session });
      assert.equal(both.variables.phrase_session, "");
      assert.equal(both.items[0]?.title, "Search incomplete. Try again.");
    },
  );
});

test("an exact phrase can be found via Free Dictionary even when search returns nothing", async () => {
  await withMockServer(
    (url, res) => {
      if (url.pathname === "/w/api.php") sendJson(res, { batchcomplete: true });
      else if (url.pathname === "/entries/en/break%20the%20ice") {
        sendJson(res, {
          entries: [{ senses: [{ tags: ["idiomatic"], definition: "(idiomatic) Make introductions." }] }],
        });
      } else {
        sendJson(res, []);
      }
    },
    async (base) => {
      const first = await runPhrase("break the ice", base);
      const second = await runPhrase("break the ice", base, { session: first.variables.phrase_session });
      assert.equal(second.items[0]?.subtitle, "Idiom · Make introductions.");
    },
  );
});

test("a failed or malformed exact lookup is not a successful empty search", async () => {
  let fdResponder: (res: http.ServerResponse) => void = (res) => sendJson(res, { entries: [] });
  await withMockServer(
    (url, res) => {
      if (url.pathname === "/w/api.php") sendJson(res, { batchcomplete: true });
      else if (url.pathname === "/words") sendJson(res, []);
      else fdResponder(res);
    },
    async (base) => {
      const first = await runPhrase("ice break", base);
      const badCases: ((res: http.ServerResponse) => void)[] = [
        (res) => {
          res.writeHead(503);
          res.end();
        },
        (res) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end("{");
        },
        (res) => sendJson(res, {}),
        (res) => sendJson(res, { entries: [{ senses: [{ tags: ["idiomatic"] }] }] }),
      ];
      for (const responder of badCases) {
        fdResponder = responder;
        const second = await runPhrase("ice break", base, { session: first.variables.phrase_session });
        assert.equal(second.items[0]?.title, "Search incomplete. Try again.");
      }

      fdResponder = (res) => sendJson(res, { entries: [] });
      const empty = await runPhrase("ice break", base, { session: first.variables.phrase_session });
      assert.equal(empty.items[0]?.title, "No matching expressions");
    },
  );
});

test("preview eviction protects current Quick Look files and ignores unrelated files", async (t) => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), "phrase-test-"));
  t.after(() => fs.rmSync(cache, { recursive: true, force: true }));
  const dir = path.join(cache, "phrases");

  await withMockServer(
    (_url, res) => sendJson(res, wiki),
    async (base) => {
      const first = await runPhrase("fire", base, { cache });
      const active = first.items[0]?.quicklookurl;
      assert.ok(active);
      fs.utimesSync(active, 1, 1);
      fs.writeFileSync(path.join(dir, "unrelated.html"), "keep");
      for (let i = 0; i < 205; i++) {
        fs.writeFileSync(path.join(dir, `${i.toString(16).padStart(64, "0")}.html`), "old");
      }

      const second = await runPhrase("fire", base, { cache });
      assert.equal(second.items[0]?.quicklookurl, active);
      assert.match(fs.readFileSync(active, "utf8"), /Overwhelmed with emotion/);
      assert.equal(fs.readFileSync(path.join(dir, "unrelated.html"), "utf8"), "keep");
      assert.equal(fs.readdirSync(dir).length, 201);
    },
  );
});

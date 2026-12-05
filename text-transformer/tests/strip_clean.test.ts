import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(TESTS_DIR, "fixtures");
const TRANSFORM = path.resolve(
  TESTS_DIR,
  "..",
  "workflow",
  "text-transformer.alfredui",
  "transform",
);

interface TransformResponse {
  update: {
    ids: {
      textOutput: {
        text: string;
      };
    };
  };
}

function runTransform(name: string, input: string): string {
  const stdout = execFileSync(TRANSFORM, [name, input], { encoding: "utf8" });
  const payload = JSON.parse(stdout) as TransformResponse;
  return payload.update.ids.textOutput.text;
}

function stripTrailingNewline(text: string): string {
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

describe("stripClean fixtures", () => {
  const inputs = readdirSync(FIXTURES_DIR)
    .filter((file) => file.endsWith(".in.txt"))
    .sort();

  for (const inputFile of inputs) {
    const caseName = inputFile.replace(/\.in\.txt$/, "");
    const outputFile = `${caseName}.out.txt`;

    it(caseName, () => {
      const before = stripTrailingNewline(
        readFileSync(path.join(FIXTURES_DIR, inputFile), "utf8"),
      );
      const expected = stripTrailingNewline(
        readFileSync(path.join(FIXTURES_DIR, outputFile), "utf8"),
      );
      const cleaned = runTransform("stripClean", before);
      assert.equal(cleaned, expected);
      if (caseName === "02-git-untracked-prefix") {
        assert.equal(runTransform("stripClean", cleaned), expected);
      }
      if (caseName === "03-preserve-markdown-bullets") {
        const stars = "* first item\n* second item";
        const pluses = "+ first item\n+ second item";
        assert.equal(runTransform("stripClean", stars), stars);
        assert.equal(runTransform("stripClean", pluses), pluses);
      }
    });
  }
});

describe("stripClean edge cases", () => {
  it("peels nested quotes one layer per run", () => {
    const once = runTransform("stripClean", "> > deep quote\n> > second line");
    assert.equal(once, "> deep quote\n> second line");
    assert.equal(runTransform("stripClean", once), "deep quote\nsecond line");
  });

  it("cleans guttered text without normalizing mixed line endings", () => {
    const input = "│ first  \r\n│   \r│   second\u2028  plain  \n│ last\r\n";
    assert.equal(runTransform("stripClean", input), "first\r\n\r  second\u2028plain\nlast");
  });

  it("strips the gutter before a repeated prompt", () => {
    const input = "$ git status\n│ output\n$ git diff";
    assert.equal(runTransform("stripClean", input), "$ git status\noutput\n$ git diff");
  });

  it("strips the first repeated prefix when contenders tie", () => {
    const input = "$   first\n% second\n$\n \n% fourth";
    assert.equal(runTransform("stripClean", input), "first\n% second\n\n\n% fourth");
  });

  it("leaves symbol prefixes that do not cover half of the nonblank lines", () => {
    const input = "$ first\nplain\n\nplain\n$ last\nplain";
    assert.equal(runTransform("stripClean", "$ lone prompt"), "$ lone prompt");
    assert.equal(runTransform("stripClean", input), input);
  });

  it("removes whitespace from interior blank lines while dedenting", () => {
    assert.equal(runTransform("stripClean", "  first\n \n    last"), "first\n\n  last");
  });

  it("handles empty input", () => {
    assert.equal(runTransform("stripClean", ""), "");
  });
});

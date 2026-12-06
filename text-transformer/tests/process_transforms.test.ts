import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const transform = fileURLToPath(new URL("../workflow/text-transformer.alfredui/transform", import.meta.url));

function run(name: string, input: string, rewrite = "0"): unknown {
  return JSON.parse(execFileSync(transform, [name, input, rewrite], { encoding: "utf8" }));
}

describe("process-backed Text Transformer actions", () => {
  for (const [name, input, expected] of [
    ["sort", "c\na\nb", "a\nb\nc"],
    ["sortReverse", "b\na\nc", "c\nb\na"],
    ["randomiseLines", "same\nsame", "same\nsame"],
    ["base64Encode", "A&B ä", "QSZCIMOk"],
    ["base64Decode", "QSZCIMOk", "A&B ä"],
    ["sha256Encode", "abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
    ["sha512Encode", "abc", "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f"],
    ["md5Encode", "abc", "900150983cd24fb0d6963f7d28e17f72"],
    ["rot13Encode", "Hello, World!", "Uryyb, Jbeyq!"],
    ["htmlEncode", 'Tom & "Jo"', "Tom &amp; &quot;Jo&quot;"],
    ["htmlDecode", "Tom &amp; &quot;Jo&quot;", 'Tom & "Jo"'],
  ]) {
    it(`${name} returns the command output without trailing whitespace`, () => {
      assert.deepEqual(run(name, input), {
        update: { ids: { textOutput: { text: expected, colour: "textColor" } } },
      });
    });
  }

  it("returns an untrimmed decoding error and echoes the original input", () => {
    assert.deepEqual(run("base64Decode", "!", "1"), {
      update: { ids: {
        textInput: { text: "!" },
        textOutput: {
          text: "base64: stdin: (null): error decoding base64 input stream\n",
          colour: "systemRedColor",
        },
      } },
    });
  });

  it("capitalizes every camel case token after the first and every Pascal case token", () => {
    const input = "Über XMLHttp request_ßig ǆx";
    for (const [name, expected] of [
      ["camelCase", "überXmlHttpRequestSSigǄx"],
      ["pascalCase", "ÜberXmlHttpRequestSSigǄx"],
    ]) {
      assert.deepEqual(run(name, input), {
        update: { ids: { textOutput: { text: expected, colour: "textColor" } } },
      }, name);
    }
  });

  it("retains the response for names outside the process actions", () => {
    assert.deepEqual(run("text", "original  ", "1"), {
      update: { ids: {
        textInput: { text: "original  " },
        textOutput: { text: "original", colour: "textColor" },
      } },
    });
    assert.deepEqual(run("notATransformation", "input"), {
      update: { ids: { textOutput: {
        text: "Failed to generate textual output", colour: "systemRedColor",
      } } },
    });
  });
});

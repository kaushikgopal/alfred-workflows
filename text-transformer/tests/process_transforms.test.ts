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

  it("transforms 200,000 characters without blocking on process pipes", () => {
    const input = "a".repeat(200_000);
    const output = execFileSync(transform, ["rot13Encode", input, "0"], {
      encoding: "utf8", timeout: 5000,
    });
    assert.deepEqual(JSON.parse(output), {
      update: { ids: { textOutput: { text: "n".repeat(200_000), colour: "textColor" } } },
    });
  });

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

describe("Foundation-backed Text Transformer actions", () => {
  // Outputs come from macOS ICU transforms; each pins the operation's transform and direction.
  for (const [name, input, expected] of [
    ["xmlHexEscape", "<é>", "<&#xE9;>"],
    ["xmlHexUnescape", "&#x3C;&#xE9;&#x3E;", "<é>"],
    ["unicodeCharToName", "é!", "\\N{LATIN SMALL LETTER E WITH ACUTE}!"],
    ["unicodeNameToChar", "\\N{LATIN SMALL LETTER E WITH ACUTE}!", "é!"],
    ["stripDiacritics", "Crème brûlée", "Creme brulee"],
    ["stripCombiningMarks", "Crème brûlée", "Creme brulee"],
    ["transliterateToLatin", "Москва 東京", "Moskva dōng jīng"],
    ["latinToArabic", "salam", "سَلَم"],
    ["arabicToLatin", "سلام", "slạm"],
    ["latinToCyrillic", "privet", "привет"],
    ["cyrillicToLatin", "привет", "privet"],
    ["latinToGreek", "kalimera", "καλιμερα"],
    ["greekToLatin", "καλημέρα", "kalēméra"],
    ["latinToHangul", "hangul", "한굴"],
    ["hangulToLatin", "한글", "hangeul"],
    ["latinToHebrew", "shalom", "סהַלֳם"],
    ["hebrewToLatin", "שלום", "şlwm"],
    ["latinToHiragana", "konnichiha", "こっにちは"],
    ["hiraganaToLatin", "こんにちは", "kon'nichiha"],
    ["latinToKatakana", "katakana", "カタカナ"],
    ["katakanaToLatin", "カタカナ", "katakana"],
    ["latinToThai", "sawasdi", "ซะวะซดิ"],
    ["thaiToLatin", "สวัสดี", "s̄wạs̄dī"],
    ["hiraganaToKatakana", "ひらがな", "ヒラガナ"],
    ["katakanaToHiragana", "カタカナ", "かたかな"],
    ["mandarinToLatin", "你好", "nǐ hǎo"],
    ["cjkFullToHalf", "ＡＢＣ１２３", "ABC123"],
    ["cjkHalfToFull", "ABC123", "ＡＢＣ１２３"],
  ]) {
    it(`${name} applies its Foundation transform`, () => {
      assert.deepEqual(run(name, input), {
        update: { ids: { textOutput: { text: expected, colour: "textColor" } } },
      });
    });
  }
});

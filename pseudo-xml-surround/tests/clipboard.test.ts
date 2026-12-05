import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../workflow/clipboard.js", import.meta.url), "utf8");
const snapshotCountType = "local.kaush.alfred.pseudo-xml-prompt.change-count";
const plain = "public.utf8-plain-text";
const html = "public.html";
const alfred = "com.runningwithcrayons.alfred.clipping";
const transient = "org.nspasteboard.TransientType";
const saved: Representations[] = [{ [plain]: "Original", [html]: "<b>Original</b>" }, { [plain]: "Second item" }];
const pasted = { [plain]: "<tag></tag>", [alfred]: "tag clipping", [transient]: "" };

type Representations = Record<string, string>;

function nsArray<T>(items: readonly T[]) {
  return {
    count: items.length,
    isNil: () => false,
    objectAtIndex: (i: number) => items[i],
    containsObject: (value: T) => items.includes(value),
    isEqualToArray: (other: { objectAtIndex: (i: number) => T; count: number }) =>
      items.length === other.count && items.every((value, i) => value === other.objectAtIndex(i)),
  };
}

function pasteboardItem(representations: Representations = {}) {
  const values = { ...representations };
  return {
    values,
    get types() { return nsArray(Object.keys(values)); },
    stringForType: (type: string) => values[type],
    dataForType: (type: string) => ({
      value: values[type],
      isNil: () => values[type] === undefined,
      isEqualToData: (other: { value: string }) => values[type] === other.value,
    }),
    setDataForType(data: { value: string }, type: string) {
      values[type] = data.value;
      return true;
    },
  };
}

type Clipboard = { items: Representations[]; count: number };

function restore(initial: Clipboard, duringPause?: Clipboard): Representations[] {
  // Model the AppKit boundary without touching the system pasteboard. The pause
  // hook supplies a deterministic competing write instead of using wall time.
  let current = initial;
  const clipboard = {
    get changeCount() { return current.count; },
    get types() { return nsArray(current.items.flatMap(Object.keys)); },
    get pasteboardItems() { return nsArray(current.items.map(pasteboardItem)); },
    get clearContents() { current = { items: [], count: current.count + 1 }; return undefined; },
    writeObjects(items: ReturnType<typeof pasteboardItem>[]) {
      current = { ...current, items: Array.from(items, ({ values }) => values) };
      return true;
    },
  };
  const snapshot = {
    pasteboardItems: nsArray([{ [snapshotCountType]: "7" }, ...saved].map(pasteboardItem)),
    releaseGlobally: undefined,
  };
  const $ = Object.assign((value: unknown) => value, {
    NSPasteboard: { generalPasteboard: clipboard, pasteboardWithName: () => snapshot },
    NSPasteboardItem: { alloc: { get init() { return pasteboardItem(); } } },
    NSProcessInfo: { processInfo: { environment: { objectForKey: () => "00000000-0000-0000-0000-000000000000" } } },
    NSThread: { sleepForTimeInterval(seconds: number) {
      if (seconds === 0.5 && duringPause) current = duringPause;
    } },
  });
  runInNewContext(`${source}\nrun(['restore']);`, { $, ObjC: { import() {}, unwrap: (value: unknown) => value } });
  return current.items;
}

describe("Pseudo XML clipboard restore", () => {
  it("restores all saved items and representations after transient paste", () => {
    assert.deepEqual(restore({ items: [pasted], count: 8 }), saved);
  });

  it("preserves clipboards not owned by the transient Alfred paste", () => {
    const withoutClipping = { [plain]: "User text", [transient]: "" };
    const withoutTransient = { [plain]: "User text", [alfred]: "tag clipping" };
    assert.deepEqual(restore({ items: [withoutClipping], count: 8 }), [withoutClipping]);
    assert.deepEqual(restore({ items: [withoutTransient], count: 8 }), [withoutTransient]);
    assert.deepEqual(restore({ items: [pasted], count: 9 }), [pasted]);
  });

  it("preserves changed contents even when the pasteboard count stays the same", () => {
    const changed = { ...pasted, [html]: "<em>Added during paste</em>" };
    assert.deepEqual(restore({ items: [pasted], count: 8 }, { items: [changed], count: 8 }), [changed]);
  });

  it("preserves a later clipboard write even when it has identical contents", () => {
    assert.deepEqual(restore({ items: [pasted], count: 8 }, { items: [pasted], count: 9 }), [pasted]);
  });
});

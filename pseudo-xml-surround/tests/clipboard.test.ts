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
    containsObject: (value: T) => items.some(item => String(item) === String(value)),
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
    NSTemporaryDirectory: () => "/cache/",
    NSUTF8StringEncoding: 4,
    NSString: { stringWithContentsOfFileEncodingError: () => ({ isNil: () => false, js: JSON.stringify({ id: "00000000-0000-0000-0000-000000000000", expires: 10000 }) }) },
    NSFileManager: { defaultManager: { fileExistsAtPath: () => true, removeItemAtPathError: () => true } },
    creat: () => 1, flock: () => 0, close: () => 0,
  });
  const output = runInNewContext(`${source}\nrun(['restore']);`, { $, ObjC: { import() {}, bindFunction() {}, unwrap: (value: any) => value?.js ?? value } });
  // A successful restore stays silent: no error notification.
  assert.equal(output, undefined);
  return current.items;
}

it("turns a failure into a visible message instead of failing silently", () => {
  // Alfred hides Run Script errors, so a missing snapshot ID must come back as text.
  const $ = Object.assign((value: unknown) => value, {
    NSProcessInfo: { processInfo: { environment: { objectForKey: () => undefined } } },
    NSTemporaryDirectory: () => "/cache/",
  });
  const output = runInNewContext(`${source}\nrun(['restore']);`, { $, ObjC: { import() {}, bindFunction() {}, unwrap: (value: any) => value } });
  assert.deepEqual(JSON.parse(output), { alfredworkflow: { arg: "", variables: {
    xml_clipboard_saved: "no",
    xml_error: "Could not restore your clipboard: Clipboard snapshot ID is missing or invalid.",
  } } });
});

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

describe("Pseudo XML clipboard reservation", () => {
  it("waits for the previous restore before saving and rejects stale release", () => {
    const files = new Map<string, string>();
    let now = 1000;
    let onWait = () => {};
    const $ = Object.assign((value: string) => ({
      writeToFileAtomicallyEncodingError(path: string) { files.set(path, value); return true; },
    }), {
      NSTemporaryDirectory: () => "/cache/",
      NSString: { stringWithContentsOfFileEncodingError(path: string) {
        const value = files.get(path);
        return value === undefined ? { isNil: () => true } : { isNil: () => false, js: value };
      } },
      NSUTF8StringEncoding: 4,
      NSFileManager: { defaultManager: { fileExistsAtPath: (path: string) => files.has(path),
        removeItemAtPathError(path: string) { return files.delete(path); } } },
      creat: () => 1, flock: () => 0, close: () => 0,
      NSPasteboard: { generalPasteboard: { types: nsArray([]) }, pasteboardWithName: () => ({ releaseGlobally: undefined }) },
      NSThread: { sleepForTimeInterval() { now += 100; onWait(); } },
    });
    const context = { $, ObjC: { import() {}, bindFunction() {}, unwrap: (v: any) => v?.js ?? v },
      Date: class extends Date { static now() { return now; } } };
    const api = runInNewContext(`${source}\n({ reserveClipboard, withClipboardLock, releaseClipboard })`, context);
    api.reserveClipboard("A");
    let waited = false;
    onWait = () => { waited = true; api.withClipboardLock(() => api.releaseClipboard("A")); onWait = () => {}; };
    api.reserveClipboard("B");
    assert.equal(waited, true);
    api.withClipboardLock(() => api.releaseClipboard("A"));
    assert.throws(() => api.reserveClipboard("C"), /busy/i);
    now += 121_000;
    api.reserveClipboard("C");
    api.withClipboardLock(() => api.releaseClipboard("B"));
    assert.throws(() => api.reserveClipboard("D"), /busy/i);
  });
});

it("serializes overlapping save and restore without saving the transient paste", () => {
  const files = new Map<string, string>();
  const snapshots = new Map<string, { items: ReturnType<typeof pasteboardItem>[] }>();
  let current: Clipboard = { items: saved, count: 7 };
  let id = 0;
  let now = 0;
  let wait = () => {};
  const ids = ["00000000-0000-0000-0000-000000000001", "00000000-0000-0000-0000-000000000002", "00000000-0000-0000-0000-000000000003", "00000000-0000-0000-0000-000000000004"];
  let restoreId = ids[0];
  const clipboard = {
    get changeCount() { return current.count; },
    get types() { return nsArray(current.items.flatMap(Object.keys)); },
    get pasteboardItems() { return nsArray(current.items.map(pasteboardItem)); },
    get clearContents() { current = { items: [], count: current.count + 1 }; return undefined; },
    writeObjects(items: ReturnType<typeof pasteboardItem>[]) { current.items = Array.from(items, x => x.values); return true; },
  };
  const $ = Object.assign((value: unknown) => typeof value === "string" ? Object.assign(new String(value), {
    writeToFileAtomicallyEncodingError(path: string) { files.set(path, value); return true; },
  }) : value, {
    NSTemporaryDirectory: () => "/cache/", NSUTF8StringEncoding: 4,
    NSString: { stringWithContentsOfFileEncodingError: (path: string) => ({ isNil: () => !files.has(path), js: files.get(path) }) },
    NSFileManager: { defaultManager: { fileExistsAtPath: (path: string) => files.has(path), removeItemAtPathError: (path: string) => files.delete(path) } },
    creat: () => 1, flock: () => 0, close: () => 0,
    NSUUID: { UUID: { get UUIDString() { return ids[id++]; } } },
    NSProcessInfo: { processInfo: { environment: { objectForKey: () => restoreId } } },
    NSPasteboardItem: { alloc: { get init() { const item = pasteboardItem(); return Object.assign(item, {
      setStringForType(value: string, type: string) { item.values[String(type)] = String(value); return true; },
    }); } } },
    NSPasteboard: { generalPasteboard: clipboard, pasteboardWithName(name: string) {
      const key = String(name);
      if (!snapshots.has(key)) snapshots.set(key, { items: [] });
      const state = snapshots.get(key)!;
      return { get pasteboardItems() { return nsArray(state.items); },
        writeObjects(items: ReturnType<typeof pasteboardItem>[]) { state.items = items; return true; },
        get releaseGlobally() { snapshots.delete(key); return undefined; } };
    } },
    NSThread: { sleepForTimeInterval(seconds: number) { now += seconds * 1000; if (seconds !== 0.5) wait(); } },
  });
  const context = { $, ObjC: { import() {}, bindFunction() {}, unwrap: (v: any) => v?.js ?? (v instanceof String ? String(v) : v) },
    Date: class extends Date { static now() { return now; } } };
  const api = runInNewContext(`${source}\n({ run })`, context);
  api.run(["save", "A"]);
  current = { items: [pasted], count: 8 };
  wait = () => { wait = () => {}; api.run(["restore"]); };
  api.run(["save", "B"]);
  assert.deepEqual(current.items, saved);
  current = { items: [pasted], count: 10 };
  restoreId = ids[1];
  api.run(["restore"]);
  assert.deepEqual(current.items, saved);

  // A crashed after pasting: recover its snapshot before saving the next one.
  api.run(["save", "C"]);
  current = { items: [pasted], count: 12 };
  now += 121_000;
  api.run(["save", "D"]);
  assert.deepEqual(current.items, saved);
  current = { items: [pasted], count: 14 };
  restoreId = ids[3];
  api.run(["restore"]);
  assert.deepEqual(current.items, saved);
});

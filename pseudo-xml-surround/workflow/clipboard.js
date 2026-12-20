ObjC.import('AppKit');
ObjC.bindFunction('creat', ['int', ['char *', 'int']]);
ObjC.bindFunction('chmod', ['int', ['char *', 'int']]);
ObjC.bindFunction('flock', ['int', ['int', 'int']]);
ObjC.bindFunction('close', ['int', ['int']]);

const snapshotPrefix = 'local.kaush.alfred.pseudo-xml-prompt.';
const snapshotCountType = $(snapshotPrefix + 'change-count');
const alfredClippingType = $('com.runningwithcrayons.alfred.clipping');
const transientType = $('org.nspasteboard.TransientType');

// The lock file stays in place: removing it would let processes lock different inodes.
const reservationBase = ObjC.unwrap($.NSTemporaryDirectory()) + 'pseudo-xml-clipboard';
const lockPath = reservationBase + '.lock';
const ownerPath = reservationBase + '.owner';
const leaseMs = 120000;
const waitMs = 3000;

function openLockFile(path) {
  // creat is nonvariadic, unlike open with O_CREAT on arm64 JXA.
  let fd = $.creat(path, 0o600);
  // Repair lock files created without permissions by the old open binding.
  if (fd < 0 && $.chmod(path, 0o600) === 0) fd = $.creat(path, 0o600);
  return fd;
}

function withClipboardLock(action) {
  const fd = openLockFile(lockPath);
  if (fd < 0) throw new Error('Could not open clipboard lock.');
  const deadline = Date.now() + waitMs;
  try {
    while ($.flock(fd, 2 | 4) !== 0) {
      if (Date.now() >= deadline) throw new Error('Clipboard is busy.');
      $.NSThread.sleepForTimeInterval(0.05);
    }
    try { return action(); } finally { $.flock(fd, 8); }
  } finally { $.close(fd); }
}

function clipboardOwner() {
  const fm = $.NSFileManager.defaultManager;
  if (!fm.fileExistsAtPath(ownerPath)) return null;
  const value = $.NSString.stringWithContentsOfFileEncodingError(ownerPath, $.NSUTF8StringEncoding, $());
  if (!value || value.isNil()) throw new Error('Could not read clipboard reservation.');
  let owner;
  try { owner = JSON.parse(ObjC.unwrap(value)); } catch (_) { throw new Error('Invalid clipboard reservation.'); }
  if (typeof owner.id !== 'string' || !Number.isFinite(owner.expires)) {
    throw new Error('Invalid clipboard reservation.');
  }
  return owner;
}

function releaseClipboard(id) {
  const owner = clipboardOwner();
  if (owner && owner.id === id && !$.NSFileManager.defaultManager.removeItemAtPathError(ownerPath, $())) {
    throw new Error('Could not release clipboard reservation.');
  }
}

function reserveClipboard(id) {
  const deadline = Date.now() + waitMs;
  while (true) {
    const reserved = withClipboardLock(() => {
      const owner = clipboardOwner();
      if (owner && owner.expires > Date.now()) return false;
      if (owner) {
        // A crashed invocation may have left its transient paste on the clipboard.
        // Recover its snapshot before allowing another invocation to save.
        const clipboard = $.NSPasteboard.generalPasteboard;
        const snapshot = $.NSPasteboard.pasteboardWithName($(snapshotPrefix + owner.id));
        if (clipboard.types.containsObject(alfredClippingType) && clipboard.types.containsObject(transientType)) {
          const count = Number(clipboard.changeCount);
          restoreClipboard(clipboard, snapshot);
          if (Number(clipboard.changeCount) === count) {
            throw new Error('Could not recover the previous clipboard.');
          }
        }
        snapshot.releaseGlobally;
      }
      const value = JSON.stringify({ id, expires: Date.now() + leaseMs });
      if (!$(value).writeToFileAtomicallyEncodingError(ownerPath, true, $.NSUTF8StringEncoding, $())) {
        throw new Error('Could not reserve clipboard.');
      }
      return true;
    });
    if (reserved) return;
    if (Date.now() >= deadline) throw new Error('Clipboard is busy.');
    $.NSThread.sleepForTimeInterval(0.05);
  }
}

function copyItems(items, start = 0) {
  if (items.isNil()) throw new Error('Could not read the clipboard.');
  const copies = [];
  for (let i = start; i < items.count; i++) {
    const original = items.objectAtIndex(i);
    const copy = $.NSPasteboardItem.alloc.init;
    for (let j = 0; j < original.types.count; j++) {
      const type = original.types.objectAtIndex(j);
      const data = original.dataForType(type);
      if (data.isNil() || !copy.setDataForType(data, type)) {
        throw new Error('Could not copy all clipboard representations.');
      }
    }
    copies.push(copy);
  }
  return copies;
}

function snapshotClipboard(clipboard, snapshot) {
  const count = clipboard.changeCount;
  const copies = copyItems(clipboard.pasteboardItems);
  const metadata = $.NSPasteboardItem.alloc.init;
  if (!metadata.setStringForType($(String(count)), snapshotCountType) ||
      !snapshot.writeObjects($([metadata, ...copies]))) {
    throw new Error('Could not save the clipboard.');
  }
  if (clipboard.changeCount !== count) {
    throw new Error('The clipboard changed while saving it.');
  }
}

function sameItems(items, copies) {
  if (items.isNil() || Number(items.count) !== copies.length) return false;
  return copies.every((copy, i) => {
    const item = items.objectAtIndex(i);
    if (!item.types.isEqualToArray(copy.types)) return false;
    for (let j = 0; j < copy.types.count; j++) {
      const type = copy.types.objectAtIndex(j);
      if (!copy.dataForType(type).isEqualToData(item.dataForType(type))) return false;
    }
    return true;
  });
}

function restoreClipboard(clipboard, snapshot) {
  const items = snapshot.pasteboardItems;
  if (items.isNil() || Number(items.count) === 0) throw new Error('Clipboard snapshot is missing.');
  const savedCount = ObjC.unwrap(items.objectAtIndex(0).stringForType(snapshotCountType));
  if (typeof savedCount !== 'string' || !/^\d+$/.test(savedCount)) {
    throw new Error('Clipboard snapshot is invalid.');
  }

  // Alfred 6's plain-text output declares ownership once, then adds its transient
  // marker without advancing the count. Do not claim any later clipboard write.
  const pasteCount = Number(savedCount) + 1;
  if (Number(clipboard.changeCount) !== pasteCount ||
      !clipboard.types.containsObject(alfredClippingType) ||
      !clipboard.types.containsObject(transientType)) return;

  const pasted = copyItems(clipboard.pasteboardItems);
  const copies = copyItems(items, 1);
  // Alfred schedules Cmd+V before the target app may read the clipboard.
  // Allow time for pasting and caret movement; this does not confirm completion.
  $.NSThread.sleepForTimeInterval(0.5);
  if (!sameItems(clipboard.pasteboardItems, pasted)) return;
  // AppKit has no atomic compare-and-replace. Check immediately before clearing.
  if (Number(clipboard.changeCount) !== pasteCount) return;
  clipboard.clearContents;
  if (copies.length && !clipboard.writeObjects($(copies))) {
    throw new Error('Could not restore the clipboard.');
  }
}

// Alfred hides Run Script errors. Return them as variables so a notification shows them.
function run(args) {
  try {
    return runAction(args);
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    return JSON.stringify({ alfredworkflow: { arg: '', variables: {
      xml_clipboard_saved: 'no',
      xml_error: (args[0] === 'restore' ? 'Could not restore your clipboard: ' : 'Nothing was pasted: ') + message
    }}});
  }
}

function runAction(args) {
  if (args[0] === 'save') {
    const id = ObjC.unwrap($.NSUUID.UUID.UUIDString);
    reserveClipboard(id);
    const snapshot = $.NSPasteboard.pasteboardWithName($(snapshotPrefix + id));
    try {
      withClipboardLock(() => {
        if (clipboardOwner()?.id !== id) throw new Error('Clipboard reservation expired.');
        snapshotClipboard($.NSPasteboard.generalPasteboard, snapshot);
      });
    } catch (error) {
      snapshot.releaseGlobally;
      withClipboardLock(() => releaseClipboard(id));
      throw error;
    }
    return JSON.stringify({ alfredworkflow: {
      arg: args[1] ?? '',
      variables: { xml_clipboard_snapshot: id, xml_clipboard_saved: 'yes' }
    }});
  }
  if (args[0] === 'restore') {
    const id = ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey('xml_clipboard_snapshot'));
    if (typeof id !== 'string' || !/^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/.test(id)) {
      throw new Error('Clipboard snapshot ID is missing or invalid.');
    }
    const snapshot = $.NSPasteboard.pasteboardWithName($(snapshotPrefix + id));
    try {
      withClipboardLock(() => {
        if (clipboardOwner()?.id !== id) return;
        try {
          restoreClipboard($.NSPasteboard.generalPasteboard, snapshot);
        } finally {
          releaseClipboard(id);
        }
      });
    } finally {
      snapshot.releaseGlobally;
    }
    return;
  }
  throw new Error('Expected save or restore.');
}

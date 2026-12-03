#!/usr/bin/env osascript -l JavaScript
"use strict";

ObjC.import("Foundation");

function loadCommonJs(filePath) {
  const nsStr = $.NSString.stringWithContentsOfFileEncodingError(
    filePath,
    $.NSUTF8StringEncoding,
    null
  );
  if (!nsStr || nsStr.isNil()) {
    throw new Error("Could not read module: " + filePath);
  }
  const mod = { exports: {} };
  const fn = new Function("module", "exports", nsStr.js);
  fn(mod, mod.exports);
  return mod.exports;
}

function run(argv) {
  const workflowDir = $.NSFileManager.defaultManager.currentDirectoryPath.js;
  const io = loadCommonJs(workflowDir + "/lib/jxa_io.js");
  const tags = loadCommonJs(workflowDir + "/lib/tags.js");

  const env = io.getEnvMap();
  const targetGlyph = env.target_glyph || "";
  const action = argv && argv.length > 0 ? String(argv[0]).trim() : "";
  if (!targetGlyph || !action) return "";

  const catalog = io.loadCatalog(workflowDir);
  const item = catalog.find((entry) => entry.arg === targetGlyph) || null;
  if (!item) return "";

  const customTagsPath = tags.resolveCustomTagsPath(env, workflowDir);
  const customTags = io.loadCustomTags(customTagsPath);

  let nextMap = customTags;
  if (action.startsWith("add:")) {
    nextMap = tags.addTags(customTags, item, action.slice(4)).map;
  } else if (action.startsWith("remove:")) {
    nextMap = tags.removeTag(customTags, item, action.slice(7)).map;
  } else if (action === "reset") {
    nextMap = tags.resetTags(customTags, item.arg).map;
  } else {
    return "";
  }

  io.saveCustomTags(customTagsPath, nextMap);
  return "";
}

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
  const query = argv && argv.length > 0 ? String(argv[0]) : "";

  const catalog = io.loadCatalog(workflowDir);
  const item = catalog.find((entry) => entry.arg === targetGlyph) || null;
  const customTagsPath = tags.resolveCustomTagsPath(env, workflowDir);
  const customTags = io.loadCustomTags(customTagsPath);

  return JSON.stringify(tags.buildTagEditorItems(item, customTags, query));
}

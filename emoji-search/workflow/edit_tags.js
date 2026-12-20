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
  const item = io.findCatalogItem(catalog, targetGlyph);
  const customTagsPath = io.resolveCustomTagsPath(env, workflowDir);
  let result;
  try {
    result = tags.buildTagEditorItems(item, io.loadCustomTags(customTagsPath), query);
  } catch (error) {
    result = { items: [] };
    env.tag_error = env.tag_error || error.message;
  }
  // save_tags.js passes its failure here, because Alfred hides Run Script errors.
  if (env.tag_error) {
    result.items.unshift({ title: "Could not save tags", subtitle: env.tag_error, valid: false });
  }
  return JSON.stringify(result);
}

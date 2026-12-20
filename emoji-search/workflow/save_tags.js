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
  // The editor reopens after every save; this variable is how a failure reaches it.
  const reply = (error) => JSON.stringify({ alfredworkflow: { arg: "", variables: { tag_error: error } } });
  try {
    save(argv);
    return reply("");
  } catch (error) {
    return reply(error.message);
  }
}

function save(argv) {
  const workflowDir = $.NSFileManager.defaultManager.currentDirectoryPath.js;
  const io = loadCommonJs(workflowDir + "/lib/jxa_io.js");
  const tags = loadCommonJs(workflowDir + "/lib/tags.js");

  const env = io.getEnvMap();
  const targetGlyph = env.target_glyph || "";
  const action = argv && argv.length > 0 ? String(argv[0]).trim() : "";
  if (!targetGlyph || !action) return;

  const catalog = io.loadCatalog(workflowDir);
  const item = io.findCatalogItem(catalog, targetGlyph);
  if (!item) return;

  const customTagsPath = io.resolveCustomTagsPath(env, workflowDir);
  const customTags = io.loadCustomTags(customTagsPath);

  const command = tags.decodeTagAction(action);
  if (!command) return;

  let nextMap = customTags;
  if (command.type === "add") {
    nextMap = tags.addTags(customTags, item, command.value).map;
  } else if (command.type === "remove") {
    nextMap = tags.removeTag(customTags, item, command.value).map;
  } else {
    nextMap = tags.resetTags(customTags, item.arg).map;
  }

  io.saveCustomTags(customTagsPath, nextMap);
}

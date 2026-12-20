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

function run() {
  const workflowDir = $.NSFileManager.defaultManager.currentDirectoryPath.js;
  const io = loadCommonJs(workflowDir + "/lib/jxa_io.js");
  const tags = loadCommonJs(workflowDir + "/lib/tags.js");

  const items = io.loadCatalog(workflowDir);
  const customTagsPath = io.resolveCustomTagsPath(io.getEnvMap(), workflowDir);
  let customTags = {};
  let warning = null;
  try {
    customTags = io.loadCustomTags(customTagsPath);
  } catch (error) {
    warning = {
      title: "Custom tags could not be loaded",
      subtitle: error.message + " · " + customTagsPath,
      valid: false,
    };
  }
  const merged = tags.applyCustomTags(items, customTags);

  return JSON.stringify({ items: warning ? [warning, ...merged] : merged });
}

"use strict";

function getWorkflowDir() {
  return $.NSFileManager.defaultManager.currentDirectoryPath.js;
}

function getEnv(name, fallback) {
  const env = $.NSProcessInfo.processInfo.environment;
  const val = env.objectForKey(name);
  if (!val || val.isNil()) return fallback;
  return val.js;
}

function getEnvMap() {
  return {
    EMOJI_SEARCH_CUSTOM_TAGS_PATH: getEnv("EMOJI_SEARCH_CUSTOM_TAGS_PATH", ""),
    alfred_preferences: getEnv("alfred_preferences", ""),
    alfred_workflow_data: getEnv("alfred_workflow_data", ""),
    alfred_workflow_bundleid: getEnv("alfred_workflow_bundleid", ""),
    target_glyph: getEnv("target_glyph", ""),
  };
}

function readUtf8(filePath) {
  const nsStr = $.NSString.stringWithContentsOfFileEncodingError(
    filePath,
    $.NSUTF8StringEncoding,
    null
  );
  if (!nsStr || nsStr.isNil()) return null;
  return nsStr.js;
}

function writeUtf8Atomic(filePath, content) {
  const fm = $.NSFileManager.defaultManager;
  const parentDir = $(filePath).stringByDeletingLastPathComponent.js;
  if (parentDir && !fm.fileExistsAtPath(parentDir)) {
    const ok = fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(
      parentDir,
      true,
      $(),
      $()
    );
    if (!ok) {
      throw new Error("Could not create directory: " + parentDir);
    }
  }
  const ok = $(content).writeToFileAtomicallyEncodingError(
    filePath,
    true,
    $.NSUTF8StringEncoding,
    $()
  );
  if (!ok) {
    throw new Error("Could not write file: " + filePath);
  }
}

function loadCatalog(workflowDir) {
  const dataDir = workflowDir + "/data";
  const files = ["symbols.json", "emojis.json", "unicode.json"];
  const all = [];
  for (let i = 0; i < files.length; i++) {
    const raw = readUtf8(dataDir + "/" + files[i]);
    if (!raw) throw new Error("Missing catalog file: " + dataDir + "/" + files[i]);
    const parsed = JSON.parse(raw);
    for (let j = 0; j < parsed.length; j++) {
      all.push(parsed[j]);
    }
  }
  return all;
}

function loadCustomTags(filePath) {
  const raw = readUtf8(filePath);
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

function saveCustomTags(filePath, map) {
  const sorted = {};
  const keys = Object.keys(map || {}).sort();
  for (let i = 0; i < keys.length; i++) {
    sorted[keys[i]] = map[keys[i]];
  }
  writeUtf8Atomic(filePath, JSON.stringify(sorted, null, 2) + "\n");
}

module.exports = {
  getWorkflowDir,
  getEnv,
  getEnvMap,
  readUtf8,
  writeUtf8Atomic,
  loadCatalog,
  loadCustomTags,
  saveCustomTags,
};

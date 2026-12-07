"use strict";

const BUNDLE_ID = "kau.sh.alfred.emojisearch";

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

function resolveCustomTagsPath(env, workflowDir) {
  const e = env || {};
  if (e.EMOJI_SEARCH_CUSTOM_TAGS_PATH) {
    return e.EMOJI_SEARCH_CUSTOM_TAGS_PATH;
  }
  const bundleId = e.alfred_workflow_bundleid || BUNDLE_ID;
  if (e.alfred_preferences) {
    return e.alfred_preferences.replace(/\/+$/, "") + "/workflow-data/" + bundleId + "/custom-tags.json";
  }
  if (e.alfred_workflow_data) {
    return e.alfred_workflow_data.replace(/\/+$/, "") + "/custom-tags.json";
  }
  const base = (workflowDir || ".").replace(/\/+$/, "");
  return base + "/custom-tags.json";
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

function findCatalogItem(catalog, targetGlyph) {
  return catalog.find((entry) => entry.arg === targetGlyph) || null;
}

function loadCustomTags(filePath) {
  const raw = readUtf8(filePath);
  if (raw === null) {
    if (!$.NSFileManager.defaultManager.fileExistsAtPath(filePath)) return {};
    throw new Error("Could not read custom tags file");
  }
  if (!raw.trim()) throw new Error("Invalid custom tags file");

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error("Invalid custom tags file");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid custom tags file");
  }
  return parsed;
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
  findCatalogItem,
  loadCustomTags,
  saveCustomTags,
  resolveCustomTagsPath,
};

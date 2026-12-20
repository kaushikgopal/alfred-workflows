"use strict";

const TAGS_PREFIX_RE = /^Tags:\s*/i;

function normalizeTag(raw) {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

function dedupeTags(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const tag = normalizeTag(raw);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function parseTagInput(raw) {
  if (typeof raw !== "string") return [];
  return dedupeTags(raw.split(","));
}

function encodeTagAction(action) {
  if (action.type === "add") return "add:" + action.value;
  if (action.type === "remove") return "remove:" + action.value;
  return "reset";
}

function decodeTagAction(action) {
  if (typeof action !== "string") return null;
  if (action.startsWith("add:")) return { type: "add", value: action.slice(4) };
  if (action.startsWith("remove:")) return { type: "remove", value: action.slice(7) };
  if (action === "reset") return { type: "reset" };
  return null;
}

function extractBuiltInTags(item) {
  if (!item || typeof item.subtitle !== "string") return [];
  if (!TAGS_PREFIX_RE.test(item.subtitle)) return [];
  const rest = item.subtitle.replace(TAGS_PREFIX_RE, "").trim();
  if (!rest) return [];
  const parts = rest.includes(",") ? rest.split(",") : rest.split(/\s+/);
  return dedupeTags(parts);
}

function normalizeOverride(rawOverride) {
  if (!rawOverride) return { add: [], remove: [] };
  if (Array.isArray(rawOverride)) {
    return { add: dedupeTags(rawOverride), remove: [] };
  }
  if (typeof rawOverride === "object") {
    return {
      add: Array.isArray(rawOverride.add) ? dedupeTags(rawOverride.add) : [],
      remove: Array.isArray(rawOverride.remove) ? dedupeTags(rawOverride.remove) : [],
    };
  }
  return { add: [], remove: [] };
}

function resolveTags(item, customTagsMap) {
  const builtIn = extractBuiltInTags(item);
  const rawOverride = customTagsMap && item ? customTagsMap[item.arg] : null;
  const override = normalizeOverride(rawOverride);

  const removedSet = new Set(override.remove);
  const keptBuiltIn = builtIn.filter((t) => !removedSet.has(t));
  const keptSet = new Set(keptBuiltIn);
  const custom = override.add.filter((t) => !keptSet.has(t));
  const effective = keptBuiltIn.concat(custom);

  return {
    builtIn,
    keptBuiltIn,
    custom,
    removed: override.remove,
    effective,
    hasOverrides: override.add.length > 0 || override.remove.length > 0,
  };
}

function applyCustomTagsToItem(item, customTagsMap) {
  if (!customTagsMap || !Object.prototype.hasOwnProperty.call(customTagsMap, item.arg)) {
    return item;
  }
  const { effective, hasOverrides } = resolveTags(item, customTagsMap);
  if (!hasOverrides) return item;

  let subtitle;
  if (TAGS_PREFIX_RE.test(item.subtitle || "")) {
    subtitle = effective.length > 0 ? "Tags: " + effective.join(", ") : "Tags: (none)";
  } else {
    subtitle = effective.length > 0
      ? (item.subtitle || "") + " · Tags: " + effective.join(", ")
      : (item.subtitle || "");
  }

  let match;
  if (typeof item.uid === "string" && item.uid.startsWith("unicode-")) {
    match = effective.length > 0 ? item.match + " " + effective.join(" ") : item.match;
  } else if (typeof item.match === "string" && item.match.includes(" : ")) {
    const prefix = item.match.slice(0, item.match.indexOf(" : "));
    match = effective.length > 0 ? prefix + " : " + effective.join(", ") : prefix;
  } else {
    match = effective.length > 0 ? effective.join(" ") : item.title;
  }

  return Object.assign({}, item, { subtitle, match });
}

function applyCustomTags(items, customTagsMap) {
  return items.map((item) => {
    const merged = applyCustomTagsToItem(item, customTagsMap);
    const codepoints = Array.from(item.arg, (character) =>
      character.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")
    );
    const terms = [item.arg];
    for (const codepoint of codepoints) terms.push("U+" + codepoint, codepoint);
    const match = merged.match || merged.title;
    const missing = terms.filter((term) => !match.includes(term));
    return missing.length > 0
      ? Object.assign({}, merged, { match: match + " " + missing.join(" ") })
      : merged;
  });
}

function setEntry(customTagsMap, glyph, add, remove) {
  const next = Object.assign({}, customTagsMap || {});
  const cleanAdd = dedupeTags(add);
  const cleanRemove = dedupeTags(remove);
  if (cleanAdd.length === 0 && cleanRemove.length === 0) {
    delete next[glyph];
  } else {
    next[glyph] = { add: cleanAdd, remove: cleanRemove };
  }
  return next;
}

function addTags(customTagsMap, item, rawInput) {
  const incoming = parseTagInput(rawInput);
  if (incoming.length === 0) {
    return { map: Object.assign({}, customTagsMap || {}), added: [] };
  }
  const builtInSet = new Set(extractBuiltInTags(item));
  const current = normalizeOverride(customTagsMap && customTagsMap[item.arg]);
  const addList = current.add.slice();
  const removeSet = new Set(current.remove);
  const addSet = new Set(addList);
  const added = [];

  for (const tag of incoming) {
    if (removeSet.has(tag)) {
      removeSet.delete(tag);
      added.push(tag);
      continue;
    }
    if (!builtInSet.has(tag) && !addSet.has(tag)) {
      addList.push(tag);
      addSet.add(tag);
      added.push(tag);
    }
  }

  return {
    map: setEntry(customTagsMap, item.arg, addList, Array.from(removeSet)),
    added,
  };
}

function removeTag(customTagsMap, item, rawTag) {
  const tag = normalizeTag(rawTag);
  if (!tag) {
    return { map: Object.assign({}, customTagsMap || {}), removed: false };
  }
  const builtInSet = new Set(extractBuiltInTags(item));
  const current = normalizeOverride(customTagsMap && customTagsMap[item.arg]);
  let removed = false;

  const nextAdd = current.add.filter((t) => {
    if (t === tag) {
      removed = true;
      return false;
    }
    return true;
  });

  const nextRemove = current.remove.slice();
  if (!removed && builtInSet.has(tag) && !nextRemove.includes(tag)) {
    nextRemove.push(tag);
    removed = true;
  }

  return {
    map: setEntry(customTagsMap, item.arg, nextAdd, nextRemove),
    removed,
  };
}

function resetTags(customTagsMap, glyph) {
  const next = Object.assign({}, customTagsMap || {});
  const changed = Object.prototype.hasOwnProperty.call(next, glyph);
  delete next[glyph];
  return { map: next, changed };
}

function buildTagEditorItems(item, customTagsMap, rawQuery) {
  if (!item) {
    return {
      items: [
        {
          title: "No emoji selected",
          subtitle: "Trigger with ⌘↵ on any emoji or symbol in Emoji Search",
          valid: false,
        },
      ],
    };
  }

  const query = typeof rawQuery === "string" ? rawQuery.trim() : "";
  const resolved = resolveTags(item, customTagsMap);
  const effectiveSet = new Set(resolved.effective);
  const items = [];

  if (query.length > 0) {
    const typed = parseTagInput(query);
    const newTags = typed.filter((t) => !effectiveSet.has(t));
    if (newTags.length > 0) {
      const label = newTags.join(", ");
      items.push({
        title: 'Add "' + label + '" to ' + item.title,
        subtitle: "Press ↵ to save (" + (newTags.length === 1 ? "1 new tag" : newTags.length + " new tags") + ")",
        arg: encodeTagAction({ type: "add", value: newTags.join(",") }),
        valid: true,
        icon: item.icon,
      });
    } else if (typed.length > 0) {
      items.push({
        title: '"' + typed.join(", ") + '" already on ' + item.title,
        subtitle: "Type another tag to add, or press ⌥↵ on a matching tag below to remove it",
        valid: false,
        icon: item.icon,
      });
    }
  } else {
    const count = resolved.effective.length;
    items.push({
      title: item.title + " — " + count + (count === 1 ? " tag" : " tags"),
      subtitle: "Type to add tag(s) (comma-separated) · ⌥↵ on a tag below to remove · Esc to finish",
      valid: false,
      icon: item.icon,
    });
  }

  const filterNeedle = query.toLowerCase();
  const ordered = resolved.custom
    .map((tag) => ({ tag, isCustom: true }))
    .concat(resolved.keptBuiltIn.map((tag) => ({ tag, isCustom: false })));

  for (const entry of ordered) {
    if (filterNeedle && !entry.tag.includes(filterNeedle)) continue;
    items.push({
      title: entry.tag,
      subtitle: (entry.isCustom ? "Custom tag" : "Built-in tag") + " · Hold ⌥↵ to remove",
      valid: false,
      mods: {
        alt: {
          valid: true,
          arg: encodeTagAction({ type: "remove", value: entry.tag }),
          subtitle: 'Remove "' + entry.tag + '" from ' + item.title,
        },
      },
    });
  }

  if (resolved.hasOverrides && (!filterNeedle || "reset".includes(filterNeedle))) {
    const parts = [];
    if (resolved.custom.length > 0) parts.push(resolved.custom.length + " added");
    if (resolved.removed.length > 0) parts.push(resolved.removed.length + " removed");
    items.push({
      title: "Reset tags to defaults",
      subtitle: "Undo " + parts.join(", ") + " for " + item.title,
      arg: encodeTagAction({ type: "reset" }),
      valid: true,
      icon: item.icon,
    });
  }

  return { items };
}

module.exports = {
  normalizeTag,
  parseTagInput,
  extractBuiltInTags,
  normalizeOverride,
  resolveTags,
  applyCustomTagsToItem,
  applyCustomTags,
  addTags,
  removeTag,
  resetTags,
  buildTagEditorItems,
  decodeTagAction,
};

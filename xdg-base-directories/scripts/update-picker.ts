import { readFileSync, writeFileSync } from "node:fs";

const workflow = new URL("../workflow/", import.meta.url);
const definitions = readFileSync(new URL("xdg_directories.psv", workflow), "utf8");
const items = definitions.trimEnd().split("\n").map((line) => {
  const [name, fallback, description] = line.split("|");
  const arg = `$${name}`;
  return { title: arg, subtitle: `${fallback ? `~/${fallback}` : "No default"} — ${description}`, arg };
});
const itemsXml = JSON.stringify(items)
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;");

const plist = new URL("info.plist", workflow);
const source = readFileSync(plist, "utf8");
const picker = /(<key>items<\/key>\s*<string>)[^\n]*(<\/string>)/g;
if ([...source.matchAll(picker)].length !== 1) throw new Error("Expected one static List Filter in info.plist");
writeFileSync(plist, source.replace(picker, (_, start: string, end: string) => start + itemsXml + end));

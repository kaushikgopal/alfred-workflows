import type { Phrase } from "./phrases.ts";
import type { AlfredItem } from "./merge.ts";

function escape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function article(title: string): string {
  return `https://en.wiktionary.org/wiki/${encodeURIComponent(title.replaceAll(" ", "_"))}#English`;
}

export function preview(phrase: Phrase): string {
  const { title, kind, definitions, example, source } = phrase;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${escape(title)}</title>
<style>
:root { color-scheme: light dark; --secondary: #555; --link: #064da5; }
@media (prefers-color-scheme: dark) { :root { --secondary: #bbb; --link: #8dc4ff; } }
body { margin: 0 1em; padding: .5em 1em; color: CanvasText; background: Canvas;
  font: 12pt/1.5 ui-serif, Georgia, serif; max-width: 65ch; overflow-wrap: anywhere; }
h1 { font-size: 1.6em; line-height: 1.2; margin: 0; }
em, footer { color: var(--secondary); } ol { padding-left: 1.3em; }
li + li { margin-top: .5em; } footer { font: 13px/1.5 system-ui; margin-top: 24px; }
a { color: var(--link); }
</style><body><h1>${escape(title)}</h1><em>${escape(kind)}</em>
<ol>${definitions.map((d, i) => `<li>${escape(d)}${i === 0 && example ? `<br><em>${escape(example)}</em>` : ""}</li>`).join("")}</ol>
<footer><a href="${article(title)}">Wiktionary contributors</a>${source === "Wiktionary" ? "" : ` via ${escape(source)}`} · Adapted under <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a></footer></body></html>`;
}

export function phraseItem(phrase: Phrase, previewPath?: string): AlfredItem & { uid: string } {
  const { title, kind, definitions, source } = phrase;
  const arg = article(title);
  const copy = [title, ...definitions].join("\n\n");
  return {
    uid: arg,
    title,
    arg,
    valid: true,
    subtitle: `${kind} · ${definitions[0] ?? "Open in Wiktionary"}`,
    quicklookurl: previewPath ?? arg,
    text: { copy, largetype: copy },
    mods: {
      cmd: { valid: true, arg: title, subtitle: `Paste “${title}”` },
      ctrl: { valid: true, arg, subtitle: source },
    },
  };
}

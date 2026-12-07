# Pseudo XML Surround Snippet

Prompt for XML-like tag names and paste an opening/closing tag block into the frontmost app with your cursor placed inside, while preserving your clipboard.

## Usage

Insert a matching `<tag>…</tag>` block (or separate opening and closing tags) via the `xml;;` keyword, or expand directly while typing via the `xml;;` and `xmlb;;` Snippet Triggers.

![Pseudo XML Surround Snippet prompting for a tag in Alfred](images/pseudo-xml-demo.png)
*[Watch demo video](images/pseudo-xml-demo.mp4)*

- **`xml;;` (Single Tag):** Type a tag name without angle brackets and press `↩` to paste `<tag>\n|\n</tag>` with the cursor inside.
- **`xmlb;;` (Opening + Closing Tag):** Prompt separately for an opening tag (e.g., with attributes) and a closing tag.
- Your previous clipboard contents are saved before pasting and restored automatically afterward.

## Setup

- Runs natively on macOS JavaScript (JXA) with no external dependencies.
- Open **Configure Workflow** in Alfred to customize the `xml;;` keyword, or adjust the Snippet Triggers (`xml;;` / `xmlb;;`) inside the workflow editor if you use shared snippet affixes.

## Install

Download [`pseudo-xml-surround.alfredworkflow`](https://github.com/kaushikgopal/alfred-workflows/releases/latest/download/pseudo-xml-surround.alfredworkflow) and double-click to import it into Alfred.

Or package locally from this repo:

```fish
./scripts/pack.sh pseudo-xml-surround
```

# Alfred Workflows

## Layout

Modern workflows live under `<slug>/workflow/` (with optional `<slug>/tests/`) so scripts, Alfred 6 UI JSON (`.alfredui/`), and `info.plist` stay diffable in git.

## Workflow design

Prefer native Alfred features over custom code. Show every outcome in Alfred: Alfred hides Run Script errors unless its debugger is open, so catch failures at each entry point and return them as a Script Filter item, an Alfred UI status, or a notification. Use Script Filter queue settings for debouncing and `rerun` with session variables for progressive results. Keep each workflow independently installable; reuse logic within its `workflow/` directory, not through runtime imports from sibling workflows.

## What to Track vs. Omit

- **Track:** `workflow/info.plist`, workflow scripts, `.alfredui/` packages, custom icons, and tests.
- **Omit:** packaged `*.alfredworkflow` archives (built by CI and published to the rolling `latest` GitHub Release), runtime `prefs.plist`, `__pycache__/`, `.DS_Store`, upstream Alfred Gallery screenshots (`images/about/`), and multi-megabyte upstream or regeneratable asset dumps (such as `emoji-search`'s upstream emoji PNGs and generated Unicode SVGs).

## Packaging a Workflow

GitHub Actions builds fresh `<slug>.alfredworkflow` archives for every `<slug>/workflow/` directory on each push to `master` and publishes them to the rolling `latest` GitHub Release; do not commit generated archives.

To package any `<slug>/workflow/` directory locally with `./scripts/pack.sh`:

```fish
./scripts/pack.sh media-optimize-convert
./scripts/pack.sh text-transformer
```

Double-click the generated `.alfredworkflow` (or `open <file>`) for a first import into Alfred 6.

To update installed workflows from this repo, use `./scripts/install.sh` (all workflows) or `./scripts/install.sh <slug>`. It copies files over the installed folder and keeps `prefs.plist`. Opening an archive can fail to replace an existing install on Alfred 6.

## Validation

Before committing workflow changes:

```fish
plutil -lint <slug>/workflow/info.plist
npm run typecheck
npm test
```

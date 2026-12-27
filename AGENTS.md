# Alfred Workflows

## Layout

Modern workflows live under `<slug>/workflow/` (with optional `<slug>/tests/`) so scripts, Alfred 6 UI JSON (`.alfredui/`), and `info.plist` stay diffable in git.

## Workflow design

Prefer native Alfred features over custom code. Show every outcome in Alfred: Alfred hides Run Script errors unless its debugger is open, so catch failures at each entry point and return them as a Script Filter item, an Alfred UI status, or a notification. Use Script Filter queue settings for debouncing and `rerun` with session variables for progressive results. Keep each workflow independently installable; reuse logic within its `workflow/` directory, not through runtime imports from sibling workflows.

## What to Track vs. Omit

- **Track:** `workflow/info.plist`, workflow scripts, `<slug>/src-blood/` sources, `.alfredui/` packages, custom icons, and tests.
- **Omit:** compiled Blood binaries (`<slug>/workflow/bin/<slug>`, built via `./scripts/build-blood.sh` and CI), packaged `*.alfredworkflow` archives (built by CI and published to the rolling `latest` GitHub Release), runtime `prefs.plist`, `__pycache__/`, `.DS_Store`, upstream Alfred Gallery screenshots (`images/about/`), and multi-megabyte upstream or regeneratable asset dumps (such as `emoji-search`'s upstream emoji PNGs and generated Unicode SVGs).

## Packaging a Workflow

GitHub Actions builds fresh `<slug>.alfredworkflow` archives for every `<slug>/workflow/` directory on each push to `master` and publishes them to the rolling `latest` GitHub Release; do not commit generated archives.

To package any `<slug>/workflow/` directory locally with `./scripts/pack.sh`:

```fish
./scripts/pack.sh media-optimize-convert
./scripts/pack.sh text-transformer
```

Double-click the generated `.alfredworkflow` (or `open <file>`) for a first import into Alfred 6.

## Installing Changes

After changing a workflow and passing validation, update the user's Alfred install yourself; do not hand them `open` commands:

```fish
./scripts/install.sh <slug>   # one workflow
./scripts/install.sh          # every workflow
```

- Bump the workflow's `version` in `info.plist` first, so the installed version shows the change.
- The script finds the install by bundle ID, mirrors `<slug>/workflow/` into it, and keeps `prefs.plist` (the user's configuration). It removes installed files the repo no longer has.
- A workflow that is not installed yet is opened for the user to import once.
- Do not use `open <archive>` to update an existing install: Alfred 6 can fail to replace it.
- To test the script itself, set `ALFRED_PREFERENCES` to a scratch folder containing `workflows/`.

## Validation

Before committing workflow changes:

```fish
./scripts/build-blood.sh --check --test
plutil -lint <slug>/workflow/info.plist
npm run typecheck
npm test
```

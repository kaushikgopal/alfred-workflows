# XDG Base Directories

Quickly look up and paste standard XDG Base Directory environment variable names (`$XDG_CONFIG_HOME`, `$XDG_DATA_HOME`, `$XDG_CACHE_HOME`, `$XDG_STATE_HOME`, `$XDG_BIN_HOME`, `$XDG_RUNTIME_DIR`) with their conventional paths and meanings.

## Usage

Browse and paste a literal XDG Base Directory variable name via the `xdg` keyword, or trigger it inline while typing via the `xdg;;` Snippet Trigger.

![XDG Base Directories list in Alfred](images/xdg-demo.png)
*[Watch demo video](images/xdg-demo.mp4)*

- `↩` Paste the selected variable name (e.g., `$XDG_CONFIG_HOME`) into the frontmost app.
- `⌘↩` Open the corresponding directory in Finder (creates it first if it doesn't exist; respects custom `XDG_*` environment variables when set, and notifies if `$XDG_RUNTIME_DIR` is unset).

## Setup

- Zero external dependencies.
- Open **Configure Workflow** in Alfred to customize the `xdg` keyword, or adjust the `xdg;;` Snippet Trigger in the workflow editor if you use shared snippet affixes.

## Install

Download [`xdg-base-directories.alfredworkflow`](https://github.com/kaushikgopal/alfred-workflows/releases/latest/download/xdg-base-directories.alfredworkflow) and double-click to import it into Alfred.

Or package locally from this repo:

```fish
./scripts/pack.sh xdg-base-directories
```

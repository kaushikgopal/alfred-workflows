# App Uninstaller

Cleanly uninstall macOS applications and their leftover preferences, caches, containers, launch agents, and extensions directly from Alfred 6—no third-party uninstaller app or unsigned binary required.

Uses Alfred 6's native Alfred UI to list installed apps and preview every associated leftover file and size before moving them safely to Trash.

## Usage

Search installed macOS applications and inspect their leftover files via the `uninstall` keyword, or select any `.app` via the Universal Action.

![App Uninstaller Alfred 6 UI previewing CleanShot X leftovers](images/uninstall.png)
*[Watch demo video](images/uninstall.mp4)*

Inside the native Alfred 6 review window (`uninstall.alfredui`):
- Review every discovered item with category, path, size, and match reason.
- Toggle **Include leftovers** (or keep settings and trash only the `.app`).
- Automatically detects running apps (**Quit app first**) and Homebrew Cask installs (**Unlink Homebrew Cask**).
- Press **`↩︎`** (or **`⌘↩`**) to move all selected items safely to the macOS **Trash** via Finder (reversible, with Touch ID/password prompt for `/Library` items).
- Press **`⌘R`** to rescan.

## Setup

- **Alfred 6:** Uses a native `.alfredui` preview window.
- **Full Disk Access:** Grant Alfred Full Disk Access in *System Settings → Privacy & Security → Full Disk Access* so it can inspect sandboxed `~/Library/Containers` and `~/Library/Group Containers`.
- **Safety:** SIP-protected macOS apps (`/System/...`) and Alfred itself are blocked from uninstall. Apps that install kernel/system extensions or root `LaunchDaemons` are flagged with a warning in the preview.

## Install

Download [`app-uninstaller.alfredworkflow`](https://github.com/kaushikgopal/alfred-workflows/releases/latest/download/app-uninstaller.alfredworkflow) and double-click to import it into Alfred 6.

Or package locally from this repo:

```fish
./scripts/pack.sh app-uninstaller
```

Or symlink for local development:

```fish
ln -s ~/dev/oss/alfred-workflows/app-uninstaller/workflow \
  "$HOME/Library/Application Support/Alfred/Alfred.alfredpreferences/workflows/user.workflow.kaush-app-uninstaller"
```

## Run tests

```fish
node --test ~/dev/oss/alfred-workflows/app-uninstaller/tests/app_uninstaller.test.ts
```

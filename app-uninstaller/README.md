# App Uninstaller (Alfred 6 Workflow)

Cleanly uninstall macOS applications and their leftover files (preferences, caches, application support, containers, group containers, saved state, logs, launch agents, and extensions) directly from Alfred 6—no third-party uninstaller app or unsigned binary required.

## Usage

1. **Keyword (`uninstall`):** Type `uninstall` in Alfred to search installed apps in `/Applications`, `/Applications/Utilities`, and `~/Applications`, then press `↩︎` to inspect leftovers.
2. **Universal Action (`Uninstall Application`):** Select any `.app` in Alfred or Finder, trigger Universal Actions, and choose **Uninstall Application**.

Inside the native Alfred 6 review window (`uninstall.alfredui`):
- Review every discovered item with category, path, size, and match reason.
- Toggle **Include leftovers** (or keep settings and trash only the `.app`).
- Automatically detects running apps (**Quit app first**) and Homebrew Cask installs (**Unlink Homebrew Cask**).
- Press **`↩︎`** (or **`⌘↩`**) to move all selected items safely to the macOS **Trash** via Finder (reversible, with Touch ID/password prompt for `/Library` items).
- Press **`⌘R`** to rescan.

## Permissions & Notes

- **Full Disk Access:** Grant Alfred Full Disk Access in *System Settings → Privacy & Security → Full Disk Access* so it can inspect sandboxed `~/Library/Containers` and `~/Library/Group Containers`.
- **System / Protected Apps:** SIP-protected macOS apps (`/System/...`) and Alfred itself are blocked from uninstall.
- **Vendor Uninstallers:** Apps that install kernel/system extensions or root `LaunchDaemons` are flagged with a warning in the preview.

## Install

Double-click `App Uninstaller.alfredworkflow` to import it into Alfred 6, or symlink for local development:

```fish
ln -s ~/dev/oss/alfred-workflows/app-uninstaller/workflow \
  "$HOME/Library/Application Support/Alfred/Alfred.alfredpreferences/workflows/user.workflow.kaush-app-uninstaller"
```

## Run tests

```fish
node --test ~/dev/oss/alfred-workflows/app-uninstaller/tests/app_uninstaller.test.ts
```

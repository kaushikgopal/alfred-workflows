# App Uninstaller

Cleanly uninstall macOS applications and their leftover preferences, caches, containers, launch agents, and extensions directly from Alfred 6.

When [Mole](https://mole.fit) (`mo`) is installed, the workflow hands off to `mo uninstall` in your configured Terminal for deeper leftover cleanup and launch-service teardown. Otherwise, it opens Alfred 6's native review window and moves selected items to Trash via Finder.

## Usage

Search installed macOS applications via the `uninstall` keyword, or select any `.app` via the Universal Action.

- **`↩︎`:** Uses `mo uninstall` in your configured Terminal (*Alfred Preferences → Features → Terminal*) when Mole is installed; otherwise opens the built-in Alfred 6 review window.
- **`⌥↩`:** Always opens the built-in Alfred 6 review window (`uninstall.alfredui`).

![App Uninstaller Alfred 6 UI previewing CleanShot X leftovers](images/uninstall.png)
*[Watch demo video](images/uninstall.mp4)*

Inside the native Alfred 6 review window (`uninstall.alfredui`):
- Review every discovered item with category, path, size, and match reason.
- Toggle **Include leftovers** (or keep settings and trash only the `.app`).
- Automatically detects running apps (**Quit app first**) and Homebrew Cask installs (**Unlink Homebrew Cask**).
- Press **`↩︎`** (or **`⌘↩`**) to move all selected items safely to the macOS **Trash** via Finder (reversible, with Touch ID/password prompt for `/Library` items).
- Press **`⌘R`** to rescan.

## Configuration

Configure the workflow in Alfred under **Configure Workflow…**:

- **Keyword:** Trigger keyword (default: `uninstall`).
- **Uninstall Engine:** `Auto` (use Mole when installed, else built-in UI) or `Built-in Alfred UI only`.
- **Mole Data Mode:** Mole's default (own app data selected; press `D` in Mole to customize), `--with-data`, or `--keep-data`.

## Setup

- **Alfred 6:** Uses a native `.alfredui` preview window for the built-in engine.
- **Mole (optional):** Install `mo` (for example, `brew install mole`) and configure your preferred terminal in *Alfred Preferences → Features → Terminal*. Apps outside Mole's standard scan roots (such as `~/Downloads`) or with names containing `'` or `\` automatically fall back to the built-in UI.
- **Full Disk Access:** Grant Alfred Full Disk Access in *System Settings → Privacy & Security → Full Disk Access* so the built-in scanner can inspect sandboxed `~/Library/Containers` and `~/Library/Group Containers`.
- **Safety:** SIP-protected macOS apps (`/System/...`) and Alfred itself are blocked from uninstall before either engine runs. Apps that install kernel/system extensions or root `LaunchDaemons` are flagged with a warning in the built-in preview.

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

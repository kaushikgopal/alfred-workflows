# NATO Spelling

Type `nato` followed by text in Alfred. For example, `nato Kk7` shows:

- K — Kilo
- K — Kilo
- 7 — Seven

Press Return on any row to see **Kilo Kilo Seven** in Large Type. Spaces appear as `␣ — Space`. Punctuation stays as typed.

## Installation

If you cloned this repository, build the package first using the commands below. Double-click `nato/nato.alfredworkflow` to import it into Alfred with Powerpack. The workflow runs offline. The package includes a native executable, so you don’t need Blood to run it.

## Build from source

With Blood 0.0.25 installed, run these commands from the repository root to build for Apple silicon (arm64):

```fish
./scripts/build-blood.sh --check --test nato
./scripts/pack.sh nato
```

For both Apple silicon and Intel Macs, run `./scripts/pack.sh --universal nato`. If you build separately, pass `--universal` to both commands.

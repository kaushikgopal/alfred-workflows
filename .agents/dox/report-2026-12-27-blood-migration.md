- Migrated 5 of 8 Alfred workflows to Blood `0.0.25` (2026-12-27, macOS Apple Silicon arm64 host, universal `arm64 + x86_64` binaries via `lipo`)
- Removed the runtime `node` dependency across the entire repo and dropped the external `mole` (`mo`) Terminal handoff in `app-uninstaller`
- Hot-path latency dropped `2.5×` to `27.4×` across the 5 migrated workflows (`2.7 ms` to `5.3 ms` for pure-Blood paths)
- Zipped `.alfredworkflow` archives grew by `+410 KB` to `+1.25 MB` with universal binaries (`+202 KB` to `+587 KB` for `arm64`-only)
- Validation passed on all 8 workflows: `63/63` Blood unit tests, `297/297` Node integration tests, `0` TypeScript errors, `8/8` `plutil -lint` checks

## Blog draft: I moved five Alfred workflows to Blood

| Workflow | Previous → Blood version | Download size | Median runtime | Speedup |
| --- | --- | ---: | ---: | ---: |
| Emoji Search | `26.3` → `26.4` | 685 KB → 1.10 MB | 52.0 → 4.4 ms | 11.8× |
| App Uninstaller | `1.2.1` → `2.0.0` | 85 KB → 897 KB | 84.8 → 4.9 ms | 17.5× |
| Text Transformer | `26.2` → `26.3` | 31 KB → 517 KB | 32.9 → 5.3 ms | 6.2× |
| Define Word | `1.4.4` → `2.0.0` | 437 KB → 1.36 MB | 119.4 → 47.5 ms | 2.5× |
| Media Optimize & Convert | `1.1.1` → `2.0.0` | 95 KB → 1.35 MB | 74.9 → 2.7 ms | 27.4× |

I rewrote five of my eight [Alfred workflows](https://github.com/kaushikgopal/alfred-workflows) in [Blood](https://github.com/anomalyco/blood). None of the eight needs Node to run anymore. The downloads grew because they now ship binaries for both Apple Silicon and Intel. And that 27.4× is for the media filter, not the conversion itself.

Alfred runs Emoji Search on every keystroke. In a separate test, I ran the same search 100 times per implementation on my M4:

| Implementation | Average runtime |
| --- | ---: |
| Swift | 25.7 ms |
| Go | 9.7 ms |
| Blood | 4.5 ms |

## Pilot benchmark: JXA vs Swift vs Go vs Blood

Tested on `emoji-search` (`list` path: read 3 JSON files totaling 988 KB, merge custom tags and Unicode codepoint terms across 4,553 items, emit 1.05 MB JSON to stdout). All four implementations matched item-for-item across default, custom-tag, and corrupt-tag inputs. Measured on Apple Silicon macOS across 25 runs after 3 warmups with full stdout capture (`2026-12-27`).

| Implementation | Median (p95) | Speedup vs JXA | arm64 binary | Zip delta | Clean build | Source LOC |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| JXA (`osascript`) | `51.7 ms` (`52.6`) | `1.0×` | `0 KB` | `+0 KB` (`685 KB` base) | — | ~250 |
| Swift `6.4` (`-O`, stripped) | `24.8 ms` (`25.2`) | `2.1×` | `98 KB` | `+25 KB` | `1.43 s` | `389` |
| Go `1.27` (`-s -w`) | `9.5 ms` (`9.7`) | `5.4×` | `2,469 KB` | `+1,050 KB` | `1.73 s` | `366` |
| Blood `0.0.25` (release) | `4.1 ms` (`4.2`) | `12.7×` | `360 KB` | `+157 KB` | `0.70 s` | `768` |

Why each landed where it did:

- Blood `0.0.25` — links only `/usr/lib/libSystem.B.dylib`, carries no garbage collector, and runs a single-pass streaming `std.json.Pull` parser over reused `std.bytes.Bytes` buffers (`4.8 ms` with a simpler `Cursor` pass before streaming optimization)
- Go `1.27` — links `libSystem` and `libresolv`, stays compact in code (`366` LOC via `encoding/json`), but its static runtime adds `+1.03 MB` compressed to every archive
- Swift `6.4` — links 10 built-in macOS dylibs (`Foundation`, `libswiftCore`, `libobjc`), keeping the binary tiny (`98 KB`), while dyld startup plus `JSONDecoder`/`JSONEncoder` overhead adds ~20 ms
- JXA (`osascript`) — zero binary overhead and ships with macOS, but pays a ~50 ms cold-start and JSON parse floor on every keystroke

### Rerun: 100 timed runs per implementation (2026-12-27)

| Implementation | Arithmetic mean (ms) | Median (ms) | p95 (ms) | Sample SD (ms) |
| --- | ---: | ---: | ---: | ---: |
| Swift 6.4 | 25.656 | 25.673 | 26.127 | 0.301 |
| Go 1.27.5 | 9.720 | 9.700 | 10.039 | 0.189 |
| Blood 0.0.25 | 4.476 | 4.472 | 4.685 | 0.119 |

- These are new measurements on an Apple M4 running macOS 27.0.1. The original 25-run samples were unavailable.
- Swift (`82da77c`) and Go (`dee26d7`) used the pilot arm64 binaries. Git omitted the Blood pilot binary, so this run used an arm64 release build from the full migration (`e85319d`).
- All three read the same three catalog files from `e85319d` with no custom tags. Swift and Go list by default; Blood took the `list` argument.
- After 3 warmups each, 100 rounds ran one process at a time, rotating the order: Swift/Go/Blood, Go/Blood/Swift, Blood/Swift/Go.
- Python’s `perf_counter_ns()` measured wall time around `subprocess.run`, including startup, full stdout capture and exit. All 309 processes exited successfully with empty stderr. Outside the timer, every parsed JSON result matched, including all 4,553 items in order.
- No timed runs excluded. Median averages ranks 50 and 51; p95 uses nearest rank (95th smallest); sample standard deviation uses divisor 99.

<details>
<summary>Raw times in nanoseconds, one row per timed round</summary>

```csv
Swift,Go,Blood
25798834,9680792,4339167
25904167,9698875,4331917
25266000,9742250,4520167
25636959,9786583,4501291
25408292,9259708,4149583
25564917,9902750,4428041
26328625,9618750,4395209
25788041,9719041,4639042
25374208,9561541,4605625
25735875,9826125,4312792
25827625,9594292,4466458
25724125,9698291,4460292
25663958,9655250,4269916
25590584,9496208,4539958
25429042,9720833,4477166
25500625,10029250,4785541
25259375,9572167,4446709
25372125,9635084,4526833
26034625,9680583,4346000
25494500,9875542,4519958
26175959,9830584,4511459
25675750,9709250,4360834
25805291,9649125,4352291
25270166,9697875,4480583
25150917,9795125,4626500
25489375,9816541,4517500
26242208,10256042,4446666
25918500,9914333,4539750
25405208,9501625,4448167
25988500,9888875,4582208
25940833,9854375,4425667
25415750,9756667,4470833
25557875,9404625,4726500
26978041,10104916,4430333
25579291,9604417,4399667
25719166,9804167,4759000
25776459,9871417,4378083
25722333,9661375,4402875
25706083,9471416,4483958
25592583,9807625,4394542
25309250,9249167,4396791
25336959,10034500,4657833
25788625,9885333,4546625
25633833,9591875,4599166
25310875,9570333,4440959
25318833,9743958,4338916
25607417,9600458,4404042
25314292,9759292,4358958
25760167,9825667,4403917
25426459,9600500,4385291
25552958,10142541,4407792
25148041,9866166,4473000
25525375,9537500,4283375
25523666,9565958,4535875
25767167,9754166,4355792
25742958,9593583,4303000
25596291,9679792,4517625
25892208,9811334,4468250
25138959,9582542,4302459
25806084,10087791,4656458
25876500,9798750,4549250
26110542,9688541,4462500
25589500,9487084,4639917
25263125,9574875,4733166
24759667,9533541,4549500
25642334,9655792,4597250
25801833,9544000,4407708
25996792,9385625,4388750
25679542,9749500,4557333
25747167,9936208,4344042
25285750,9540792,4517166
25299834,9943375,4579875
25669417,10012875,4402875
25424750,10038750,4336292
25690667,9717333,4473750
25847583,9677250,4522041
25197458,9579208,4460458
25701333,9698250,4671583
25735000,9733167,4475083
25757417,9533916,4537583
25658959,9613333,4535000
25606250,10185542,4350708
25638334,9424583,4599625
25507125,9749334,4488125
26140959,9937125,4369917
25786750,9516459,4564000
25738917,9604750,4685375
25953125,9678084,4501958
25698042,9896833,4438667
25839542,9653959,4708292
25421167,9777083,4403875
25731833,9453834,4495000
25595834,9554083,4632334
25686083,9783791,4486834
25696541,9526917,4385375
25461583,9809083,4549208
25984250,9845958,4241959
25798875,9977375,4451042
26091667,9701917,4345417
26127167,9805333,4526250
```

</details>

## Full migration: speed and package size

All five migrated workflows compile to universal `arm64 + x86_64` Mach-O binaries via `scripts/build-blood.sh --universal`. Timings compare `master` against the universal Blood binaries over 12 runs after 2 warmups (`2026-12-27`).

| Workflow | Version | Before (median) | After (median) | Speedup | Before zip | arm64 bin / zip | Universal bin / zip | Zip delta (univ) | Blood source |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `emoji-search` | `26.3` → `26.4` | `52.0 ms` (JXA) | `4.4 ms` (`list`) | `11.8×` | `685.4 KB` | `473.6 KB` / `887.6 KB` | `921.6 KB` / `1,095.3 KB` | `+409.9 KB` | 4 files, 1,735 LOC |
| `app-uninstaller` | `1.2.1` → `2.0.0` | `84.8 ms` (Node TS) | `4.9 ms` (`list`) | `17.5×` | `84.8 KB` | `848.5 KB` / `468.5 KB` | `1,728.5 KB` / `897.0 KB` | `+812.2 KB` | 10 files, 3,449 LOC |
| `text-transformer` | `26.2` → `26.3` | `32.9 ms` (JXA) | `5.3 ms` shim (`2.7 ms` direct) | `6.2×` | `30.7 KB` | `492.5 KB` / `260.9 KB` | `1,036.5 KB` / `517.0 KB` | `+486.3 KB` | 8 files, 1,557 LOC |
| `define-word` | `1.4.4` → `2.0.0` | `119.4 ms` (Node TS) | `47.5 ms` (`define`) | `2.5×` | `436.6 KB` | `961.9 KB` / `879.7 KB` | `1,969.9 KB` / `1,360.0 KB` | `+923.5 KB` | 18 files, 4,116 LOC |
| `media-optimize-convert` | `1.1.1` → `2.0.0` | `74.9 ms` (Node TS) | `2.7 ms` (`filter`) | `27.4×` | `94.8 KB` | `1,269.1 KB` / `681.4 KB` | `2,645.1 KB` / `1,346.5 KB` | `+1,251.7 KB` | 22 files, 6,777 LOC |

Notes on specific measurements:

- `define-word` — the `47.5 ms` total includes ~44 ms spent inside Apple's `DictionaryServices` helper (`DefineWord`); the Blood wrapper itself starts in `2.9 ms` versus ~75 ms for Node TS
- `text-transformer` — `sha256Encode` dropped from `109.5 ms` (JXA shelling out) to `2.6 ms` in-process (`41×` faster); trimming `$(cd "$(dirname "$0")" && pwd)` out of the `/bin/sh` shim cut ~2 ms of shell subshell overhead
- `emoji-search` — `edit-tags` dropped to `2.3 ms` median alongside `list` at `4.4 ms`
- `media-optimize-convert` — `2.7 ms` measures the empty/metadata filter path; real transcoding still runs inside `sips`, `ffmpeg`, `cwebp`, `magick`, and `oxipng`

## What changed per workflow

### Migrated to Blood

- `emoji-search` (`emoji-search/src-blood/`) — replaced `emoji.js`, `edit_tags.js`, `save_tags.js`, and `workflow/lib/*.js` with one binary (`list`, `edit-tags`, `save-tags`); wired all 4 `info.plist` hooks including Grid View; left build-time icon scripts (`generate-unicode.py`, `*.swift`) intact
- `app-uninstaller` (`app-uninstaller/src-blood/`) — replaced 12 TypeScript files, `run_node.sh`, and the external `mole` (`mo`) Terminal routing with one zero-FFI binary (`list`, `ui`); folded in Mole's broader discovery paths (`/Applications`, `~/Applications`, `/Library/Input Methods`, `~/Library/Input Methods`, `/Volumes/*/Applications` while skipping `/Volumes/Macintosh HD` aliases to `/`); kept the 36-location leftover scan, entitlements/shared-group warnings, Caskroom symlink safety, single-claim retry receipts, and Finder Trash via `osascript`
- `define-word` (`define-word/src-blood/`) — replaced 11 TypeScript files with one binary (`define`, `phrase`, `fetch-datamuse`); kept `DefineWord` for macOS `DictionaryServices`; routed all HTTPS fetches (Wiktionary, Datamuse, Free Dictionary) through `/usr/bin/curl` instead of Blood's unaudited TLS stack; implemented pure-Blood Double Metaphone sharded indexing and FIPS 180-4 SHA-256 preview cache naming
- `media-optimize-convert` (`media-optimize-convert/src-blood/`) — replaced 19 TypeScript files with one binary (`convert-filter`, `convert-action`, `optimize-action`, `ui`); runs bounded parallel probing via `std.sys.run_capture_batch`; includes a pure-Blood lossless PDF writer using `std.compress.deflate` alongside native tool invocations (`sips`, `ffmpeg`, `cwebp`, `gif2webp`, `magick`, `oxipng`, `pdfimages`, `pdftoppm`, `gs`, `qpdf`)
- `text-transformer` (`text-transformer/src-blood/`) — replaced the JXA `text-transformer.alfredui/transform` engine with a Blood binary linking a small C bridge (`c/cf_bridge.c`) to `CoreFoundation` and `libicucore` for all 28 `CFStringTransform` transforms, exact `\p{L}`/`\p{N}` classification, and XML escaping; kept `transform` as a 2-line `/bin/sh` `exec` shim

### Kept on JXA or shell

- `world-time` — relies on macOS ICU/IANA `Intl.DateTimeFormat` for DST gap/fold math across 400+ zones; Blood has no built-in IANA tzdata formatter
- `pseudo-xml-surround` — 48 KB JXA script whose entire job is snapshotting every `AppKit` `NSPasteboardItem` representation
- `xdg-base-directories` — 28 KB static list filter and 1-line shell opener

### Media codecs in Blood's `pkg/`

Checked `pkg.sig` in Blood `0.0.25` to see if `media-optimize-convert` could replace external encoders:

- `pkg/image` ships SIMD decoders/encoders for JPEG, PNG, GIF, and WebP plus `image.probe` and `image.resize`, and `pkg/pdf` ships a PDF lexer/parser
- `pkg/ffv1` is lossless archival video only; no H.264, VP9, AV1, AAC, Opus, AVIF, HEIC, or TIFF encoders exist
- External tools stay for encoding because `oxipng`, `libwebp`, `sips`, and `ffmpeg` beat pure encoders on compression ratio, video support, animated WebP, and Display P3 ICC profile preservation
- Future opportunity: `image.probe` and `pkg/pdf` could replace per-file `sips`/`ffprobe`/`mdls` subprocess spawns during multi-file Finder batch probing

## Build and CI architecture

```text
<slug>/src-blood/*.blood
        │
        ▼ scripts/build-blood.sh [--check] [--test] [--universal]
        ├── aarch64-apple-darwin ─┐
        └── x86_64-apple-darwin  ─┴─► lipo -create ─► <slug>/workflow/bin/<slug> (gitignored)
                                                               │
                                                               ▼ scripts/pack.sh / scripts/install.sh
                                                         <slug>.alfredworkflow
```

- Git tracks only `<slug>/src-blood/` source files; compiled binaries under `<slug>/workflow/bin/<slug>` are listed in `.gitignore`
- `scripts/build-blood.sh` extracts `entry` from each `package.blood`, runs optional `blood check` and `blood test`, and builds either host-native or universal binaries
- `scripts/pack.sh` builds a missing Blood binary automatically before zipping; `scripts/install.sh` rebuilds before syncing into Alfred
- `.github/workflows/release.yml` installs Blood `0.0.25` via the SHA-256-verified installer, runs `./scripts/build-blood.sh --check --test --universal`, then runs `npm run typecheck` and `npm test` before publishing `.alfredworkflow` assets

## Blood `0.0.25` learnings and trade-offs

### What worked well

- Single-binary cold start (`2–5 ms`) and compact output (`360 KB` to `1.27 MB` arm64) make every Script Filter and Alfred 6 UI bridge feel instant
- Incremental compilation and full universal rebuilds are fast: all 5 workflows (`blood check` + 63 tests + 10 target builds + 5 `lipo` merges) finished in `24 s`
- Explicit capability annotations (`caps: [.Env, .Fs, .Stdio, ...]`) and typed effects (`needs { std.sys.Fs }`) kept side effects auditable and unit tests clean
- Built-in `std.json.Pull`, `std.bytes`, `std.compress.deflate`, and `std.sys.run_capture_batch` covered almost every workflow need without third-party packages
- C FFI (`package.blood` `ffi: Ffi { macos: Link { c_sources, frameworks, libs } }`) compiled and cross-compiled to both `arm64` and `x86_64` without extra build tooling
- The toolchain's bundled agent skill (`~/.blood/toolchains/v0.0.25/share/skill/SKILL.md` plus `std.sig` and `pkg.sig`) kept syntax and stdlib signatures accurate on first pass

### Gotchas and rough edges

- Code volume grew roughly `2×` to `3×` over TypeScript/JXA (`17,634` total Blood/C LOC across the 5 workflows, including tests), especially where manual JSON/plist parsing or zero-copy streaming replaced dynamic JS objects
- Concurrent `blood` invocations share a default user-cache store; running 5 builds in parallel required isolated `--db` paths per build
- Borrow/view checks reject holding `[u8]` slices across mutating cursor loops (`live_view` / `LenderKilled`); storing `(start, end)` `u64` byte spans solved both ownership and allocation overhead
- Refined types (`std.text.Char.check(cp)`) are required even after manual range checks before calling Unicode helpers
- Blood's `std.json.Bad` is a struct, not an enum, and `std.text.from_utf8_slice` uses `fails` rather than returning `Result` (requiring `try { ...? }` and explicit error matches for `blood lint`)
- Pre-alpha caveats (`0.0.25`): no backwards-compatibility guarantee before `1.0`; `std.crypto` and `pkg/tls` are unaudited (avoided by shelling out to `/usr/bin/curl` for HTTPS)

### macOS distribution constraints

- Compiler host — `blood` itself ships prebuilt only for Apple Silicon (`macos-arm64`), Linux `x86_64`, and Linux `arm64`; contributors on Intel Macs cannot compile locally
- Intel end users — supported via `--target x86_64-apple-darwin` + `lipo`; Mach-O headers and universal stitching verified, but actual execution on an Intel Mac or Rosetta 2 is **untested** (no Rosetta 2 on the build machine)
- macOS floor — Blood stamps `minos 15.0` (macOS 15 Sequoia) on both `arm64` and `x86_64` slices (`LC_BUILD_VERSION`), matching `define-word/workflow/DefineWord`
- Gatekeeper — unsigned binaries downloaded from GitHub Releases still trigger macOS quarantine for external users unless signed and notarized with an Apple Developer ID

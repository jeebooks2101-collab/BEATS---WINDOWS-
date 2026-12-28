# Beats — Windows 11 Tauri 2 Project Tracker

Last updated: Pre-push verification done (`3be41c3` confirmed, workflow checked, no GitHub remote here — **Windows build NOT verified until GitHub Actions passes**)

## Phase Order (Updated)
1. **Phase 1 — Hygiene, npm lockfile, pure helpers, bug fixes** *(Done)*
2. **Phase 2 — Minimal Tauri 2 shell (`src-tauri/`) + native Windows title bar + GitHub Actions `windows-latest` installer workflow** *(Local files done — awaiting GitHub Actions run)*
3. **Phase 3 — Title bar, lockdown, and strict Tauri 2 CSP** *(Pending)*
4. **Phase 4 — Storage, missing-drive recovery, `.lrc` + `.bak` disk writes, incremental background scan, `256px`/`1024px` cover cache** *(Pending)*
5. **Phase 5 — Default music player (ProgID `audio-file.ico`, file associations, single instance, SMTC/media keys, Default Apps button)** *(Pending)*
6. **Phase 6 — Measurement & optimization (`liquidGlassRenderer.ts`, pause when minimized/hidden only)** *(Pending)*
7. **Phase 7 — Final offline installer (embedded WebView2 offline installer, NSIS ProgID hook, dynamic dark/light window icon swap)** *(Pending)*

## Locked Decisions
- **App identifier**: `com.beats.player`
- **Package manager**: `npm` with `package-lock.json` (`bun.lock` removed). CI uses `npm ci`.
- **Static `.exe` / installer / Start menu icon**: `src-tauri/icons/beats-dark.ico` (generated from `public/assets/beats-dark.png`, 7 sizes: 256, 128, 64, 48, 32, 24, 16 px). Dynamic window icon swap between `beats-dark.ico` and `beats-light.ico` planned in Phase 7.
- **Song-file association icon (Phase 5 & 7)**: Convert `public/assets/aistudio/image_fbd8c51d.png` into `src-tauri/icons/audio-file.ico` (outer white background made transparent, inner white badge opaque, squared 1:1, 16–256 px). Set `DefaultIcon` on the **ProgID** that the file associations register (not only on `.mp3` etc.), refresh Explorer icon cache (`SHChangeNotify`), and verify it persists after setting Beats as default on Windows 11.
- **Installer mode**: NSIS `.exe` installer with `installMode: "currentUser"` (no admin rights required, lets user choose any drive/folder instead of forced `C:\`).
- **Offline installer (Phase 7)**: Embed the Evergreen Standalone WebView2 offline installer (`offlineInstaller`) so setup works without internet.
- **Title bar & Snap Layouts (Phase 3)**: Native Windows title bar is kept in Phase 2 (`decorations: true`). In Phase 3, implement native `WM_NCHITTEST` (`HTMAXBUTTON`) for Snap Layouts hover on a custom title bar, or keep the native title bar.
- **Strict Tauri 2 CSP (Phase 3)**: Left `null` in minimal Phase 2 shell. In Phase 3, configure Tauri 2 CSP covering `ipc:`, `http://ipc.localhost`, and `asset:` / `http://asset.localhost` / `https://asset.localhost` in `img-src` and `media-src`, scoped strictly to chosen folders, cover cache, and Explorer-opened files.
- **Two-tier covers (Phase 4)**: `256px` thumbnails cached on disk for lists/grids, `~1024px` loaded on demand for Now Playing.
- **Lyrics source of truth (Phase 4)**: `.lrc` files in the chosen lyrics folder remain the main copy; never overwrite without writing a `.bak` backup first (temp file → rename).
- **Smart animation pause (Phase 6)**: Pause WebGL and animations when **minimized or hidden** (or playback paused), not merely unfocused.

## Environment & Build Verification Status
- Local container: Linux (`node`, `npm`, `git`, `convert`/ImageMagick). **No `rustc`, `cargo`, Windows SDK, or WebView2**.
- **IMPORTANT**: The Windows `.exe` installer build has **NOT** been run or verified yet. It is only verified once `.github/workflows/windows-release.yml` runs on `windows-latest` and passes.
- **Local checks run in Phase 2**:
  - `identify src-tauri/icons/beats-dark.ico`: verified 7 sizes (`256, 128, 64, 48, 32, 24, 16`)
  - JSON syntax check on `src-tauri/tauri.conf.json` and `src-tauri/capabilities/default.json`: **pass**
  - `npx tauri --version`: `tauri-cli 2.13.1`
  - `npm test`: **27/27 pass** (`454.21ms`)
  - `npm run lint` (`tsc --noEmit`): **pass** (0 errors)
  - `npm run build` (`vite build`): **pass** (`646ms`; `dist/index.html` 1.05 kB, `dist/assets/index-CnvAuk6p.css` 55.75 kB, `dist/assets/index-CU2zKDOI.js` 664.16 kB)
  - Python `yaml` module not installed locally, so YAML syntax could not be auto-parsed in this container — will be validated by GitHub Actions on push.
  - Phase 2 pre-push check (all commits through `3be41c3` present):
    - `git log`: `c0d07c6`, `4fc9afe`, `d8347df`, `3be41c3` confirmed on `main`.
    - `git remote -v`: empty (no remote / no GitHub push access from this container; repo URL placeholder not filled).
    - Existing `.github/workflows/windows-release.yml` audited: spaces only (zero tabs), `windows-latest`, `push` (`main` + path filters) and `workflow_dispatch`, `npm ci`, `npm test`, `npm run lint`, `npx tauri build --bundles nsis` (which triggers `beforeBuildCommand: "npm run build"`), and `upload-artifact@v4` uploading `Beats-Windows-Installer` (`src-tauri/target/release/bundle/nsis/*.exe`, `if-no-files-found: error`).
    - Kept existing workflow for the first run as requested (user's `v7` / Node 24 / `timeout-minutes: 45` / `permissions: contents: read` version saved as fallback if the first run fails; web check confirmed `v7` is the latest major version for `actions/checkout`, `actions/setup-node`, and `actions/upload-artifact`).

## Project Folder Structure
```text
.env.example                           — Unused AI Studio template env example
.gitignore                             — Git ignore rules (includes .playwright-cli/, .aistudio/, src-tauri/target/)
.github/workflows/windows-release.yml  — GitHub Actions workflow building NSIS installer on windows-latest
index.html                             — App HTML entry point, title, meta tags
metadata.json                          — AI Studio workspace metadata
package.json                           — Node dependencies incl. @tauri-apps/cli@^2.13.1 and npm scripts
package-lock.json                      — Locked npm dependency tree (used by npm ci in CI)
PROJECT.md                             — Shared repo status, decisions, checks, and roadmap
tsconfig.json                          — TypeScript compiler configuration
vite.config.ts                         — Vite bundler config; excludes assets/aistudio from dist/
public/assets/beats-dark.png           — Dark-mode Beats app logo source PNG
public/assets/beats-light.png          — Light-mode Beats app logo source PNG
public/assets/aistudio/*.png           — 14 uploaded images incl. image_fbd8c51d.png song icon
src-tauri/Cargo.toml                   — Minimal Tauri 2 Rust crate manifest
src-tauri/build.rs                     — Tauri 2 build script
src-tauri/tauri.conf.json              — Minimal Tauri 2 config (native title bar, currentUser NSIS, beats-dark.ico)
src-tauri/capabilities/default.json    — Minimal core:default capability for main window
src-tauri/src/main.rs                  — Windows GUI entry point (hides console in release)
src-tauri/src/lib.rs                   — Minimal Tauri 2 app runner
src-tauri/icons/32x32.png              — 32x32 app icon generated from beats-dark.png
src-tauri/icons/128x128.png            — 128x128 app icon generated from beats-dark.png
src-tauri/icons/128x128@2x.png         — 256x256 app icon generated from beats-dark.png
src-tauri/icons/beats-dark.ico         — Multi-size Windows icon (256..16 px) from beats-dark.png
src/main.tsx                           — React root mount entry point
src/index.css                          — Tailwind v4, theme tokens, animations, logo & glass styles
src/App.tsx                            — Main app state, routing, playback, shortcuts, modals
src/types/music.ts                     — Shared TypeScript interfaces and Tauri-ready fields
src/lib/audioEngine.ts                 — Lean HTMLAudioElement offline playback engine
src/lib/audioTags.ts                   — Offline ID3v2 / FLAC header tag & cover extractor
src/lib/coverArt.ts                    — Cached offline SVG fallback album art generator
src/lib/fileAccess.ts                  — Isolated storage & folder scanning adapter (backup-aware)
src/lib/libraryUtils.ts                — Pure queue, shuffle, loop, virtual window, duplicate logic
src/lib/libraryUtils.test.ts           — Unit tests for library/queue/duplicate helpers (node:test)
src/lib/liquidGlassRenderer.ts         — Single shared offline WebGL refraction renderer
src/lib/lrc.ts                         — LRC parser, validator, matcher, serializer
src/lib/lrc.test.ts                    — Unit tests for LRC helpers (node:test)
src/lib/persistenceUtils.ts            — Pure incremental diff, availability, backup recovery, MIME helpers
src/lib/persistenceUtils.test.ts       — Unit tests for persistence/diff/recovery/MIME helpers
src/components/AboutBeatsModal.tsx     — Portal modal with dual Light/Dark animated Beats logos
src/components/BeatsLogo.tsx           — Animated frosted squircle headphones logo component
src/components/BottomPlayerBar.tsx     — Bottom transport bar, straight seek bar, volume, toggles
src/components/LibraryViews.tsx        — Home, Albums, Artists, Playlists, Search views
src/components/LiquidGlass.tsx         — Reusable Liquid Glass canvas layer & surface wrapper
src/components/LyricsEditorModal.tsx   — Offline manual synced lyrics editor with backups
src/components/NowPlayingScreen.tsx    — Full-screen Now Playing (Cover+Lyrics, Lyrics Only, Wavy)
src/components/SettingsView.tsx        — Folders, fonts/size, duplicates, themes, About
src/components/Sidebar.tsx             — Left navigation sidebar with search, theme & Settings
src/components/SyncedLyricsView.tsx    — Auto-scrolling synced lyrics display (click to seek)
src/components/VirtualizedSongList.tsx — Windowed/virtualized song table component
src/components/WavySeekBar.tsx         — Animated wavy seek bar used in Wavy Card style
```

## Files Changed in Phase 2
- `.gitignore` — Added `src-tauri/target/` and `src-tauri/gen/schemas/`.
- `package.json` & `package-lock.json` — Added `@tauri-apps/cli@^2.13.1` as a devDependency.
- `src-tauri/Cargo.toml` — Minimal Tauri 2 manifest (`beats`, lib `beats_lib`).
- `src-tauri/build.rs` — Standard `tauri_build::build()`.
- `src-tauri/tauri.conf.json` — Native Windows title bar (`decorations: true`), `beats-dark.ico`, `currentUser` NSIS target.
- `src-tauri/capabilities/default.json` — Minimal `core:default` permission for `main` window.
- `src-tauri/src/main.rs` — Windows subsystem GUI entry point calling `beats_lib::run()`.
- `src-tauri/src/lib.rs` — Minimal `tauri::Builder::default().run(...)`.
- `src-tauri/icons/{32x32.png,128x128.png,128x128@2x.png,beats-dark.ico}` — Generated from `public/assets/beats-dark.png`.
- `.github/workflows/windows-release.yml` — GitHub Actions workflow on `windows-latest` using `npm ci`, `npm test`, `npm run lint`, `npx tauri build --bundles nsis`, uploading `Beats-Windows-Installer`.
- `PROJECT.md` — Updated with new phase order, Phase 2 status, and pre-push GitHub Actions audit.

## Done
- Phase 1 committed (`0077657` baseline through `8386015`).
- Phase 2 minimal Tauri 2 shell and GitHub Actions workflow added locally with zero UI changes.
- Verified Phase 2 commits up to `3be41c3` exist on `main`.
- Verified existing `.github/workflows/windows-release.yml` (zero tabs, spaces only, all required steps/triggers present) and left it unchanged for the first run.
- Confirmed local `node -v` (`v22.24.0`) matches `node-version: 22` in the workflow, and confirmed `v7` exists for `actions/checkout`, `actions/setup-node`, and `actions/upload-artifact` if we need the fallback YAML.

## Pending
- **Push `main` to GitHub (via AI Studio GitHub button or GitHub Desktop)** and run **Actions → Build Windows Installer**.
- Inspect the Actions run log; if it fails, fix or swap in the fallback `v7` workflow until the build passes.
- Only after a green GitHub Actions run, confirm download of `Beats-Windows-Installer` and test the `.exe` on Windows 11.
- Phase 3: Custom title bar (Snap Layouts `WM_NCHITTEST` `HTMAXBUTTON` or native fallback), browser lockdown, strict Tauri 2 CSP.
- Phase 4: `%APPDATA%` atomic storage (`state.json`/`state.bak.json`), missing-drive warning + retry, real `.lrc`/`.bak` disk writes, background incremental scan, `256px`/`1024px` disk cover cache.
- Phase 5: Default music player (file associations, ProgID `audio-file.ico`, single instance, SMTC/media keys, Settings "Open Windows Default Apps" button).
- Phase 6: Performance measurement & optimization (`liquidGlassRenderer.ts`, pause when minimized/hidden only).
- Phase 7: Final offline installer (embedded offline WebView2 installer, NSIS ProgID hook, dynamic dark/light window icon swap).

## Known Bugs / Risks
- **Blocked (needs user action)**: No GitHub remote or push access exists in this container, and the repo URL placeholder was not replaced — I cannot push or read your GitHub Actions logs directly.
- **Unverified**: Rust compilation (`Cargo.toml` / `src-tauri/`) and `.github/workflows/windows-release.yml` have NOT run on Windows yet — no `Cargo.lock` exists until the first Cargo build on GitHub Actions.
- **Unverified**: YAML syntax of `.github/workflows/windows-release.yml` was checked for tabs/indentation visually only (no `yaml` parser installed in container).
- **Watch out for `bun.lock`**: AI Studio's environment periodically regenerates an untracked `bun.lock`. Do NOT commit `bun.lock` to GitHub (`npm` + `package-lock.json` is the locked package manager).
- Existing workflow uses `timeout-minutes: 25` and `actions/*@v4`; if the first Rust compile times out or any action warns/fails, switch to the user's `v7` / Node 24 / `timeout-minutes: 45` / `permissions: contents: read` workflow.
- Existing workflow has a `paths:` filter on `push`, so a commit touching only `PROJECT.md` will NOT auto-run — use **Run workflow** manually for docs-only pushes.
- Existing frontend risks kept intentionally out of Phase 2 scope: `localStorage` fallback until Phase 4, inline base64 covers until Phase 4, 75-tap Liquid Glass blur until Phase 6, `csp: null` until Phase 3.

## User Test Steps (Right Now — GitHub Push & First Windows Build)
1. Push `main` (including commit `3be41c3` and this `PROJECT.md` update) to your GitHub repo using either the inline AI Studio **GitHub** button or **GitHub Desktop**. Make sure `bun.lock` is unchecked/not committed.
2. Open your repo on GitHub → **Actions** tab → **Build Windows Installer**.
   - On the first push with code/workflow changes it starts automatically; otherwise click **Run workflow → main → Run workflow**.
3. Wait for the `windows-latest` job (`build-windows`) to finish.
   - **If it fails**: copy/paste the red step's error log here and I will fix it (or swap in your `v7` YAML if needed).
   - **If it passes**: open the completed run, scroll to **Artifacts**, and download **`Beats-Windows-Installer`** (unzip it to get the `.exe`).
4. Run the `.exe` on Windows 11: confirm no admin prompt, custom folder choice works, Start menu/taskbar show `beats-dark.ico`, and Beats opens in a native window.
5. Share the repo link / Actions result here before starting Phase 3.

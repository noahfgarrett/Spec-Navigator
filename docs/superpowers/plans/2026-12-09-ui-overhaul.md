# Spec Navigator UI/UX Overhaul Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild Spec Navigator's interface into a premium dark-first desktop tool. That covers a welcome window, a pdf.js-based viewer with crisp text and smooth zoom, a personal highlighter, a Project panel, synced-folder change detection, a merged window bar, and a polish pass. Every existing feature is kept.

**Architecture:**
- **Single template.** The app stays one template (`spec-navigator.template.html`) built into one offline HTML file and wrapped by Tauri.
- **Testable logic in modules.** New logic that can be tested without a browser lives in small ES modules under `src/`. esbuild bundles them into the template as the global `SpecNav`, and Node's built-in `node:test` unit-tests them.
- **Viewer core.** The hand-built page renderer is replaced by pdf.js's `PDFViewer` (`pdfjs-dist/legacy/web/pdf_viewer.mjs`), wrapped in a small `ViewerHost` boundary that `qa-test.js` can stub.

**Tech Stack:** Vanilla JS (ES2021), pdfjs-dist 4.10.38 (core + web viewer), esbuild, jsdom (`qa-test.js`), `node:test`, Tauri 2 (plugin-fs `watch` feature, core window API).

**Spec:** `docs/superpowers/specs/2026-12-09-ui-overhaul-design.md`. Mockups are in `docs/superpowers/specs/2026-12-09-ui-overhaul-mockups/`; `viewer-window.html` supersedes the top bar in `viewer.html`.

## Global Constraints

- **No new npm or Cargo dependencies.** Allowed changes: enable the existing `tauri-plugin-fs` crate's `watch` feature; use `@tauri-apps/api/window` (already installed).
- **Offline single file.** No web fonts and no network requests beyond the existing update check.
  - Sans: `'Segoe UI Variable','Segoe UI',-apple-system,BlinkMacSystemFont,system-ui,sans-serif`.
  - Mono: `'Cascadia Mono','Cascadia Code',Consolas,ui-monospace,'SF Mono',monospace`.
- **Bundling.** The standalone build uses the `pdfjs-dist/legacy/` builds for both core and viewer. Every inlined script escapes `</script`.
- **Tokens (dark default) are copied verbatim from spec §5.1.** Light tokens come from spec §5.1 as well. PDF pages are never inverted.
- **Display vs stored spec numbers.** Displayed spec numbers use spaces (`26 05 19 00`). Filenames, audit CSV and exports keep the original form.
- **Repo rules (CLAUDE.md):**
  - Debug logs go behind a `DEBUG` flag, and no stray `console.log`.
  - Every async path has error handling.
  - Canvases are freed on teardown (`width = height = 0`).
  - Every UI change is visually verified in dark and light.
- **Motion:** 120–220 ms ease-out, disabled under `prefers-reduced-motion: reduce`, and never on the scroll or render path.
- **Branch and release.**
  - Work stays on `feat/ui-overhaul`. Do not push `main` and do not edit `latest.json`: pushing `main` publishes to all users.
  - The version bump is the owner's call.
- **Element IDs.** Keep an existing ID wherever its element survives. Removed UI gets its tests removed or rewritten in the same task, with no compatibility shims.
- **Tests.** `npm test` must pass at the end of every task.

## Review Focus

These are the failure modes most likely to hit a real user that no feature test naturally covers. Each has a test added in the owning task.

1. **Windows display scaling at 125% or 150%.** Text must look as crisp as Edge's own PDF viewer. → Task 5 asserts that the host passes no custom output-scale and that pages carry no fractional CSS transform. The final visual check is in Task 14.
2. **OneDrive online-only files.** The first read of a spec can take seconds; the UI must show "Downloading from OneDrive…" and never look frozen. → Task 11 test with a delayed `arrayBuffer`.
3. **Burst of file changes during a scan.** Power Automate drops 40 files at once. Exactly one follow-up scan should run, never two in parallel. → Task 11 `scanScheduler` tests.
4. **Upgrading from v1.0.4 with existing highlights and a saved theme.** Highlights reappear in yellow on the right spec, and the theme becomes dark exactly once. → Tasks 1 and 9 fixture tests.
5. **The open spec is replaced on disk mid-read.** The page must not jump; a banner offers Reload. → Task 11 test.

---

## File map

| File | Responsibility |
|---|---|
| `src/index.mjs` | Re-exports every module below. This is the esbuild entry, bundled to the global `SpecNav`. |
| `src/specNumber.mjs` | Display formatting and separator-insensitive matching of spec numbers. |
| `src/theme.mjs` | Theme resolution and the one-time dark migration. |
| `src/zoom.mjs` | Wheel-to-zoom factor, clamping, 25% stepping. |
| `src/projects.mjs` | Project IDs and the recent-projects list. |
| `src/changeDetection.mjs` | Snapshots, diffs and the unseen set. |
| `src/scanScheduler.mjs` | Debounced, non-overlapping rescans. |
| `src/highlights.mjs` | Colors, normalization, legacy migration, rect merging, re-anchoring. |
| `src/viewer/viewerHost.mjs` | The only code that touches `pdfjsViewer.PDFViewer` (DOM; stubbed in jsdom). |
| `tests/unit/*.test.mjs` | `node:test` unit tests, one file per module. |
| `spec-navigator.template.html` | Markup, CSS and app wiring (existing file; most tasks modify it). |
| `build-standalone.js` | Adds three markers: `/*__SPEC_NAVIGATOR_MODULES__*/`, `/*__PDFJS_VIEWER__*/`, `/*__PDFJS_VIEWER_CSS__*/`. |
| `desktop/desktop-bridge.js` | Adds window controls, `watchDirectory`, `statPath`. |
| `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/Cargo.toml` | Frameless window, permissions, fs `watch` feature. |
| `qa-test.js` | jsdom integration test (existing; updated per task). |

---

### Task 0: Module pipeline and unit-test runner

**Files:**
- Create: `src/index.mjs`, `src/specNumber.mjs`, `tests/unit/specNumber.test.mjs`
- Modify: `build-standalone.js`, `package.json` (scripts only), `spec-navigator.template.html` (one new `<script>` before the main app script)
- Test: `tests/unit/specNumber.test.mjs`, `qa-test.js`

**Interfaces:**
- Produces:
  - `formatSpecNumber(raw: string | null | undefined): string`
  - `specNumberDigits(value: string): string`: digits only, used for matching.
  - `specMatchesQuery(specNumber: string, query: string): boolean`: true when the query's digits (at least 2) are a prefix of the spec's digits.
  - Global `window.SpecNav` with all exports, available before the main app script runs.

- [ ] **Step 1: Write the failing unit tests**

```js
import test from 'node:test'; import assert from 'node:assert/strict';
import { formatSpecNumber, specMatchesQuery } from '../../src/specNumber.mjs';
test('formats underscores as spaces', () => assert.equal(formatSpecNumber('26_05_19_00'), '26 05 19 00'));
test('keeps package suffix', () => assert.equal(formatSpecNumber('23_11_13_00 (54321)'), '23 11 13 00 (54321)'));
test('empty input formats to empty string', () => { assert.equal(formatSpecNumber(''), ''); assert.equal(formatSpecNumber(null), ''); });
test('query ignores separators', () => { for (const q of ['26 05 19','26_05_19','26.05.19','260519']) assert.ok(specMatchesQuery('26_05_19_00', q)); });
test('single digit does not match', () => assert.equal(specMatchesQuery('26_05_19_00', '2'), false));
test('non-prefix does not match', () => assert.equal(specMatchesQuery('26_05_19_00', '05 19'), false));
```

- [ ] **Step 2: Run** `node --test tests/unit/`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement `src/specNumber.mjs`.** Then make `src/index.mjs` re-export it (`export * from './specNumber.mjs'`).
- [ ] **Step 4: Wire the build.**
  - In `build-standalone.js`, bundle `src/index.mjs` with the same esbuild options as the pdf bundles (`format:'iife'`, `globalName:'SpecNav'`, `target:'es2021'`, `minify:true`) and inject it at `/*__SPEC_NAVIGATOR_MODULES__*/`.
  - Add `<script>/*__SPEC_NAVIGATOR_MODULES__*/</script>` to the template immediately before the main app `<script>`.
  - In `package.json` add `"test:unit": "node --test tests/unit/"` and change `"test"` to `"node build-standalone.js && node --test tests/unit/ && node qa-test.js"`.
- [ ] **Step 5: Add a qa assertion.** After DOM load, assert `typeof dom.window.SpecNav.formatSpecNumber === 'function'`; otherwise throw `'SpecNav modules were not bundled'`.
- [ ] **Step 6: Run** `npm test`. Expected: unit tests PASS, then all existing qa lines print PASS.
- [ ] **Step 7: Commit:** `git commit -m "build: bundle src modules into standalone app and add unit test runner"`

---

### Task 1: Visual language, tokens and theme migration

**Files:**
- Create: `src/theme.mjs`, `tests/unit/theme.test.mjs`
- Modify: `src/index.mjs`, `spec-navigator.template.html` (`:root` tokens, base CSS, `applyTheme`, `toggleTheme`, `loadPreferences`, `savePreferences`)
- Test: `tests/unit/theme.test.mjs`, `qa-test.js`

**Interfaces:**
- Produces:
  - `migrateTheme(prefs: object): object`: returns a copy. If `prefs.themeMigratedV2 !== true`, it sets `theme:'dark'` and `themeMigratedV2:true`; otherwise it returns the prefs unchanged.
  - `resolveTheme(pref: 'dark'|'light'|'system', systemPrefersDark: boolean): 'dark'|'light'`
  - The app's `applyTheme(pref)` accepts `'dark'|'light'|'system'` and writes `data-theme` with the resolved value.

- [ ] **Step 1: Write the failing tests**

```js
test('first run on v2 forces dark', () => assert.deepEqual(migrateTheme({theme:'light'}), {theme:'dark', themeMigratedV2:true}));
test('migration runs once', () => assert.equal(migrateTheme({theme:'light', themeMigratedV2:true}).theme, 'light'));
test('system resolves from OS', () => { assert.equal(resolveTheme('system', true), 'dark'); assert.equal(resolveTheme('system', false), 'light'); });
test('explicit choice wins', () => assert.equal(resolveTheme('light', true), 'light'));
```

- [ ] **Step 2: Run** `node --test tests/unit/theme.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement `src/theme.mjs` and re-export it.**
- [ ] **Step 4: Replace the template's `:root` and `[data-theme="dark"]` token blocks** with the spec §5.1 dark tokens as the default and the light tokens under `[data-theme="light"]`.
  - Name them `--bg --side --doc --line --ink --muted --faint --accent --accent-fill --tint --tint-line --hover --chrome --ctl --ok --warn --hit --hit-current`.
  - Add `--font-sans` and `--font-mono` with the global stacks.
  - Delete: the radial-gradient body backgrounds, the `translateY(-1px)` hover lifts, `.eyebrow`, `.chip`, and the old `--paper/--card/--navy/--amber` tokens along with every rule that uses them.
  - `savePreferences` must stop writing the resolved theme. It writes only the user's chosen `'dark'|'light'|'system'`.
  - `loadPreferences` runs `SpecNav.migrateTheme`.
- [ ] **Step 5: Add a qa assertion.** With a fresh jsdom whose `localStorage` holds `{"theme":"light"}` under `spec-navigator-preferences-v1` (no migration flag), `document.documentElement.dataset.theme === 'dark'` after load.
- [ ] **Step 6: Run** `npm test`. Expected: PASS.
- [ ] **Step 7: Visual check.** Build, then serve with `python3 -m http.server 4178` (run in the background). Open `http://localhost:4178/Spec_Navigator.html` in the browser pane and screenshot it in dark and light. Confirm there is no warm cream color anywhere and the fonts are the system stacks.
- [ ] **Step 8: Commit:** `git commit -m "feat: dark-first design tokens and one-time theme migration"`

---

### Task 2: Compass logo and app icons

**Files:**
- Modify: `desktop/icon.svg`, `spec-navigator.template.html` (favicon `<link rel="icon">` as an inline SVG data URI; the `.mark` brand element), `src-tauri/icons/*` (regenerated)

**Interfaces:**
- Produces: `LOGO_SVG` markup, used by Tasks 3 and 6:
  - **Large:** the compass ring, ticks and two-tone needle from `start-screen.html` option 3, on a gradient tile `linear-gradient(165deg,#2C4F9E,#14275A 58%,#0E1C42)` with `inset 0 1px 0 rgba(255,255,255,.18)`.
  - **Small:** the needle only.

- [ ] **Step 1: Replace `desktop/icon.svg`** with a 1024×1024 version: rounded-square tile (radius 230) and the compass at 60% scale.
- [ ] **Step 2: Run** `npx tauri icon desktop/icon.svg -o src-tauri/icons`. Expected: the `.ico`, `.icns` and `png` sizes are regenerated. If the CLI rejects SVG input, stop and ask the owner for a 1024 px PNG export; do not add a rasterizer dependency.
- [ ] **Step 3: Set the template favicon** to the small mark as an inline SVG data URI.
- [ ] **Step 4: Run** `npm run desktop:check`. Expected: `cargo check` succeeds.
- [ ] **Step 5: Visual check.** Screenshot the favicon, open the generated `src-tauri/icons/128x128.png` and the `.ico`, and confirm the needle is legible at 16 px.
- [ ] **Step 6: Commit:** `git commit -m "feat: compass logo for app icon, favicon and brand mark"`

---

### Task 3: Projects model and welcome window

**Files:**
- Create: `src/projects.mjs`, `tests/unit/projects.test.mjs`
- Modify: `src/index.mjs`; `spec-navigator.template.html`:
  - replace the `<header>` and the `.hero` / `#dropZone` markup with `#welcomeScreen`;
  - `writeDirectoryHandle` / `readDirectoryHandle` become a handle list keyed by `projectId`;
  - update `initializePersistentFolder`, `reopenLastFolder`, `chooseFolder` and `failLoad`.
- Test: `tests/unit/projects.test.mjs`, `qa-test.js`

**Interfaces:**
- Produces:
  - `RecentProject = {projectId: string, name: string, sourceType: 'folder'|'zip', path: string, specCount: number, lastOpenedAt: number, missing: boolean}`
  - `createProjectId(): string` (`crypto.randomUUID()`)
  - `upsertRecentProject(list: RecentProject[], entry: RecentProject): RecentProject[]`: dedupes by `projectId`, newest first, capped at `MAX_RECENT_PROJECTS = 10`.
  - `removeRecentProject(list, projectId): RecentProject[]`
  - `findRecentByPath(list, path): RecentProject | null`: exact path match, used on desktop and for ZIP names.
  - App state: `state.project = {projectId, name, sourceType, path} | null`. It is set before analysis starts and read by Tasks 9 and 11.
  - The browser keeps a `FileSystemDirectoryHandle` per `projectId` in the existing IndexedDB store. Before creating a new ID, a match is found with `handle.isSameEntry(existing)`.
- DOM IDs:
  - `welcomeScreen`, `openFolderAction`, `openZipAction`, `recentList`, `recentFilter`, `reopenOnLaunch`, `welcomeError`
  - kept: `includeRuleDat`, `includeRuleApp`, `includeRuleHyphen`, `includeRuleTbl`, `zipInput`, `folderInput`, `versionButton`
  - `body[data-view="welcome"|"viewer"]`

- [ ] **Step 1: Write the failing unit tests**

```js
test('upsert puts newest first and dedupes', () => { const a={projectId:'a',lastOpenedAt:1}, b={projectId:'b',lastOpenedAt:2}; assert.deepEqual(upsertRecentProject([a,b], {...a,lastOpenedAt:3}).map(p=>p.projectId), ['a','b']); });
test('caps at 10', () => assert.equal(upsertRecentProject(Array.from({length:10},(_,i)=>({projectId:String(i)})), {projectId:'new'}).length, 10));
test('remove drops entry', () => assert.deepEqual(removeRecentProject([{projectId:'a'},{projectId:'b'}],'a').map(p=>p.projectId), ['b']));
test('findRecentByPath exact match only', () => assert.equal(findRecentByPath([{projectId:'a',path:'D:\\P\\Specs'}],'D:\\P\\Specs2'), null));
```

- [ ] **Step 2: Run** `node --test tests/unit/projects.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement `src/projects.mjs` and re-export it.**
- [ ] **Step 4: Build `#welcomeScreen` to match `start-screen.html`,** using the logo from Task 2. It has two panes, left 1.05fr and right 1fr.
  - The optional-file checkbox list keeps the existing `data-inclusion-rule` inputs.
  - Recent rows: double-click opens; right-click → "Remove from list"; a missing source shows a "Not found" tag with Remove / Locate….
  - Shortcuts: Ctrl+O and Ctrl+Shift+O (with `preventDefault`).
  - Errors render into `#welcomeError` (not a toast) with "Choose another folder".
  - The version line under the name reads `Version <v> · Up to date`, or `· Update available` (accent, clickable, opens `updateDialog`), driven by the existing `updater.status`. `#versionButton` becomes this line.
  - Browser ZIP entries open the ZIP picker with the hint "Select <name> again". Desktop ZIP entries reopen by path.
  - The `reopenOnLaunch` checkbox is stored in preferences and defaults to true.
  - Delete `#reopenFolderButton`, `.requirements`, `.inclusion-card` and `<footer>`.
- [ ] **Step 5: Update qa-test.js.**
  - Folder selection now starts from `#openFolderAction`.
  - After a successful load, `recentList` has one row containing `5 specs`, and `document.body.dataset.view === 'viewer'`.
  - Loading a ZIP with no index workbook shows `#welcomeError` containing `Current Project Specifications Index.xlsx`.
- [ ] **Step 6: Run** `npm test`. Expected: PASS.
- [ ] **Step 7: Visual check.** Screenshot the welcome screen in dark and light at 1280×800 next to `start-screen.html`. Spacing, the type scale and the checkbox look must match.
- [ ] **Step 8: Commit:** `git commit -m "feat: welcome window with recent projects and project identity"`

---

### Task 4: Merged window bar (frameless desktop window)

**Files:**
- Modify: `src-tauri/tauri.conf.json` (`"decorations": false` on the main window), `src-tauri/capabilities/default.json`, `desktop/desktop-bridge.js`, `spec-navigator.template.html` (`#appBar` shared by both views)

**Interfaces:**
- Consumes: `LOGO_SVG` (Task 2).
- Produces:
  - Bridge `__SPEC_NAVIGATOR_DESKTOP__.window = {minimize(): Promise<void>, toggleMaximize(): Promise<void>, close(): Promise<void>, startDragging(): Promise<void>}`, via `getCurrentWindow()` from `@tauri-apps/api/window`.
  - DOM:
    - `#appBar`, 44 px; children `.app-bar-drag` (gets `data-tauri-drag-region`)
    - `#windowMinimize`, `#windowMaximize`, `#windowClose`: rendered only when the bridge exists
  - `setAppTitle(projectName: string | null): void` sets `document.title` to `"<name> — Spec Navigator"`, or `"Spec Navigator"` when there is no project.

- [ ] **Step 1: Add the capabilities** `core:window:allow-close`, `core:window:allow-minimize`, `core:window:allow-toggle-maximize` and `core:window:allow-start-dragging`.
- [ ] **Step 2: Implement the bridge window methods,** and in the template render `#appBar`:
  - Welcome view: logo + "Spec Navigator" + window controls.
  - Viewer view: Task 6 fills the middle.
  - Double-click on a drag region toggles maximize.
  - ✕ hover background is `#C42B1C`.
- [ ] **Step 3: Add qa assertions.** The browser build (no bridge) has no `#windowClose`, and `document.title` equals `'Demo — Spec Navigator'` after loading the QA package.
- [ ] **Step 4: Run** `npm test`, then `npm run desktop:check`. Expected: PASS and `cargo check` OK.
- [ ] **Step 5: Run** `npm run desktop:dev` and check the window manually:
  - Dragging works, double-click maximizes, and minimize/close work.
  - Window resizing from the edges still works. If it doesn't on this platform, note it for the owner in Task 14.
  - Record whether drag-to-edge snapping works.
- [ ] **Step 6: Commit:** `git commit -m "feat: frameless window with merged title bar and native controls"`

---

### Task 5: pdf.js viewer core (ViewerHost)

**Files:**
- Create: `src/viewer/viewerHost.mjs`
- Modify:
  - `build-standalone.js`: inject `/*__PDFJS_VIEWER__*/` from `pdfjs-dist/legacy/web/pdf_viewer.mjs` (IIFE, `globalName:'pdfjsViewer'`, placed after `pdfjsLib`), and `/*__PDFJS_VIEWER_CSS__*/` from `pdfjs-dist/legacy/web/pdf_viewer.css`, inside a `<style>` wrapped so it only applies within `#viewerViewport`.
  - `spec-navigator.template.html`:
    - Replace the `<dialog id="viewerDialog">` shell with `<main id="viewerApp">` and the toggle `body[data-view]`.
    - Delete `relayoutViewerPages`, `findViewerCurrentPage`, `scheduleViewerPageWindow`, `updateViewerPageWindow`, `renderViewerPage`, `evictViewerPage`, `buildViewerTextLayer`, `beginViewerWheelZoom`, `scheduleViewerWheelZoomRender`, `finishViewerWheelZoom`, and the `VIEWER_*_PIXEL_RATIO` / `MAX_CANVAS_PIXELS` / `RENDER_RADIUS` constants.
    - Rewrite `selectViewerSpec` and `destroyViewerDocument` on top of the host.
  - `qa-test.js`: replace the fake `pdfjsLib` render-window assertions with host-level assertions.

**Interfaces:**
- Produces:
  - `createViewerHost({container: HTMLElement, viewer: HTMLElement, maxCanvasPixels: number}): ViewerHost`
    - Construct `new pdfjsViewer.PDFViewer({container, viewer, eventBus, linkService, textLayerMode:1, removePageBorders:false, maxCanvasPixels})`. Do not set any custom output scale.
  - `ViewerHost`:
    - `open(bytes: Uint8Array, opts: {page?: number, scale?: number|'page-width'|'page-fit'}): Promise<{numPages: number}>`
    - `close(): Promise<void>`: destroys the document and frees canvases.
    - `get numPages(): number`
    - `get currentPage(): number` (1-based) and `set currentPage(n)`
    - `get scale(): number`
    - `setScale(value: number|'page-width'|'page-fit', origin?: [number, number]): void`: when `origin` is given, call `pdfViewer.updateScale({scaleFactor: value / pdfViewer.currentScale, origin, drawingDelay: 150})`.
    - `pageElement(pageIndex: number): HTMLElement | null`: pdf.js's `.page` div.
    - `pageTextLayer(pageIndex): HTMLElement | null`
    - `pageViewport(pageIndex): {width: number, height: number, convertToViewportRectangle(r: number[]): number[], convertToPdfPoint(x: number, y: number): number[]} | null`
    - `on(name: 'pagechanging'|'scalechanging'|'pagerendered'|'textlayerrendered', cb: (e: object) => void): () => void`
  - Constant: `VIEWER_MAX_CANVAS_PIXELS = 33554432` (2^25, about 33.5 MP; below today's 48 MP to cut memory).
  - Test seam: if `globalThis.__SPEC_NAVIGATOR_VIEWER_HOST_FACTORY__` is a function, the app uses it instead of `SpecNav.createViewerHost`.

- [ ] **Step 1: Rewrite the qa viewer section with a fake host factory.**
  - The fake keeps `numPages`, `currentPage` and `scale`, records `open`/`close`/`setScale` calls, and creates 12 `.page` divs with text-layer spans built from the existing fake page text.
  - Assertions:
    - Opening the viewer calls `open` once with a `Uint8Array`.
    - `viewerPageCount` reads `12`.
    - Selecting another spec calls `close` before the next `open`. `maxActivePdfDocuments` stays 1 (keep the existing bounded-loading assertion).
    - No element under `#viewerViewport` has an inline `transform` containing `translateX(-50%)` (Review Focus 1).
    - The host was created with `maxCanvasPixels === 33554432`.
    - The old assertions on `focusedPixelRatio`, render roles, canvas eviction and the `Fit · 100%` label are deleted.
- [ ] **Step 2: Run** `npm test`. Expected: FAIL (old renderer still in place).
- [ ] **Step 3: Implement `viewerHost.mjs`** (export it from `src/index.mjs` as well) and the build markers.
  - Rewire `selectViewerSpec(index, {targetPage, targetZoom})` to `host.close()` → `host.open(bytes, {page, scale})`.
  - Keep `ensurePdfJsWorker` for `GlobalWorkerOptions.workerSrc`.
  - Session restore keeps writing page and zoom to `preferences.viewer`.
  - If `open` rejects, the document area shows `#specOpenError`: "Couldn't open this spec", the filename, its full path in monospace, and a **Copy path** button (`navigator.clipboard.writeText`). Add a qa assertion: when the fake host's `open` rejects, `#specOpenError` contains the QA filename.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Visual check in a real browser.** Use the QA ZIP or any PDF you have. Text must be sharp at 100%, 150% and 300%. Scroll a long document quickly: no blank pages linger after scrolling stops. Screenshot each.
- [ ] **Step 6: Commit:** `git commit -m "feat: replace hand-built renderer with pdf.js PDFViewer host"`

---

### Task 6: Zoom (wheel, keyboard, menu, readout)

**Files:**
- Create: `src/zoom.mjs`, `tests/unit/zoom.test.mjs`
- Modify: `src/index.mjs`; `spec-navigator.template.html` (`handleViewerWheelZoom`, `setViewerZoom`, `handleViewerShortcuts`, zoom group markup: `viewerZoomOut`, `viewerZoomIn`, new `viewerZoomMenu` replacing `viewerFitWidth`, new `#zoomHud`)

**Interfaces:**
- Consumes: `ViewerHost.setScale(value, origin)` (Task 5).
- Produces:
  - `ZOOM_MIN = 0.25`, `ZOOM_MAX = 8`, `WHEEL_ZOOM_K = 0.001`
  - `wheelZoomFactor(deltaY: number, deltaMode: 0|1|2, k = WHEEL_ZOOM_K): number`: `Math.exp(-pixels * k)`, where `pixels = deltaY × (deltaMode === 1 ? 16 : deltaMode === 2 ? 800 : 1)`.
  - `clampZoom(scale: number): number`
  - `stepZoom(scale: number, direction: 1|-1): number`: moves to the next multiple of 0.25 in that direction, then clamps.

- [ ] **Step 1: Write the failing tests**

```js
test('one mouse notch zooms in about 10%', () => assert.ok(Math.abs(wheelZoomFactor(-100,0) - 1.105) < 0.01));
test('one notch out is the inverse', () => assert.ok(Math.abs(wheelZoomFactor(100,0) * wheelZoomFactor(-100,0) - 1) < 1e-9));
test('line mode scales by 16px per line', () => assert.equal(wheelZoomFactor(-3,1), wheelZoomFactor(-48,0)));
test('clamps', () => { assert.equal(clampZoom(0.1), 0.25); assert.equal(clampZoom(20), 8); });
test('steps to next quarter', () => { assert.equal(stepZoom(1.1,1), 1.25); assert.equal(stepZoom(1.25,1), 1.5); assert.equal(stepZoom(1.1,-1), 1); });
```

- [ ] **Step 2: Run** `node --test tests/unit/zoom.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement `src/zoom.mjs`. Then wire the inputs:**
  - Ctrl/Cmd+wheel anywhere over `#viewerViewport` (`passive:false`, `preventDefault`) calls `host.setScale(clampZoom(host.scale × factor), [e.clientX, e.clientY])`.
  - Ctrl/Cmd ± call `stepZoom`; Ctrl/Cmd+0 calls `'page-width'`.
  - `viewerZoomMenu` items: Fit width, Fit page, 50, 75, 100, 125, 150, 200, 300%.
  - `#zoomHud` shows `Math.round(scale × 100) + '%'` and fades 600 ms after the last change.
- [ ] **Step 4: Add qa assertions.**
  - A dispatched `WheelEvent('wheel', {deltaY:-100, ctrlKey:true, clientX:300, clientY:200})` on a page element makes the fake host record `setScale` with a value about 1.105× the prior one and origin `[300,200]`.
  - `#zoomHud` text ends with `%`.
- [ ] **Step 5: Run** `npm test`. Expected: PASS.
- [ ] **Step 6: Manual check in a real browser.** Trackpad pinch and mouse wheel zoom are smooth, anchored under the pointer, and the text re-sharpens after the gesture.
- [ ] **Step 7: Commit:** `git commit -m "feat: pointer-anchored continuous wheel zoom with readout"`

---

### Task 7: Viewer bar, sidebar and status bar layout

**Files:**
- Modify: `spec-navigator.template.html`:
  - `#appBar` viewer contents; sidebar markup and CSS
  - `buildViewerNav`, `renderViewerNav`, `keepViewerSelectionVisible`, `toggleViewerSidebar`
  - scope functions `renderViewerScopeControls`, `changeViewerScopeFilter`, `clearViewerScopeFilters`
  - new `#statusBar`
- Test: `qa-test.js`

**Interfaces:**
- Consumes: `formatSpecNumber`, `specMatchesQuery` (Task 0); `setAppTitle` (Task 4).
- Produces, DOM:
  - `#projectSwitcher`, plus kept `viewerPrevSpec`, `viewerNextSpec`, `viewerCurrentSpec`, `viewerCurrentTitle`, `viewerHighlightTool`, `viewerPageInput`, `viewerPageCount`
  - `#findToggle`, `#moreMenuButton`, `#moreMenu`
  - sidebar: kept `viewerSearch` (placeholder "Go to spec number or title"), `viewerSpecList`; `#filterChips` with chips `data-facet="discipline|division|source|section"`, each opening `#facetPopover` with a "Match all / Match any" switch that keeps the existing `viewerScopeMode` radios' values `and|or`; `#filterCount`
  - `#sidebarResizer`
  - `#statusBar` with `#statusSync`, `#statusPath`, `#statusCount`, `#statusNotice`
  - The old `#viewerScopePanel`, `#viewerScopeButton`, `#viewerNavToggle`, `#viewerReviewPackage` and `.viewer-meta-info` are removed.

- [ ] **Step 1: Update the qa assertions.**
  - Ctrl+P focuses `#viewerSearch`.
  - Typing `23 11` leaves exactly one visible row, and its number text is `23 11 13 00 (54321)`.
  - Enter opens it, and `viewerCurrentSpec` shows the spaced number.
  - Selecting the Mechanical discipline chip option makes `#filterCount` read `1 / 5`.
  - The "Match any" switch keeps today's OR behavior (reuse the existing AND/OR scope assertions, retargeted to the popover inputs).
  - `[`/`]` move within the filtered order.
  - `#statusCount` reads `5 specs`.
  - Delete the assertions on the removed `viewerReviewPackage` button and the Full Page toggle.
- [ ] **Step 2: Run** `npm test`. Expected: FAIL.
- [ ] **Step 3: Build the layout to match `viewer-window.html`.**
  - Rows: 2-line clamped titles; Rev; match count; green "updated" dot (Task 11 supplies the data, so render the dot when `item.unseen`); "Folder only" badge.
  - Sticky division headers with counts.
  - The sidebar width persists in `preferences.viewer.sidebarWidth`, clamped to 240–420. Below 900 px window width the sidebar becomes an overlay.
  - The ⋯ menu holds Theme (Dark / Light / System), Review reconciliation…, Export audit CSV, Build combined PDF…, Keyboard shortcuts, About & updates. Task 10 wires the last items.
  - `#projectSwitcher` opens a menu: the recent projects (from Task 3), Open folder…, Open ZIP…, Project details… (Task 10 opens the panel).
  - Clicking `viewerCurrentTitle` scrolls the sidebar to that row (`keepViewerSelectionVisible`).
  - When filters match nothing, the list shows "No specs match these filters" with a Clear button that calls `clearViewerScopeFilters`.
  - Add qa assertions: the projectSwitcher menu lists `Demo`; selecting a facet value with no matches shows the empty state and Clear restores `5 / 5`.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Visual check.** Screenshot at 1280×800 and 1920×1080, dark and light, next to `viewer-window.html`. Check alignment of the bar items, the sidebar's two-line rows, and the status bar.
- [ ] **Step 6: Commit:** `git commit -m "feat: merged viewer bar, filter-chip sidebar and status bar"`

---

### Task 8: Find bar, in-page hits and search progress

**Files:**
- Modify: `spec-navigator.template.html`:
  - markup: `#findBar` contains kept `viewerDocSearch`, `viewerFindPrev`, `viewerFindNext`, `viewerSearchSummary`, `viewerFindStatus`; `#findScope` segmented (This spec / All specs) bound to the existing `viewer.searchAll` state; `#findOptions` popover holding the kept `viewerWordModeAnywhere` / `viewerWordModeStandalone` radios; new `#searchProgress`
  - functions: `refreshViewerHighlights` rewritten to draw into a `.find-hit-layer` per pdf.js page; `goToViewerTextMatch`; `setViewerSearchBusy`; `updateViewerScrollRail`
- Test: `qa-test.js`

**Interfaces:**
- Consumes: `ViewerHost.pageElement`, `pageViewport`, `currentPage` (Task 5).
- Produces:
  - `drawPageRects(layer: HTMLElement, rects: {x: number, y: number, width: number, height: number}[], viewport, className: string): void`: converts PDF-space rects with `viewport.convertToViewportRectangle`. Task 9 reuses it.
  - Search keeps the existing matcher (`findViewerOccurrences`, `parseViewerSearchTerms`, `viewerOccurrenceMatchesWordMode`). `PDFFindController` is **not** used.

- [ ] **Step 1: Update the qa assertions.**
  - Ctrl+F shows `#findBar` and focuses `viewerDocSearch`.
  - Searching `needle` in This spec shows `1 of 2`, and two `.find-hit` elements exist on the fake page 3, with one `.find-hit.current`.
  - With All specs, `#searchProgress` is visible while busy and hidden after. `viewerFindStatus` shows `n / total` during the search.
  - Esc hides `#findBar`.
  - Keep the existing word-mode (`Rod` vs `pRODuce`), multi-term `;`, Summary and DOCX/XLSX/PDF export assertions, retargeted to the new controls.
- [ ] **Step 2: Run** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Hit colors: `var(--hit)`; current hit `var(--hit-current)`.
  - Scroll-rail ticks are placed by page offset plus rect y over total scroll height.
  - The find bar floats top-right, 12 px from the edges.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Visual check.** The find bar matches `viewer-window.html`, hits align exactly over the glyphs at 100% and 200%, and the rail ticks line up.
- [ ] **Step 6: Commit:** `git commit -m "feat: floating find bar with in-page hits and search progress"`

---

### Task 9: Highlighter

**Files:**
- Create: `src/highlights.mjs`, `tests/unit/highlights.test.mjs`
- Modify: `src/index.mjs`; `spec-navigator.template.html`:
  - remove `normalizeStoredHighlights` (moved to the module), `viewerHighlightSpecKey`, `renderViewerUserHighlights`, `captureViewerTextHighlight`, `removeViewerHighlight`
  - add `#highlightColorButton`, `#highlightColorMenu`, `#highlightPopover`
- Test: `tests/unit/highlights.test.mjs`, `qa-test.js`

**Interfaces:**
- Consumes: `state.project.projectId` (Task 3); `drawPageRects` (Task 8); `ViewerHost.pageTextLayer` / `pageViewport` (Task 5).
- Produces:
  - `HIGHLIGHT_COLORS = {yellow:'#FFE45C', green:'#8BE38B', blue:'#8CC8FF', pink:'#FF9BC8'}`
  - `Highlight = {id: string, projectId: string, specNumber: string, pageIndex: number, text: string, color: keyof HIGHLIGHT_COLORS, rects: Rect[], createdAt: number, unplaced?: boolean}`. Rects are in PDF points.
  - `normalizeHighlight(raw: unknown): Highlight | null`: a missing or invalid color becomes `'yellow'`. It keeps the existing validation limits: text ≤ 500 characters, ≤ 80 rects, non-zero sizes.
  - `migrateLegacyHighlights(marks: object[], projectId: string, legacyKeyToSpecNumber: Map<string, string>): {migrated: Highlight[], remaining: object[]}`. Legacy marks have `specKey = path|size`.
  - `mergeLineRects(rects: Rect[], tolerance = 2): Rect[]`: merges rects whose y and height are within the tolerance and that touch or overlap horizontally.
  - `reanchorHighlight(h: Highlight, pageTexts: string[], radius = 2): {pageIndex: number, start: number, end: number} | null`: searches the same page first, then outward up to the radius.
  - Storage: highlights move to IndexedDB store `highlights` (key `id`, index `projectId`), so the 1,000-mark cap is lifted.
  - `Highlight.specNumber` stores the item's **spec key**: the raw spec number, plus `:DAT`/`:APP`/`:TBL`/`:BLDG` when the item is an included optional file. That way optional files sharing a number keep separate highlights. Spec number alone is not unique once optional files are included (spec §5.9).

- [ ] **Step 1: Write the failing tests**

```js
test('legacy mark gets yellow', () => assert.equal(normalizeHighlight({id:'1',projectId:'p',specNumber:'26_05_19_00',pageIndex:0,text:'x',rects:[{x:1,y:1,width:5,height:5}]}).color, 'yellow'));
test('migrates by legacy key', () => { const r = migrateLegacyHighlights([{id:'1',specKey:'D/a.pdf|10',pageIndex:0,text:'t',rects:[{x:1,y:1,width:1,height:1}]}],'p',new Map([['D/a.pdf|10','26_05_19_00']])); assert.equal(r.migrated[0].specNumber,'26_05_19_00'); assert.equal(r.remaining.length,0); });
test('unmapped legacy marks are kept', () => assert.equal(migrateLegacyHighlights([{id:'1',specKey:'other|1',pageIndex:0,text:'t',rects:[{x:1,y:1,width:1,height:1}]}],'p',new Map()).remaining.length, 1));
test('merges adjacent rects on a line', () => assert.equal(mergeLineRects([{x:0,y:10,width:20,height:10},{x:20,y:10.5,width:15,height:10}]).length, 1));
test('reanchors on a nearby page', () => assert.deepEqual(reanchorHighlight({pageIndex:2,text:'Type MC'}, ['a','b','c','x Type MC y']), {pageIndex:3,start:2,end:9}));
test('unfindable text returns null', () => assert.equal(reanchorHighlight({pageIndex:0,text:'gone'}, ['a','b']), null));
```

- [ ] **Step 2: Run** `node --test tests/unit/highlights.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement the module.** Then the UI:
  - The `H` key toggles `viewerHighlightTool`. While it is on, the `mouseup` selection inside a pdf.js text layer becomes rects: `Range.getClientRects` → page-relative → `viewport.convertToPdfPoint` → `mergeLineRects`.
  - Each page gets a `.user-hl-layer` inserted **below** pdf.js's `.textLayer` and above the canvas, with `mix-blend-mode: multiply` and fills at full opacity.
  - Clicking a highlight with the tool off, or right-clicking it, opens `#highlightPopover` with 4 color swatches and Delete.
  - The last used color persists in `preferences.highlightColor`.
  - A spec without a text layer (scanned) disables the tool, with the tooltip "No selectable text in this spec".
  - On spec open: if the file differs from the one a highlight was made on, run `reanchorHighlight`. Mark failures `unplaced`; `#statusNotice` shows "N highlights couldn't be placed in this revision · Show" and lists their text.
- [ ] **Step 4: Add qa assertions (Review Focus 4).**
  - Preload `localStorage` with a v1.0.4 preferences fixture holding one highlight keyed to the QA General PDF (`specKey` = `'Demo/DIVISION 01 - General Requirements/01_23_45_67 (12345) General.pdf|<size>'`).
  - After load and opening that spec, one `.user-hl` exists with background `#FFE45C`, and the old `preferences.highlights` entry is gone.
- [ ] **Step 5: Run** `npm test`. Expected: PASS.
- [ ] **Step 6: Visual check.** Highlight a line in each color at 100% and 200%. The black text stays black, no washed-out look, no seams between words. Screenshot dark and light.
- [ ] **Step 7: Commit:** `git commit -m "feat: four-color blended highlighter with migration and re-anchoring"`

---

### Task 10: Project panel, ⋯ menu wiring, dialog restyle; remove the dashboard

**Files:**
- Modify: `spec-navigator.template.html`:
  - delete `#workspace` and all its children (`summary-grid`, `.panel` sections, `#divisionList`, `#matchSearch`, the viewer-launch card, the combined-PDF panel); delete `renderMatches` and `groupMatches` if nothing else uses them
  - add `#projectPanel` (right sheet), `#buildPdfDialog` (holds kept `projectTitle`, `outputName`, `buildButton`)
  - restyle `#exceptionsDialog`, `#updateDialog`, `#viewerSearchSummaryModal`
  - add `#shortcutOverlay`
- Test: `qa-test.js`

**Interfaces:**
- Consumes: `state.project` (Task 3); the counts from `state.rows`, `state.matches`, `state.extras`, `state.missing`, `state.excludedFiles`.
- Produces, DOM:
  - `#projectPanel` containing `#projectSource`, `#projectSyncState`, `#projectLastScanned`, `#rescanNow`, `#projectCounts`, `#projectRemoved`, the optional-file checkboxes (same `data-inclusion-rule`; a change triggers rescan), `#reviewReconciliation` (opens `exceptionsDialog`), kept `exportManifestButton`, `#openBuildPdf`, `#changeSource`, and the OneDrive help note text from spec §5.4
  - `#shortcutOverlay` listing the shortcuts from spec §5.8
  - `toggleShortcutOverlay(open?: boolean): void`

- [ ] **Step 1: Update the qa assertions.**
  - Delete the assertions that reference removed dashboard elements (`statIndex`, `statMatched`, `statExtra`, `statMissing`, `statSkipped`, `divisionList`, `openViewerButton`).
  - Re-express the same numbers via `#projectCounts`: 4 index rows, 2 matched, 3 folder-only, 2 not found, 6 excluded.
  - The audit CSV export, `exceptionsDialog` tabs and combined-PDF build assertions (TOC, backlinks, dedupe) run from the Project panel and `#buildPdfDialog`.
  - `?` opens `#shortcutOverlay` and Esc closes it.
- [ ] **Step 2: Run** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The panel slides in from the right and opens from the project switcher → "Project details…" or by clicking `#statusPath`.
  - Restyle the three dialogs to the new tokens with the same content.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Visual check.** Screenshot the Project panel, the audit dialog, the update dialog, the summary modal and the shortcut overlay, each in dark and light.
- [ ] **Step 6: Commit:** `git commit -m "feat: project panel replaces dashboard; restyled dialogs and shortcut overlay"`

---

### Task 11: Synced folder: scans, change detection, watching

**Files:**
- Create: `src/changeDetection.mjs`, `src/scanScheduler.mjs`, `tests/unit/changeDetection.test.mjs`, `tests/unit/scanScheduler.test.mjs`
- Modify:
  - `src/index.mjs`
  - `desktop/desktop-bridge.js`: `watchDirectory`, `statPath`
  - `src-tauri/Cargo.toml`: `tauri-plugin-fs = { version = "2", features = ["watch"] }`
  - `src-tauri/capabilities/default.json`: `fs:allow-watch`, `fs:allow-unwatch`
  - `spec-navigator.template.html`: a rescan path that reuses `analyzePackage`/`reconcile` without resetting the viewer; status bar states; `#specChangedBanner`; the slow-read state in the page skeleton
- Test: the unit tests above and `qa-test.js`

**Interfaces:**
- Consumes: `state.project.projectId` (Task 3); `#statusSync`, `#statusNotice`, `item.unseen` row dot (Task 7); `#projectRemoved` (Task 10).
- Produces:
  - `SnapshotEntry = {filename: string, size: number, mtime: number, rev: string}`; `Snapshot = Record<string, SnapshotEntry>`, keyed by spec number.
  - `buildSnapshot(items: {specNumber: string, filename: string, size: number, mtime: number, rev: string}[]): Snapshot`
  - `diffSnapshots(prev: Snapshot | null, next: Snapshot): {updated: string[], removed: string[]}`. A `prev` of `null` gives both lists empty.
  - `nextUnseen(unseen: string[], diff: {updated: string[]}, opts: {flag: boolean}): string[]`
  - `createScanScheduler({debounceMs: number, run: () => Promise<void>}): {request(): void, readonly running: boolean, dispose(): void}`
  - Bridge:
    - `watchDirectory(path: string, onChange: () => void): Promise<() => void>`, using plugin-fs `watch(path, cb, {recursive: true, delayMs: 500})`.
    - `statPath(path: string): Promise<{exists: boolean, mtime: number, size: number}>`
  - Persistence: IndexedDB store `projects`, keyed by `projectId`, holding `{snapshot, unseen, lastScannedAt}`.
  - Timing constants: `RESCAN_DEBOUNCE_MS = 2000`, `SLOW_READ_NOTICE_MS = 1000`.

- [ ] **Step 1: Write the failing unit tests**

```js
const e = (n,f,s=1,m=1) => ({specNumber:n, filename:f, size:s, mtime:m, rev:''});
test('first scan flags nothing', () => assert.deepEqual(diffSnapshots(null, buildSnapshot([e('A','a.pdf')])), {updated:[], removed:[]}));
test('new r# file is updated', () => assert.deepEqual(diffSnapshots(buildSnapshot([e('A','A r1.pdf')]), buildSnapshot([e('A','A r2.pdf')])).updated, ['A']));
test('same name, new mtime is updated', () => assert.deepEqual(diffSnapshots(buildSnapshot([e('A','a.pdf',1,1)]), buildSnapshot([e('A','a.pdf',1,2)])).updated, ['A']));
test('new spec number is updated', () => assert.deepEqual(diffSnapshots(buildSnapshot([]), buildSnapshot([e('B','b.pdf')])).updated, ['B']));
test('removed spec is reported, not updated', () => assert.deepEqual(diffSnapshots(buildSnapshot([e('A','a.pdf')]), buildSnapshot([])), {updated:[], removed:['A']}));
test('rule-change rescan does not flag', () => assert.deepEqual(nextUnseen(['X'], {updated:['A']}, {flag:false}), ['X']));
test('unseen unions and dedupes', () => assert.deepEqual(nextUnseen(['A'], {updated:['A','B']}, {flag:true}), ['A','B']));
```

```js
// scanScheduler: use node:test mock.timers
test('burst of 50 requests runs once', async (t) => { t.mock.timers.enable({apis:['setTimeout']}); let runs=0; const s=createScanScheduler({debounceMs:2000, run:async()=>{runs++;}}); for (let i=0;i<50;i++) s.request(); t.mock.timers.tick(2000); await Promise.resolve(); assert.equal(runs,1); });
test('request during a run causes exactly one follow-up, never overlap', async (t) => {
  t.mock.timers.enable({apis:['setTimeout']});
  let runs = 0, concurrent = 0, maxConcurrent = 0, release;
  const s = createScanScheduler({debounceMs:2000, run:async () => { runs++; concurrent++; maxConcurrent = Math.max(maxConcurrent, concurrent); await new Promise(r => { release = r; }); concurrent--; }});
  s.request(); t.mock.timers.tick(2000); await Promise.resolve();
  assert.equal(s.running, true);
  s.request(); s.request(); t.mock.timers.tick(2000); await Promise.resolve();
  assert.equal(runs, 1);
  release(); await Promise.resolve(); await Promise.resolve(); t.mock.timers.tick(2000); await Promise.resolve();
  assert.equal(runs, 2); assert.equal(maxConcurrent, 1);
});
```

- [ ] **Step 2: Run** `node --test tests/unit/`. Expected: FAIL.
- [ ] **Step 3: Implement both modules.** Then wire:
  - The desktop watcher starts when a project opens and stops on close or project switch.
  - The browser rescans on `window` `focus`, at most once every 10 s.
  - "Rescan now" triggers a rescan.
  - Changing an optional-file rule rescans with `{flag:false}`.
  - Status bar states: `● Synced`, `● Scanning…`, `● Folder unavailable` (amber); `#statusNotice` reads "N updated specs · Review" (Review applies a filter to unseen).
  - Opening a spec removes it from the unseen set.
  - If the open spec's selected file changed, show `#specChangedBanner` ("A newer version of this spec is available · Reload") instead of reloading. Reload keeps the page if it still exists.
  - If a spec's `arrayBuffer()` takes longer than `SLOW_READ_NOTICE_MS`, the skeleton shows "Downloading from OneDrive…".
- [ ] **Step 4: Add qa assertions (Review Focus 2, 3, 5).**
  - A rescan where the General spec's file is swapped for an `r2` name flags it: a green dot on its row, and `#statusNotice` contains `1 updated spec`. Opening it clears both.
  - With General open, the same swap shows `#specChangedBanner`, and `host.open` is not called again until Reload is clicked.
  - With a fake folder whose General `arrayBuffer` resolves after 1,500 ms, the skeleton text contains `Downloading from OneDrive`.
  - Toggling `includeRuleTbl` rescans without flagging anything.
- [ ] **Step 5: Run** `npm test` and `npm run desktop:check`. Expected: PASS and OK.
- [ ] **Step 6: Performance check.** Generate a temporary folder with a node script in the scratchpad: 45 `DIVISION NN` folders, 3,000 tiny PDFs including old `r#` revisions, and an index. Time one rescan in the desktop app. It must stay under 1.5 s on the dev machine; record the number.
- [ ] **Step 7: Commit:** `git commit -m "feat: synced-folder watching, change detection and update notices"`

---

### Task 12: Polish pass

**Files:**
- Modify: `spec-navigator.template.html` (CSS and small JS hooks only)
- Test: `qa-test.js`

**Interfaces:**
- Consumes: elements from Tasks 3–11.
- Produces: no new APIs. Polish is applied through classes (`.is-entering`, `.pulse`, `.slide-next`, `.slide-prev`) that are removed on `animationend`. Per the repo lesson, `animation-fill-mode: forwards` must not leave a transform on containers.

- [ ] **Step 1: Add qa assertions.**
  - Every `button` with an icon and no text has a non-empty `title` or `aria-label`, and if a shortcut exists, the tooltip text includes it.
  - Under `matchMedia('(prefers-reduced-motion: reduce)')` (stub it in jsdom), `document.documentElement.classList.contains('reduce-motion')` is true.
- [ ] **Step 2: Run** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement everything in spec §5.8:**
  - page fade-in and skeleton shimmer; layered page shadows with 22 px gaps
  - sidebar, find-bar and panel transitions
  - spec-switch slide; hit pulse
  - hover, pressed and `:focus-visible` rings
  - 400 ms tooltips with shortcuts
  - `.reduce-motion` kill switch
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Smoothness check.** In a real browser, record a DevTools performance trace while scrolling a long PDF for 5 s. No long tasks over 50 ms may be caused by the polish CSS or JS (compare against the same trace with `.reduce-motion` on).
- [ ] **Step 6: Commit:** `git commit -m "feat: motion and interaction polish with reduced-motion support"`

---

### Task 13: Cleanup and documentation

**Files:**
- Modify: `README.md` (viewer tools, zoom, search, synced folder, highlights sections), `CHANGELOG.md`, `changelog.json` (new top entry, version left as a placeholder for the owner to set), `spec-navigator.template.html` (remove dead CSS and JS left from the old UI)

- [ ] **Step 1: Find dead code.** Run `grep -nE "viewer-review|viewerNavToggle|viewerScopePanel|summary-grid|drop-card|hero|eyebrow|inclusion-card|viewer-launch|VIEWER_FOCUSED|VIEWER_BUFFER" spec-navigator.template.html`. Expected: no matches.
- [ ] **Step 2: Check for stray logging.** Run `grep -n "console.log" spec-navigator.template.html src desktop -r`. Expected: no matches. `console.warn` and `console.error` are only allowed in catch paths.
- [ ] **Step 3: Update the README** sections to describe the new UI. Remove text about removed UI (Full Page, the dashboard).
- [ ] **Step 4: Run** `npm test` and `npm run desktop:check`. Expected: PASS and OK.
- [ ] **Step 5: Commit:** `git commit -m "docs: update README and changelog for the redesigned interface"`

---

### Task 14: End-to-end verification

**Files:** none. The output is a short report at `docs/superpowers/plans/2026-12-09-ui-overhaul-verification.md`.

- [ ] **Step 1: Run the full test suite.** `npm test`. Expected: all unit tests and qa lines PASS.
- [ ] **Step 2: Visual sweep in the browser build.**
  - Views: welcome, viewer, find open, highlights in all 4 colors, Project panel, audit, summary, shortcut overlay, zoom readout.
  - Each in dark and light, at 1280×800 and 1920×1080.
  - Compare against the mockups and fix any misalignment before continuing.
- [ ] **Step 3: Desktop check** (`npm run desktop:dev`): window controls, dragging, resize, edge snapping, watcher.
- [ ] **Step 4: Before/after measurement with the owner's real spec PDFs.** Ask for one or two if they still haven't been provided. Compare v1.0.4 (`Spec_Navigator_v1.0.4.html`) with the new build:
  - side-by-side screenshots of the same paragraph at 100% and 150%;
  - a 5 s fast-scroll performance trace on each (long-task count and total).
- [ ] **Step 5: List the checks only the owner can do on Windows.** Text crispness at 125% and 150% display scaling, Snap behavior, OneDrive "Always keep on this device" folder, signed installer icon. Hand the list to the owner rather than claiming those checks were done.
- [ ] **Step 6: Commit the verification report.** `git commit -m "docs: overhaul verification report"`

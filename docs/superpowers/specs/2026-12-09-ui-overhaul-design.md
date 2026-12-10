# Spec Navigator UI/UX overhaul — design

Date: 2026-12-09 · Branch: `feat/ui-overhaul` · Base: v1.0.4 (`main`, unpushed commit `8dc8d8c`)

Approved mockups (open in a browser; they are self-contained HTML fragments):

- `2026-12-09-ui-overhaul-mockups/start-screen.html`: the approved start screen (dark). The logo row at the top was the picker; the **compass** (option 3) won, not the index-tab mark the window happens to show.
- `2026-12-09-ui-overhaul-mockups/viewer.html`: the viewer layout and its four annotation cards.
- `2026-12-09-ui-overhaul-mockups/viewer-window.html`: **supersedes the top bar of `viewer.html`**, with the merged title/toolbar bar, page shadows, zoom readout, search progress line and tooltip.
- `2026-12-09-ui-overhaul-mockups/start-screen-light-reference.html`: reference for **light-mode tokens only** (its chips are superseded by the checkbox list).

## 1. Intent

The owner finds the current app "tacky": a marketing-style hero, a warm cream palette, rows of identical pill buttons. Spec Navigator should look and feel like a **premium, professional tool engineers use every day to read specs**. That means quiet, dense, keyboard-friendly and crisp.

Who uses it: engineers on Windows. They mainly use the signed Tauri desktop app; the portable single HTML file is the secondary edition. Specs come from **Autodesk Construction Cloud (ACC)**. The owner plans to use Power Automate to copy new spec versions into a SharePoint library, which OneDrive syncs to each engineer's PC. The app points at that synced folder, so it always shows the newest versions.

How they use it: connect a project once, then live in the viewer. The project/setup screen is only revisited to point the app at a different source.

## 2. Goals

1. **New visual language.** Dark by default with a matching light mode. Cool neutral colors, a single blue accent, system UI fonts, and a monospace font for spec numbers and paths. The new compass logo throughout: app icon, title bar, installer and taskbar.
2. **Start screen = a desktop-app welcome window** (mockup `start-screen.html`):
   - **Left pane:**
     - The logo, "Spec Navigator", and the version plus update status.
     - Open Project Folder… (Ctrl+O) and Open ZIP Archive… (Ctrl+Shift+O).
     - An **"Include optional files" checkbox list**: Data sheets `DAT`, Appendices `APP`, Building files `X-##`, Tables `TBL`. All are off by default. Label on the left, code right-aligned in monospace; a checked box fills with the accent and its code turns accent-colored.
     - At the foot: a "Reopen last project on launch" checkbox, and a small "Files stay on this device" note.
   - **Right pane:** **Recent projects**, with a filter box, name, path in monospace, spec count, and last opened. Double-click opens; right-click removes.
   - **No hero text, no marketing copy, no requirement chips.**
3. **Opening a project goes straight into the viewer.** This already happens today. The rest of the current dashboard is removed (see §5.4).
4. **Viewer redesign** (mockup `viewer.html`):
   - **Toolbar:**
     - Left: a sidebar toggle and a project switcher (the project name with a dropdown).
     - Center: the current spec (accent-colored monospace number plus title) with ‹ › for previous/next spec.
     - Right: icon tools for highlighter, zoom (− % +), page (`3 / 14`) and find, plus a ⋯ menu.
   - **Sidebar:**
     - "Go to spec number or title" (Ctrl+P).
     - **Filter chips** for Discipline, Division and Source, with a "shown / total" count.
     - A virtualized list grouped by division with sticky headers. Each row shows the number in monospace, a two-line title, Rev, match count, an "updated" dot, and a "Folder only" badge.
   - **Find:** one floating find bar (Ctrl+F), with This spec / All specs, ↑ ↓, Summary and close. Match ticks appear on the scroll rail.
   - **Status bar:** sync state, source path, spec count, and an "N specs updated since you last opened · Review" notice.
5. **Crisp text, smooth scrolling, smooth Ctrl/Cmd + wheel zoom** by rebuilding the viewer core on pdf.js's viewer component (§4.1).
6. **A proper personal highlighter.** Four colors. Highlights blend with the text (multiply), so text stays dark instead of looking washed out. They are stored locally as the user's own notes.
7. **Always-current source:** support a OneDrive-synced SharePoint folder as a first-class project source, including detecting new versions while the app is open.

## 3. Non-goals and anti-goals

**Non-goals (this project):**
- Signing in to Microsoft 365 or reading SharePoint directly.
- Integrating with ACC through Autodesk's API.
- Writing highlights into PDF files or sharing them.
- A highlights browser or notes panel beyond what §5.6 needs.
- New export formats.

**Anti-goals (a failure even if it works):**
- Any upload, account, telemetry or network dependency beyond the existing update check. "Files stay on this device" must remain true.
- Text that still looks soft at Windows 125% or 150% display scaling.
- Scrolling that stutters or shows blank pages on a typical 30–100 page spec at 100–200% zoom.
- Highlights that wash out the text.
- Losing a feature that works today. Concretely:
  - the all-spec search with the Summary and its DOCX/XLSX/PDF export;
  - the reconciliation audit and its CSV export;
  - the combined-PDF build;
  - the optional-file rules and the highest-`r#` revision selection;
  - session restore;
  - auto-updates for both editions.

## 4. Approaches considered

### 4.1 Rendering engine: **chosen B**

The current renderer uses pdf.js only through its low-level `page.render()`. Everything around it was hand-built: the page window, canvas sizing, zoom, text layer, highlights and find. Code reading found these causes of blur and stutter (`spec-navigator.template.html`):

- **Pages are drawn at up to 4× screen resolution and then shrunk** (`renderViewerPage`; `VIEWER_FOCUSED_PIXEL_RATIO = 4`, `VIEWER_FOCUSED_MAX_CANVAS_PIXELS = 48000000`). Downsampling softens thin text, and fractional Windows scaling makes it worse.
- **Pages land between pixels.** Slots are centered with `left:50%; transform:translateX(-50%)` (CSS `.viewer-page-slot`), and the backing store is `floor(cssSize × ratio)` against a `width:100%` CSS box. Both can leave a page off the pixel grid, which blurs it.
- **Drawing blocks scrolling.** Each newly visible page draws a very large canvas on the main thread. Above 175% zoom only one buffer page is kept on each side (`updateViewerPageWindow`).
- **Zoom stretches, then redraws everything.** Wheel zoom uses a fixed 5% step per event regardless of `deltaY` (`handleViewerWheelZoom`). It stretches the stale canvases, then 140 ms after the gesture stops (`VIEWER_ZOOM_SETTLE_MS`) it clears and redraws every page.

These are causes found by reading the code. They have **not been measured on a real spec PDF yet**; see §7.

- **A. Fix the hand-built renderer:** draw at exactly the screen's pixel ratio, snap to whole pixels, scale with a CSS transform during the gesture, and add a render queue.
  - Smaller change, and all custom code stays.
  - But it re-implements what pdf.js already does, and the highlighter stays bespoke.
- **B. Rebuild the viewer core on pdf.js's viewer layer:** `pdfjs-dist/web/pdf_viewer.mjs` with `PDFViewer`, `EventBus`, `PDFLinkService` and `PDFFindController`. It is already in `node_modules` at 4.10.38, so there is no new dependency.
  - Gives screen-resolution rendering, a rendering queue, an accurate text layer and in-page find highlighting.
  - Costs a rewrite of the viewer core and its tests.
- **C. Use WebView2's built-in PDF viewer.** Crisp, but it loses every custom feature. Rejected.

**Owner picked B** ("I love pdf.js for these types of documents").

### 4.2 Always-current source: **chosen A**

- **A. OneDrive-synced folder:** Power Automate copies ACC versions into a SharePoint library, OneDrive syncs it, and the app watches the folder.
  - No sign-in; stays local-only; fits this project.
- **B. Microsoft Graph:** read SharePoint directly.
  - Needs an Entra app registration and IT consent, needs network access, and breaks the local-only promise. Its own project.
- **C. Autodesk Platform Services API:** pull straight from ACC.
  - Needs an Autodesk app registration, an ACC admin to enable it, and a sign-in. The biggest option. Its own project.

**Owner picked A.**

### 4.3 Highlighter storage and rendering: **chosen B** (builder's call, stated to owner)

- **A. pdf.js's built-in highlight editor** (`AnnotationEditorType.HIGHLIGHT`, `highlightEditorColors`).
  - Its native path is saving into the PDF.
  - Restoring editors from our own storage would go through internal `deserialize` paths, which are not a documented, stable API.
- **B. Our own highlight layer over pdf.js's text layer.** Selection geometry comes from the text layer; we draw with `mix-blend-mode: multiply` and store locally.
  - Stable, and matches "just my own notes".

**Chosen: B.**

## 5. Design

### 5.1 Visual language

- **Fonts:** system UI fonts only, because the app works offline and must not load web fonts.
  - Sans: `'Segoe UI Variable','Segoe UI',-apple-system,BlinkMacSystemFont,system-ui,sans-serif`.
  - Mono: `'Cascadia Mono','Cascadia Code',Consolas,ui-monospace,'SF Mono',monospace`.
  - The mockups used JetBrains Mono from Google Fonts; **do not ship that**.
- **Dark tokens:**

  | Token | Value |
  |---|---|
  | bg | `#17191E` |
  | sidebar / side | `#1B1E23` / `#1D2026` |
  | document backdrop | `#0F1114` |
  | line | `#2A2E36` |
  | ink | `#E8EAEE` |
  | muted | `#9298A6` |
  | faint | `#666C78` |
  | accent | `#7EA2F2` |
  | accent-fill | `#3E6AD6` |
  | tint / tint-line | `#1F2A44` / `#33477A` |
  | hover | `#23262D` |
  | chrome / status | `#121418` |
  | control | `#22252B` |

- **Light tokens:** as in `start-screen-light-reference.html` — bg `#FFFFFF`, side `#F6F7F9`, line `#E4E6EB`, ink `#16181D`, muted `#6B7080`, faint `#9AA0AD`, accent `#2B59C3`, tint `#EBF0FB`, tint-line `#C5D3F1`, hover `#F1F3F6`, chrome `#F3F4F6`.
- **Status colors:** success green `#5FBF8A`; "Folder only" badge amber (`#D9B46A` on a `#5A4A2A` border, dark mode); find hits orange `#FF9F1C` (current hit) and `rgba(255,170,40,.35)` (other hits).
- **Theme:** dark is the default. Light mode keeps the same layout with the light tokens. Theme is chosen from the ⋯ menu: Dark, Light or System.
  - *Builder-check call:* today's `savePreferences()` writes a theme on nearly every save, so saved themes mostly aren't deliberate choices.
  - On first launch of this version, run a one-time migration that resets the theme to **Dark**, guarded by a `preferences.themeMigratedV2` flag. After that, the user's choice is kept.
- **PDF pages stay white in both themes.** Pages are never inverted.
- **Spec numbers display with spaces:** `26 05 19 00` instead of `26_05_19_00`. Search accepts spaces, underscores, dots or nothing as separators. Filenames and the audit CSV keep the original form.
- **Logo:** a compass needle on a rounded-square navy gradient tile (`linear-gradient(165deg,#2C4F9E,#14275A 58%,#0E1C42)`). The SVG is in `start-screen.html`, option 3; the small variant drops the ring and ticks.
  - Regenerate the Tauri icons in `src-tauri/icons` (ico/icns/png sizes) and the favicon from it, and replace `desktop/icon.svg`.
- **Remove:** radial gradient backgrounds, hover "lift" transforms on buttons, pill chips, uppercase eyebrow labels used as decoration, and the warm `--paper` palette.

### 5.2 Start screen

Build it as in `start-screen.html`, with these behaviors:

- **Shortcuts:** Ctrl+O and Ctrl+Shift+O open the pickers. In the browser edition, intercept with `preventDefault`; if the browser refuses, keep the buttons working.
- **Optional file types:**
  - Changing a checkbox before opening affects the next open.
  - It maps to the existing `state.inclusionRules` and persisted preference; it replaces the old `.inclusion-card`.
  - After a project is open, the same checkboxes live in the Project panel (§5.4), and changing one rescans.
- **Project identity** (*builder-check call*):
  - Each project gets a generated `projectId` (UUID) when first opened. It is stored on its recent-projects entry, and everything per-project keys on it: the snapshot, the unseen set, highlights, and session restore.
  - "Locate…" on a moved project updates the path or handle but keeps the `projectId`, so highlights and history follow the project.
  - Re-opening a source that matches an existing entry reuses that entry: same path on desktop, `isSameEntry` on a stored handle in the browser.
  - A ZIP and an extracted folder are different projects.
- **Recent projects** (new). Keep up to 10, most recent first.
  - Each entry stores: display name (folder name, editable later is *not* needed), source type (folder/zip), path or handle, spec count, and last opened.
  - **Desktop:** store paths. The existing `tauri-plugin-persisted-scope` keeps access.
  - **Browser:** store `FileSystemDirectoryHandle`s in the existing IndexedDB store, extended from one handle to a list. Request permission again on open.
  - **ZIPs:** listed, but opening one asks the user to pick the file again (browser security). The desktop app may reopen a ZIP by path.
  - The first-run empty state reads "No recent projects".
- **"Reopen last project on launch":** defaults to on. It keeps today's auto-restore behavior; when off, the app always starts on the welcome screen.
- **Version line:** "Version 1.0.4 · Up to date", or "· Update available", which opens the existing update/changelog dialog, restyled.
- **Errors** (missing index workbook, no PDFs, permission denied, folder moved): shown inline under the actions in the left pane, not as a toast. Each offers "Choose another folder".

### 5.3 Viewer

Build it as in `viewer.html`. Details:

- **Window frame: one merged bar** (*owner approved, replaces the earlier native-bar call*; mockup `viewer-window.html`):
  - The Windows title bar and the toolbar are a single 44 px bar.
  - Layout, left to right: the compass logo (22 px tile), sidebar toggle, project switcher, current spec with ‹ ›, tools, ⋯, then the window controls ─ ☐ ✕ (46 px wide each; ✕ turns `#C42B1C` on hover).
  - Empty bar space drags the window, and double-clicking it toggles maximize.
  - The same merged bar is used on the start screen, with only the logo, "Spec Navigator" and the window controls.
  - **Desktop:** set `decorations:false` in `src-tauri/tauri.conf.json`, and add `core:window:allow-close`, `core:window:allow-minimize`, `core:window:allow-toggle-maximize` and `core:window:allow-start-dragging` to `src-tauri/capabilities/default.json`.
  - **Window controls** use `getCurrentWindow()` from `@tauri-apps/api/window`, exposed through the desktop bridge. Dragging uses the `data-tauri-drag-region` attribute or `startDragging()`.
  - **Snapping:** confirm drag-to-edge snapping and Win+arrow keep working. The Windows 11 snap-layout flyout over maximize is expected to be lost; that is accepted.
  - **Browser edition:** the same bar without the window controls and without dragging.
  - The window title (taskbar / Alt+Tab) and `document.title` read "Project name — Spec Navigator".
- **Project switcher** (toolbar left): opens a menu with the recent projects, "Open folder…", "Open ZIP…", and "Project details…", which opens the Project panel.
- **Spec navigation:**
  - ‹ › and the existing `[` and `]` shortcuts move between specs in the **filtered** list order.
  - Clicking the current-spec title scrolls the sidebar to that row.
- **Toolbar tools:**
  - Highlighter: a toggle (H) with a color dropdown (§5.6).
  - Zoom group: − and + step 25%. Clicking the % shows a menu: Fit width, Fit page, 50/75/100/125/150/200/300%.
  - Page: an editable "3 / 14" field.
  - Find: Ctrl+F.
  - ⋯ menu: Theme; Review reconciliation…; Export audit CSV; Build combined PDF…; About & updates.
- **Sidebar:**
  - Its search replaces `#viewerSearch` and filters the list live by number or title. Ctrl+P focuses it; Enter opens the first match.
  - **Filter chips** replace the big Search Filters panel. Each chip opens a popover with checkboxes for Discipline, Division, Source and Upper-level section (`XX XX`). The existing AND/OR mode and the cascading-facet behavior move into a small "Match all / Match any" switch inside the popover.
  - The "shown / total" count sits at the right of the chips row.
  - The sidebar is resizable (240–420 px) and its width persists. On narrow windows it collapses to an overlay; the sidebar toggle replaces "Full Page".
- **Find bar:** this spec / all specs; ↑ ↓ and Enter/Shift+Enter; Summary opens the existing summary modal, restyled, with its exports unchanged.
  - Within-words vs Standalone and the `;` multi-term syntax move to a small options toggle (`Aa`-style icon) inside the find bar.
  - Esc closes it.
  - "All specs" keeps today's sequential search and per-spec match counts, which are shown in the sidebar rows.
- **Scroll rail:** keep the always-visible rail, restyled to the mockup, with ticks for find hits on the current spec.
- **Status bar:** shows "● Synced" / "● Scanning…" / "● Folder unavailable", the source path (middle-truncated, monospace), and the spec count. The update notice is described in §5.5.
- **Empty and loading states:**
  - While a spec loads: a page skeleton.
  - A spec that fails to open: an inline message with the filename, its full path (monospace) and **Copy path**. *Builder-check call: no opener plugin, so no new dependency.*
  - Filters that match nothing: "No specs match these filters · Clear".

### 5.4 Project panel (replaces the post-load dashboard)

The `#workspace` dashboard is **removed entirely**. That covers the stat tiles, package check, manifest, viewer launch card and combined-PDF panel. Its functions move into a **Project panel**: a right-side sheet over the viewer, opened from the project switcher → "Project details…" or the status bar path.

The panel contains:
- source path and type; sync status; last scanned; "Rescan now";
- counts: index rows, matched, folder-only, index rows not found, rule-excluded;
- the optional-file checkboxes (changing one rescans);
- Review reconciliation… — the existing audit dialog with its tabs, restyled;
- Export audit CSV;
- Build combined PDF… — the title and filename fields and the build button, as a small dialog;
- Change source…;
- a one-line help note: "For a OneDrive or SharePoint folder, right-click it in File Explorer and choose *Always keep on this device*."

The **manifest table** (`#divisionList`) is not carried over; the sidebar list replaces it.

### 5.5 Synced-folder behavior

- **Folder layout** (*owner confirmed*): the synced folder keeps the same layout as today's ACC export.
  - That means `DIVISION NN` folders of PDFs plus `Current Project Specifications Index.xlsx`, so the existing matching and revision rules (`reconcile`, highest `r#`) apply unchanged.
  - New versions may arrive as a new `r#` file beside the old one, or overwrite the same filename. Change detection (below) handles both, because it compares the *selected* file's name, size and mtime.
  - Old revisions may accumulate; the stat-only rescan must stay fast with several hundred extra files. Measure it with a synthetic folder of 3,000 PDFs.
- **Desktop:**
  - Rescan on launch (existing).
  - Also **watch the project folder recursively** with `@tauri-apps/plugin-fs` `watch`. This needs the plugin's watch feature and the `fs:allow-watch` capability; the builder confirms the exact Cargo feature name.
  - Debounce events (about 2 s after the last change), then rescan. A rescan reads directory listings and `stat` only, plus the index workbook if its modified time changed.
- **Browser:** rescan when the window regains focus, plus "Rescan now". There is no live watching.
- **Change detection** (*builder-check call*):
  - **Snapshot:** per project, persist number → {filename, size, mtime, rev} for every included spec. Replace it after every successful scan.
  - **What counts as updated:** after a scan, a spec is updated if:
    - its selected file differs from the snapshot (filename, size or mtime), or
    - its spec number is new.
  - **What doesn't:** specs that disappeared are not counted as updated; the Project panel lists them as "Removed since last scan".
  - **Unseen set:** updated spec numbers go into a persisted per-project **unseen set**.
    - Opening a spec removes it from the set.
    - The status bar shows "N updated specs · Review" while the set is non-empty. Review filters the list to the set.
    - Rows in the set show the green dot.
  - **First scan of a project** (no snapshot yet): take the snapshot and flag nothing.
  - **Optional-file checkbox changes:** rescan, then re-take the snapshot **without** flagging anything. Rule changes are not content updates.
- **The open spec changed on disk:** don't swap it underneath the reader. Show a slim banner above the page: "A newer version of this spec is available · Reload". Reload keeps the page position when the page count allows.
- **Folder unavailable** (OneDrive not running, folder moved): the status bar turns amber; the viewer keeps working with what's already loaded; "Rescan now" retries.
- **OneDrive placeholders:** online-only files download when first read, which can be slow. Show a "Downloading from OneDrive…" state on the page skeleton if a read takes over 1 s. No detection of placeholder files is attempted.

### 5.6 Highlighter

- **Colors:** yellow `#FFE45C`, green `#8BE38B`, blue `#8CC8FF`, pink `#FF9BC8`. Yellow is the default; the last used color persists.
- **Tool:** the toolbar toggle (H) with a color dropdown beside it. While the tool is on, selecting text creates a highlight in the current color.
- **Editing:** with the tool off, clicking a highlight opens a small popover with the four colors and Delete. Right-click does the same.
- **Rendering:**
  - A per-page highlight layer between the canvas and the text layer.
  - Rects come from the pdf.js text layer selection, converted to page space so they survive zoom.
  - Drawn as filled rects with `mix-blend-mode: multiply` at full color (no alpha), so the dark glyphs stay dark.
  - Merge adjacent rects on the same line so the highlight has no seams.
- **Storage:**
  - Extend today's format (`normalizeStoredHighlights`: `specKey`, `pageIndex`, `text`, `rects`) with `color`. Existing highlights migrate as yellow.
  - **Migrating old keys:** old highlights are keyed `pdf.path|size` (`viewerHighlightSpecKey`). On the first open of a project after upgrading, map each old key whose path belongs to that project to `projectId` plus the spec number, then drop the old key.
  - Keep it in local preferences, but raise the cap from the current 1,000 marks or move highlights to IndexedDB; this is the builder's call.
  - Key highlights by **spec number plus project**, not by filename, so they survive revisions.
- **New revisions:**
  - When a spec's file changed since a highlight was made, re-place the highlight by finding its stored `text` on the same page index, then on nearby pages.
  - Highlights that can't be placed are kept, not deleted. A small notice in the status bar ("2 highlights couldn't be placed in this revision · Show") lists their text.

### 5.7 Rendering, scrolling and zoom (pdf.js viewer)

- **One `PDFViewer` instance**, inside our viewport element, displays the current spec. Switching specs calls `setDocument`. The existing bounded loading of one source PDF at a time stays.
- **Use pdf.js defaults for rendering quality.** No custom pixel-ratio multipliers.
  - Keep `maxCanvasPixels` at a sensible bound for memory, which is the builder's call; the limit used today is 48 megapixels.
  - Rely on pdf.js's own handling of the screen's pixel ratio.
- **Include `pdf_viewer.css`** for the text layer, scoped so it doesn't clash with our styles.
- **Ctrl/Cmd + wheel zoom:**
  - Accumulate `deltaY` into a continuous factor, roughly `factor = exp(-deltaY × k)`, so trackpad pinch feels smooth and mouse wheels move about 10% per notch.
  - Anchor the zoom at the pointer.
  - Clamp the zoom to 25–800%.
  - Use pdf.js's `updateScale`, with `drawingDelay` and an origin, if 4.10 exposes it. Otherwise set `currentScale` and correct the scroll position. The builder verifies the API.
  - Keyboard Ctrl/Cmd +/− step 25%; Ctrl/Cmd+0 fits width.
- **Search** (*builder-check call*): **keep the existing matcher for both This spec and All specs**, so counts, the Summary and its exports always agree.
  - That matcher covers within-words/standalone matching, `;` multi-term queries and sentence snippets.
  - Draw the in-page hit highlights ourselves, on the same layer approach as §5.6 but without blending; the current hit is orange.
  - Do **not** use `PDFFindController`.
  - The scroll-rail ticks come from our own match positions.
- **Session restore:** keep the current spec, page and zoom per project (existing preferences).

### 5.8 Polish (owner approved)

All motion is 120–220 ms with ease-out curves, and is disabled under `prefers-reduced-motion: reduce`. None of it may run on the scroll or render path.

- **Pages:**
  - Pages fade in (opacity 0→1, 160 ms) once drawn.
  - Before drawing, a page shows a skeleton outline with a soft shimmer.
  - Pages have layered shadows (`0 1px 1px rgba(0,0,0,.35), 0 6px 14px rgba(0,0,0,.35), 0 22px 48px rgba(0,0,0,.35)`), 2 px radius and 22 px vertical gaps.
- **Panels:**
  - The sidebar slides on collapse/expand.
  - The find bar drops in from the top (translateY −6 px plus fade).
  - The Project panel slides in from the right.
- **Zoom readout:** during Ctrl/Cmd+wheel or Ctrl/Cmd ±, a centered pill (`rgba(18,20,24,.78)` with backdrop blur) shows the zoom percentage in monospace. It fades out 600 ms after the last change.
- **Search feedback:**
  - Jumping to a search hit pulses the hit once (scale 1→1.15→1 with an orange glow).
  - While an All-specs search runs, a 2 px accent progress line under the bar shows progress, and the find bar count shows "214 / 1,184" in accent until it finishes.
- **Spec switching:** with ‹ ›, the old page fades and slides 12 px out in the direction of travel while the new one comes in.
- **Controls:** every control has hover and pressed states and a visible 2 px accent focus ring (`:focus-visible` only). Every icon button has a tooltip naming the action and its shortcut, for example "Highlighter · H", shown after 400 ms.
- **Shortcut overlay:** the `?` key (or ⋯ → Keyboard shortcuts) opens it. It lists Ctrl+O, Ctrl+Shift+O, Ctrl+P, Ctrl+F, Enter/Shift+Enter, `[`/`]`, H, Ctrl/Cmd ± and 0, Esc and `?`.
- **Breadcrumb:** dropped. The toolbar already shows the spec and page, and a breadcrumb collided with the find bar.

### 5.9 Edge cases the builder must handle

- PDFs with rotated or mixed-size pages; scanned PDFs with no text layer (highlighter disabled, with a tooltip saying so).
- A spec number appearing twice when optional files are included (already allowed).
- Very long titles: two-line clamp in the sidebar; single-line ellipsis in the toolbar.
- The watcher firing during a scan: coalesce, so scans never run in parallel.
- A recent project whose path no longer exists: mark it "Not found", offer "Remove" and "Locate…".
- Highlights on a page that no longer exists in a new revision: handled as unplaced (§5.6).

## 6. Constraints

- **Single-file build:** `build-standalone.js` inlines everything into `Spec_Navigator.html`. `pdf_viewer.mjs` and its CSS must be bundled the same way as `pdf.mjs`. The standalone build uses the `legacy/` pdf.js build; use the matching viewer build.
- **No new dependencies** without approval; pdfjs-dist is already present. Also follow the repo's CLAUDE.md:
  - strict TypeScript rules where TS is used;
  - debug logging behind a flag;
  - no stray `console.log`;
  - free canvas/backing stores on teardown;
  - visual verification of all UI changes, in light and dark, and at Windows 125%/150% scaling where possible.
- **Tests:** `npm test` (build plus `qa-test.js` under jsdom) must pass.
  - The tests that assert the old renderer's internals get replaced with behavior tests of the new viewer: 4× focused rendering, canvas eviction counts, the "Fit · 100%" label, "Review package" returning to the dashboard.
  - Keep every reconciliation, revision-rule, audit, export and updater test.
  - jsdom has no real canvas. Test rendering crispness and smoothness manually in a real browser and in the Tauri app, not in jsdom.
- **Releasing:** pushing `main` publishes to every user, because the updater reads `latest.json` from `main`. This work stays on `feat/ui-overhaul` until the owner approves a release. The version bump is the owner's call.
- **Element IDs:** many `qa-test.js` selectors use the current IDs. Keep an ID where the element survives; for removed UI, update the tests along with it, with no shims.

## 7. Left to the builder

- Exact component structure inside the single template, and CSS organization.
- Icon set: inline SVGs in the mockups' 1.7-px stroke style.
- Cap and store for highlights (preferences vs IndexedDB).
- The wheel-zoom constant `k` and the debounce timings, tuned by feel.
- Exact `maxCanvasPixels`.
- How the filter popovers lay out.
- Restyling the existing update/changelog, audit and search-summary dialogs to the new tokens. Same content, new look.
- **Before/after measurement:**
  - Get one or two real spec PDFs from the owner. They were requested and haven't been provided yet.
  - Record text sharpness via screenshot comparison and scroll smoothness via a DevTools performance trace, on the current build vs the new one.

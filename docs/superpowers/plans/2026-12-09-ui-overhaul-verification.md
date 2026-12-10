# UI overhaul: verification report

Branch `feat/ui-overhaul`, verified 2026-12-09 on macOS. The browser checks ran in headless Chromium (playwright-core 1.58.2, borrowed from the Fabricate repo and not added to this repo), which uses software compositing. Windows and WebView2 were not available, so every Windows-only behavior is listed under owner checks.

Fixture: `tmp/vis-dense.zip`. Its General spec is IRS Publication 501, a public, tagged, 31-page PDF with dense small text. It stands in for a real spec PDF. Screenshots, traces, and logs are in `/private/tmp/claude-501/s/625831579648/scratchpad/verification/`, which is outside the repo. Filenames below refer to that folder.

## Results

| Check | Result | Evidence |
|---|---|---|
| `npm test` | PASS: 127/127 unit tests and 28/28 qa lines | `npm-test.log` |
| `npm run desktop:check` | PASS: standalone and desktop builds, then `cargo check` finished with no warnings | `desktop-check.log` |
| Visual sweep: welcome (empty and with a recent project), viewer, find open, highlights in all 4 colors, Project panel, audit, Summary, shortcut overlay, zoom readout | Captured in dark and light at 1280×800 and 1920×1080 (40 screenshots) and compared with the mockups. Layout, bar order, chips, sidebar, status bar, find bar and dialogs match the mockups. There are 8 findings, listed below. | `<view>-<theme>-<w>x<h>.png` |
| Summary modal after a finished search | Captured for a This-spec search (196 hits) and an All-specs search (240 hits, 5 specs). Both were opened only after the status showed "n of N" and the progress state had cleared. | `summary-*.png`, `find-allspecs-in-progress-dark-1280x800.png`, `find-allspecs-done-dark-1280x800.png`, `summary-export-menu-dark-1280x800.png` |
| Viewer at Windows-like scaling | Captured at deviceScaleFactor 1.25 and 1.5 | `viewer-dark-1280x800-dsf1.25.png`, `viewer-dark-1280x800-dsf1.5.png` |
| Step 3: desktop window (`desktop:dev`) | Not performed. The target is Windows and the check needs a visible window, so it is an owner check. | — |
| Step 4: same paragraph, v1.0.4 vs new build, at 100% and 150% | Captured, both cropped to the same page-relative region (p. 3, "Who Must File"). In the new build, 100% and 150% mean actual size: the page is 816 and 1224 CSS px wide. v1.0.4's zoom is relative to fit width, so its closest 0.05 steps were used: Fit 95% (836 px) and Fit 140% (1232 px). See finding 3. | `para-side-by-side-100.png`, `para-side-by-side-150.png`, `para-zoom3x-100.png`, `para-old-*.png`, `para-new-*.png`, `para-boxes.json` |
| Step 4: 5 s fast-scroll CDP trace, 2 runs per build, fit width, 1280×800 | **Long tasks (>50 ms) on the renderer main thread: 0 in both builds (0 ms total), in both runs.** The PerformanceObserver `longtask` count agrees (0). Other numbers, v1.0.4 → new: main-thread busy 2.69/2.73 s → 1.50/1.50 s; tasks >16 ms 44/48 → 3/3; longest task 35.5/32.3 ms → 28.0/31.2 ms; compositor (Viz) thread busy 4.12/3.96 s → 0.41/0.39 s. v1.0.4 renders every page canvas at 4× (3520 px wide for an 880 px page), while the new build renders at exactly the device pixel ratio. | `trace-old-run{1,2}.json`, `trace-new-run{1,2}.json`, `scroll-trace-analysis.json`, `scroll-trace-summary.json` |

The pass counts come from the log: `ℹ pass 127 / ℹ fail 0`, and 28 lines read `…: PASS` with none failing.

## Plan Review Focus

| # | Risk | Status | Evidence |
|---|---|---|---|
| 1 | Windows display scaling at 125%/150% | **Partly verified. There is a concern at 125%.** At 100%, 125% and 150%, the canvas backing store is exactly DPR × CSS size (904 / 1130 / 1356 px for a 904 CSS px page), and no transform is applied to the page or any of its ancestors. In this Chromium, the screen is an exact 1:1 copy of the canvas at 100% and 150% (mean abs diff 0.000), but **not at 125%** (diff 9.5 of 255). See finding 2. Crispness compared with Edge's own PDF viewer is an owner check. | Unit test "PDFViewer gets … no custom output scale"; qa "pdf.js rendering: PASS (… no custom output scale, no translateX(-50%) pages …)"; `pixel-blit-check.txt`; `pixel-blit-dsf1.25-canvas-top-screen-bottom.png` |
| 2 | OneDrive online-only files: "Downloading from OneDrive…" and never looks frozen | Covered by tests only. Online-only placeholder files can't be reproduced here, so this is an owner check. | qa "Synced folder: PASS (… slow read shows Downloading from OneDrive …)" |
| 3 | Burst of file changes during a scan: exactly one follow-up scan, never two in parallel | Covered by tests only. A real Power Automate drop is an owner check. | Unit tests "burst of 50 requests runs once" and "request during a run causes exactly one follow-up, never overlap"; qa "a scan during a PDF build runs after it and ends Synced" |
| 4 | Upgrading from v1.0.4 with highlights and a saved theme | Covered by fixture tests. Not exercised with a real installed v1.0.4 profile, so this is an owner check. | Unit tests "migrated marks are yellow, keep the old file key…" and "migration runs once"; qa "Theme migration: PASS (saved light theme resets to dark once)" and "Highlighter: PASS (v1.0.4 migration to project + spec number in yellow …)" |
| 5 | Open spec replaced on disk mid-read: no jump, Reload banner | Covered by tests only. This needs a folder source with live file replacement, so it is an owner check on desktop. | qa "Synced folder: PASS (… open-spec change shows the Reload banner without reopening and Reload keeps the page …)" |

## Visual findings

None of these were fixed in this task.

1. **The Summary "Export as…" button wraps onto two lines** ("Export" / "as…") whenever the subtitle runs to two lines, as it does after a This-spec search. The button is 81×28 px with `white-space: normal` and a 12.5 px line height. It stays on one line when the subtitle is short (All-specs search). Screenshots: `summary-dark-1280x800.png`, `summary-light-1920x1080.png`, `summary-export-wrap-crop.png`; one-line case: `summary-export-menu-dark-1280x800.png`.
2. **At 125% scaling the page is resampled rather than copied 1:1.** At 125% the page canvas sits at device x = 428.008 and y = −361.25.
   - The x fraction exists because 342.4 CSS px isn't representable in 1/64 px layout units (the actual value is 342.40625). `deviceAlignOffset` treats 0.008 as aligned.
   - y isn't aligned at all, and the scroll position makes it land on quarter pixels at 125%.
   - A control page with a plain DPR-sized canvas and no app code shows this Chromium resamples any fractional device origin at 125% (diff 11.8–22.2), even one of 0.008 px, but snaps at 150% (diff 0.000).
   - Caveat: this is headless software compositing on macOS. WebView2's GPU compositor may snap differently, so the Windows owner check decides.
   - Evidence: `pixel-blit-check.txt`, `pixel-blit-dsf1.25-canvas-top-screen-bottom.png` (canvas on top, screen below, at 4×).
3. **New-build text renders lighter than v1.0.4 at the same page width.** "Solid-ink share" is the fraction of ink pixels darker than 80/255:
   - 100% zoom: 0.29 new vs 0.61 old.
   - 150% zoom: 0.48 vs 0.73.
   - Fit width at DSF 1.25: 0.28 vs 0.67.
   - Fit width at DSF 1.5: 0.52 vs 0.67.

   Laplacian variance, a sharpness proxy, is within 5–17% between the two builds, with v1.0.4 slightly higher. The likely cause is that v1.0.4 renders at 4× and downsamples, while the new build renders at 1×DPR. This isn't a layout defect, but engineers reading small text will notice it, so the owner should judge it on Windows next to Edge. Images: `para-side-by-side-100.png`, `para-side-by-side-150.png`, `para-zoom3x-100.png`, `para-fit-side-by-side-dsf1.25.png`, `para-fit-side-by-side-dsf1.5.png`.
4. **The find bar overruns the viewport by 2 px and nearly touches the scroll rail.** At 1280×800 the find bar's right edge is at 1268 px, the viewport ends at 1266 px, and the rail spans 1270–1276 px, leaving a 2 px gap. The mockup leaves a clear gap before the rail. Screenshots: `find-dark-1280x800.png`, `find-bar-rail-crop-3x.png`.
5. **Ctrl+wheel doesn't return to the starting zoom.** One notch in and one notch out goes 111% → 122% → 110% instead of back to 111%. This was reproduced on every sweep pass: `zoom-readout-dark-1280x800.png` shows 122% and `find-dark-1280x800.png` shows 110% afterwards.
6. **The spec number format is inconsistent in Summary.** The subtitle and group header show `01_23_45_67`, while the rest of the UI shows `01 23 45 67`. Screenshots: `summary-dark-1280x800.png`, `summary-export-menu-dark-1280x800.png`.
7. **The welcome window feels stretched at 1920×1080.** The left column grows to about 980 px wide, so the shortcut hints (Ctrl+O, Ctrl+Shift+O) and the optional-file codes sit about 600 px from their labels. The mockup's column is about 480 px. Screenshots: `welcome-empty-dark-1920x1080.png`, `welcome-recent-light-1920x1080.png`.
8. **The shortcut overlay labels keys two ways.** Most rows use "Ctrl+X", but zoom and fit-width use "Ctrl/Cmd + / −" and "Ctrl/Cmd 0". Screenshot: `shortcuts-dark-1280x800.png`.

## Owner checks (Windows, real data)

None of these were done here.

- [ ] Text crispness at Windows 125% and 150% display scaling, compared with Edge's PDF viewer on the same spec. This includes findings 2 and 3.
- [ ] Repeat the before/after comparison (same paragraph at 100%/150% and a 5 s fast-scroll trace) with a real ACC spec PDF instead of the IRS stand-in.
- [ ] Frameless window: drag by empty bar space, double-click to maximize, resize from every edge, Snap layouts and Win+arrow.
- [ ] Window controls: minimize, maximize/restore, and close turning red on hover.
- [ ] Tauri WebView2 hides the native vertical scrollbar, so the rail is the only one.
- [ ] A OneDrive folder set to "Always keep on this device": the watcher picks up a Power Automate drop, a burst of about 40 files triggers one follow-up scan, and online-only files show "Downloading from OneDrive…".
- [ ] Replace the open spec on disk mid-read: the page doesn't jump and the Reload banner appears.
- [ ] Upgrade from an installed v1.0.4 that has existing highlights and a saved light theme: highlights reappear in yellow on the right spec, and the theme becomes dark exactly once.
- [ ] Signed installer and taskbar/app icon (compass mark).
- [ ] Desktop rescan timing on a folder of about 3,000 PDFs.
- [ ] Filter chips still fit one row in Segoe UI with large counts.
- [ ] Wording of the "Sect." chip label.
- [ ] Release step: bump the version and copy the CHANGELOG "Unreleased" notes into `changelog.json`.

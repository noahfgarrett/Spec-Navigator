# Spec Navigator

Spec Navigator is a single-file HTML app for reconciling a project specification index against division folders and browsing the resulting PDF set without creating one enormous combined document.

## Download and run

Use either edition:

- **Windows desktop:** install the signed `.exe` from the latest GitHub release. The desktop app uses a native folder picker, automatically restores the selected folder, and installs cryptographically verified updates.
- **Portable HTML:** download `Spec_Navigator.html`, open it in current Chrome or Edge, and choose the project ZIP or root folder.

Neither edition requires an account or web server. Project data remains local.

## Matching rules

- Read `Current Project Specifications Index.xlsx` and detect the header row containing Spec Number, Specification, Discipline, Rev, and Date.
- Match `XX_XX_XX_XX` spec numbers, with an optional five-digit value in parentheses.
- Include eligible PDFs that do not match the index as clearly labeled folder-only specs.
- Exclude DAT data sheets, APP appendices, hyphenated building files, and TBL table files by default.
- Allow any optional file category to be included from the start screen; selected optional files may retain duplicate spec numbers.
- When multiple eligible files share a spec number, select the highest standalone `r#` revision.

## Start screen and projects

- The welcome window lists up to 10 recent projects with their spec counts. Select one to reopen it; a project whose folder moved is marked "Not found" and can be located again or removed.
- Open a folder or ZIP with the buttons or Ctrl+O and Ctrl+Shift+O.
- Optional file categories (DAT, APP, hyphenated building files, TBL) are checkboxes on the start screen. After a project is open, the same checkboxes are in the Project panel, and changing one rescans.
- "Reopen last project on launch" is on by default and can be turned off.
- Problems such as a missing index workbook or an unreadable folder appear inline with a way to choose another folder.

## Viewer

- One 44 px bar holds the project switcher, the current spec with previous and next arrows (`[` and `]`), the highlighter, zoom, page number, find, and a menu with theme, reconciliation review, audit CSV export, combined PDF, keyboard shortcuts, and About & updates. In the desktop app this bar is also the window title bar.
- The sidebar lists specs in the current filtered order. It can be resized (240-420 px), collapsed with the sidebar toggle, and shows a green dot on specs that were updated since you last opened them.
- **Go to spec number or title** (Ctrl+P) filters the list live; Enter opens the first match.
- Filter chips for Discipline, Division, Source, and Section open checkbox popovers with a **Match all / Match any** switch.
- A spec that cannot be opened shows its filename and full path, with a **Copy path** button.
- Press `?` for the keyboard shortcut overlay.
- Animation is short and is turned off when the operating system asks for reduced motion.

## Zoom

- Pages are drawn by the PDF.js viewer, so text stays sharp at the screen's pixel ratio.
- Ctrl/Cmd plus the mouse wheel (or trackpad pinch) zooms smoothly from 25% to 800%, anchored beneath the pointer. A readout shows the current percentage.
- The `+` and `-` buttons and Ctrl/Cmd `+` or `-` move in 25% steps; Ctrl/Cmd 0 fits the width.
- Click the percentage for a menu: Fit width, Fit page, and preset levels.

## Find

- Ctrl+F opens the find bar. Search **This spec** or **All specs**; Enter and Shift+Enter (or F3) move between matches, and ticks on the scroll rail mark hits on the current spec.
- The **Aa** options switch between matching inside longer words and whole words only, so `Rod` can exclude `pRODuce`, and allow `;` to search several terms at once.
- All-specs search shows progress and per-spec match counts in the sidebar.
- **Summary** exports the results as Word (`.docx`), Excel (`.xlsx`), or PDF (`.pdf`).

## Highlights

- Press `H` or use the highlighter button, choose yellow, green, blue, or pink, then select text to highlight it. Highlights blend with the page so the text stays readable and do not change the PDF.
- With the tool off, click a highlight to change its color or delete it.
- Highlights belong to a spec number within the project, so they carry over to new revisions. When the text cannot be found in a new revision, the highlight is kept and a notice in the status bar lists it.
- Scanned PDFs with no selectable text cannot be highlighted.

## Project panel

Open it from the project switcher (Project details…) or the status bar path. It shows the source, sync status, last scan time, and counts (index rows, matched, folder-only, not found, excluded), plus the optional-file checkboxes, **Review reconciliation…**, **Export audit CSV**, **Build combined PDF…**, and **Change source…**.

## Synced folder (OneDrive / SharePoint)

A project folder that is synced from OneDrive or SharePoint keeps the same layout as an ACC export: `DIVISION NN` folders plus the index workbook.

- The desktop app watches the folder and rescans a couple of seconds after changes settle. The browser edition rescans when the window regains focus, and **Rescan now** is always available.
- The status bar shows Synced, Scanning, or Folder unavailable. If the folder disappears, already loaded specs keep working until it returns.
- Specs whose file changed (or that are new) get a green dot, and the status bar shows "N updated specs · Review" to list them. Opening a spec clears its dot. Changing optional-file checkboxes is not treated as an update.
- If the spec you are reading changes on disk, a banner says "A newer version of this spec is available" with a **Reload** button; the page is not swapped under you.
- Online-only files download when first read, so a slow open shows "Downloading from OneDrive…".
- **Tip:** in File Explorer, right-click the folder and choose **Always keep on this device** so PDFs open without waiting for a download.

## Search scope

- Selected filter categories are combined (Match all, the default); choices that cannot match are hidden. Several choices inside one category are inclusive.
- Match any includes a spec when any selected division, section, discipline, or source matches.
- The text query is applied within the resulting scope.

## Session continuity

Theme, viewer location, zoom, search settings, optional-file choices, highlights, and the unseen-update list are saved locally per project. In the desktop app, recent projects are reopened by path. In Chrome or Edge, a folder opened with the dedicated folder picker is stored as a directory handle and reopened when permission remains granted. Browser security does not allow a ZIP to be silently reopened; choose it again when needed.

## Privacy and updates

Project files are processed entirely on the device and are never uploaded.

On launch, the app makes one small request to the public `latest.json` file in this repository. If its semantic version is newer, the app shows the published changelog and offers to download the complete versioned application, such as `Spec_Navigator_v1.1.0.html`. The packaged application is fetched only after the user clicks the download button and is checked against the manifest's size and SHA-256 digest when supported by the browser.

## Development

Requirements: Node.js 20 or newer. Desktop builds also require the stable Rust toolchain and the [Tauri 2 platform prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
npm install
npm run build
npm test
npm run desktop:check
npm run desktop:dev
```

The production build is `Spec_Navigator.html`. The build script embeds JSZip, SheetJS, pdf-lib, pako, PDF.js, the PDF.js worker, the application version, and the changelog into that one file.

`npm run build:desktop` builds the same interface into `desktop-dist/index.html` and injects only the native Tauri bridge. The bridge supplies recursive native folder access, persisted folder scope, installer updates, and relaunch support. The browser build does not include or depend on that bridge.

## Desktop update trust

Desktop updates use two independent signatures:

- Azure Artifact Signing adds the Windows Authenticode publisher signature and trusted timestamp to the application and installers.
- Tauri's updater key verifies the exact final installer before it can replace an installed copy.

The updater public key is committed in `src-tauri/tauri.release.conf.json`. Its private key lives outside the repository at `~/.tauri/spec-navigator.key` and must also be backed up securely. Losing that private key prevents existing installations from accepting future updates; exposing it would let another party create updates those installations trust.

The Windows release workflow authenticates to Azure with GitHub OIDC, so it does not store an Azure client secret. It requires three GitHub Actions secrets (`AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`), one updater secret (`TAURI_SIGNING_PRIVATE_KEY`), and three repository variables (`AZURE_ARTIFACT_SIGNING_ENDPOINT`, `AZURE_ARTIFACT_SIGNING_ACCOUNT`, `AZURE_CERTIFICATE_PROFILE`).

## Publishing an update

1. Bump `version` in `package.json`.
2. Add the same version to the top of `changelog.json`.
3. Run `npm test`.
4. Run `npm run prepare-release`.
5. Commit and push the source, `Spec_Navigator.html`, and `latest.json` together.

`prepare-release` rebuilds the application, creates `Spec_Navigator_vX.Y.Z.html`, and regenerates `latest.json` with that exact filename, byte size, and SHA-256 digest. Existing copies will detect the new version the next time they are opened or refreshed.

For a Windows release, push the release commit to `main`, then manually run **Signed Windows desktop release** in GitHub Actions. The workflow runs the browser regression suite, builds the Tauri application, signs both the inner executable and final NSIS/MSI installers with Azure Artifact Signing, verifies each Authenticode signature, signs the final NSIS installer for the Tauri updater, generates `latest-desktop.json`, and publishes the release assets under the matching `vX.Y.Z` tag.

## Main files

- `spec-navigator.template.html` - editable application source
- `build-standalone.js` - single-file bundler
- `qa-test.js` - end-to-end synthetic package and viewer checks
- `changelog.json` - changelog embedded in the app
- `prepare-release.js` - release manifest generator
- `build-desktop.js` - desktop frontend builder and native bridge injector
- `desktop/desktop-bridge.js` - native folder and updater integration
- `src-tauri/` - Tauri 2 application, permissions, icons, and release configuration
- `.github/workflows/desktop-release.yml` - signed Windows release pipeline
- `prepare-desktop-update.js` - Tauri updater manifest generator
- `latest.json` - one-request public update manifest
- `Spec_Navigator.html` - downloadable packaged application
- `Spec_Navigator_vX.Y.Z.html` - versioned release downloaded by users

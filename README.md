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
- Allow any optional file category to be included from the landing page; selected optional files may retain duplicate spec numbers.
- When multiple eligible files share a spec number, select the highest standalone `r#` revision.

## Viewer zoom

- The `+` and `-` buttons and Ctrl/Cmd `+` or `-` move in 25% steps.
- Ctrl/Cmd plus the mouse wheel moves in 5% steps when the pointer is directly over a PDF page.
- Mouse-wheel zoom keeps the document point beneath the cursor anchored in place.
- Wheel gestures keep the existing page visible and defer the sharp rerender until the gesture settles, including when crossing fit width.
- Only the focused page and two pages on each side are rendered, at a resolution that follows the zoom level.
- The in-app scroll rail stays visible even when operating-system scrollbars are hidden.

## Viewer tools

- Use **Full Page** to hide or restore the virtualized specification list.
- Enable **Highlight**, then drag across embedded PDF text to create a non-destructive in-app highlight. Click a saved highlight with the tool off to remove it.
- Switch between the light interface and a dark gray theme with blue accents.
- Search summary results can be exported as Word (`.docx`), Excel (`.xlsx`), or PDF (`.pdf`).

## Search scope

- AND mode is the default. Selected categories are combined, and every other filter list immediately hides choices that cannot match.
- Multiple choices within one category remain inclusive; for example, two checked disciplines match either discipline while still respecting selected divisions and sections.
- OR mode keeps all filter choices visible and includes a spec when any selected division, section, discipline, or source matches.
- The text query is applied within the resulting AND or OR scope.
- **All Specs** is under **Search Filters**.
- Word matching can include text inside longer words or require standalone words and phrases, so `Rod` can exclude `pRODuce`.

## Session continuity

Theme, viewer location, zoom, search settings, optional-file choices, and in-app highlights are saved locally in the browser. When a folder was opened with Chrome or Edge's dedicated folder picker, Spec Navigator also stores its directory handle locally and reopens it automatically when permission remains granted. Browser security does not allow an arbitrary ZIP or fallback file selection to be silently reopened; use **Change folder or ZIP** when needed.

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

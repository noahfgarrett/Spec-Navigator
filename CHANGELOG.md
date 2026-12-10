# Changelog

## Unreleased - redesigned interface

- A new start screen lists your recent projects so you can pick up where you left off
- One slim top bar replaces the old toolbar, and the project dashboard is now a Project panel
- Pages look sharper at every zoom level, and Ctrl or Cmd plus the wheel zooms from 25% to 800% around the pointer
- A new sidebar lets you jump to a spec by number or title and narrow the list with filter chips
- A floating find bar searches the current spec or all specs, with options for whole words and several terms at once
- Highlight text in yellow, green, blue, or pink; highlights now follow a spec when a new revision arrives
- Folders synced from OneDrive or SharePoint are watched for changes, with green dots on updated specs and a prompt to reload the one you are reading
- Press ? to see every keyboard shortcut

## 1.0.4 - 2026-08-13

- Adds the installable Tauri 2 desktop application with native recursive folder access and automatic folder reopening
- Adds signed Windows NSIS and MSI release automation through Azure Artifact Signing and GitHub OIDC
- Adds cryptographically verified in-app desktop updates with a dedicated offline updater key
- Updates SheetJS and PDF.js to maintained releases and clears the production dependency audit

## 1.0.3 - 2026-08-13

- Search Filters now combines all-spec search, AND or OR scope facets, and standalone-word matching
- Search summaries export to Word, Excel, or PDF, and selectable PDF text supports non-destructive in-app highlights
- DAT, APP, hyphenated building, and TBL files can be included on demand while preserving duplicate spec numbers
- A visible document scroll rail, stronger sharp rendering, aligned controls, Full Page view, and dark mode polish the viewer
- Folder handles, viewer position, filters, theme, and highlights persist locally when browser permissions allow

## 1.0.2 - 2026-08-12

- Ctrl or Cmd wheel zoom now crosses fit width without flashing or snapping the page
- AND scope mode dynamically hides filter choices that cannot match the current selections
- OR scope mode searches the union of any selected divisions, sections, disciplines, or sources

## 1.0.1 - 2026-08-12

- Zoom buttons and keyboard shortcuts now move in 25% steps
- Ctrl or Cmd plus the mouse wheel zooms in smooth 5% steps
- Mouse-wheel zoom stays anchored beneath the cursor

## 1.0.0 - 2026-08-12

- Virtualized specification viewer with sharp, bounded PDF rendering
- Excel index reconciliation with folder-only and rule-excluded audits
- Division, section, discipline, and source-scoped text search
- Occurrence highlighting, sentence summaries, and smooth keyboard zoom
- Optional lossless combined PDF with contents links and exact return links
- Built-in changelog and full-application update downloads
- Versioned application filenames for every downloaded release

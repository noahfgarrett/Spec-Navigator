# Release checklist

1. Update `package.json` to the new semantic version.
2. Add a newest-first entry with the identical version to `changelog.json`.
3. Run `npm install` if dependencies changed.
4. Run `npm test` and require every check to pass.
5. Run `npm run prepare-release`.
6. Confirm the version is embedded in `Spec_Navigator.html`.
7. Confirm `Spec_Navigator_vX.Y.Z.html` exists and `latest.json` reports that exact filename, version, file size, checksum, notes, and trusted raw GitHub URL.
8. Update `CHANGELOG.md`.
9. Commit and push all release files together to `main`.
10. Confirm the Azure Artifact Signing identity and certificate profile are active.
11. Run the `Signed Windows desktop release` workflow from `main`.
12. Require the workflow's Authenticode verification step to report `Valid` for the application and both installers.
13. Confirm the GitHub release contains the NSIS installer, MSI installer, updater `.sig`, and `latest-desktop.json`.
14. Install the signed NSIS build on a clean Windows machine and verify its publisher, folder reopening, PDF rendering, search, exports, and update check.

Do not publish `latest.json` before its matching HTML. The release commit should move both files atomically so existing applications never receive a manifest for an unavailable package.

Do not replace or regenerate the Tauri updater key for ordinary releases. Existing desktop installations permanently trust the public key embedded at build time. Back up `~/.tauri/spec-navigator.key` in a secure credential vault before the first public desktop release.

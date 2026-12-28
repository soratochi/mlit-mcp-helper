# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.3] - 2026-12-28

### Security

- Applied commercial-use data restrictions before writing upstream responses to disk cache (and dropped raw unfiltered text), and avoided caching unparseable text referencing restricted layers. Pre-existing cached entries are also sanitized on read.
- Restricted report `map_url` links in `scripts/area-report-html.mjs` and `scripts/area-report.mjs` to `http:` and `https:` schemes only.
- Pinned GitHub Actions in `.github/workflows/publish.yml` to commit SHAs, disabled checkout credential persistence, and removed the floating `npm install -g npm@latest` step (relying on Node 24's bundled npm >= 11.5.1).

## [0.1.2] - 2026-12-12

### Fixed

- The server now reports its version (`serverInfo` and upstream `clientInfo`) from `package.json` instead of a hard-coded `0.1.0`.

## [0.1.1] - 2026-12-12

### Changed

- Updated dependencies: zod 4, vitest 5.
- Publishing to npm now runs from GitHub Actions with Trusted Publishing (provenance attached).

## [0.1.0] - 2026-12-10

### Added

- First public release.
- Tools: `resolve_area`, `build_spatial_query`, `mesh_to_bbox`, `mlit_list_tools`, `mlit_call_compact`.
- GeoJSON compaction, upstream cache, spill-to-disk for large responses.
- Bundled municipality dictionary built from MLIT National Land Numerical Information N03 (2026-01-01, CC BY 4.0).
- Withholds Reinfolib layers that are non-commercial in listed prefectures/municipalities (always on).
- `npx mlit-mcp-helper` entry point.

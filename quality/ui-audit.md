# UI release checklist

[Русский](ui-audit.ru.md) · [Testing guide](README.md)

Run `npm run test:ui` with Node 24, Edge and FFmpeg with VP8 support in `data/tools/ffmpeg.exe` or `FFMPEG_PATH`. In PowerShell, set `$env:UI_CAPTURE='1'` for screenshots in `.build`. The tests use local fixtures and a silent synthetic video.

- **Dialogs** — dragging across the dialog boundary keeps it open. Clicking or tapping the backdrop closes it. Escape and outside clicks leave an active Recycle Bin operation running.
- **Folders** — add, scan and disconnect. Show the path, item count and consequences before confirmation. Cancel sends no DELETE.
- **Selection** — verify scrolling, range selection, all filtered pages, cancel and filter changes. Protect favorites. Check both privacy scopes. The removal counter opens the unfiltered queue in its scope. Only confirmed marked items go to the Recycle Bin.
- **Media** — navigate, toggle full screen, play, pause, seek and change volume and speed. A delayed save must not restore an old frame.
- **Privacy** — hide thumbnails before reveal. Conceal after scrolling, navigation and Back. Verify hidden items disappear from album covers and counts.
- **Collections** — search by name, city, topic and date. Check empty results, reset, focus and scroll restoration past the first page. Test both Back controls. Create and delete albums, change a cover and restore automatic selection.
- **People** — name, hide, restore, select and merge portraits. Change the retained face on a shared photo and undo a merge.
- **Processing** — distinguish paused, running and skipped files. Open errors, reveal a file, retry processing and navigate to model settings from an alert.
- **Settings** — check model selection, consent to download or remove, cancellation, stale plans and unavailable models. Preserve a rule draft during navigation. Test canceling, stopping and resuming a recheck.

## Release checks

Run `review-ui.js` at 1440×900, 1280×720 and 390×844 and `journeys.js` at 1440×900, 1024×640 and 390×844. Inspect screenshots for overflow, overlap and layout shifts. Check Vue and JavaScript errors and unexpected requests.

Verify tray model discovery and model checks in the installed build. Use read-only checks with an existing library. Compare integrity, item counts, decisions and reference results. Mock APIs cannot verify real model downloads or synchronized folder behavior. Reproduce each bug in a small test and assert the request, result and final display.

`quality/long-review.js` uses Edge with 4,000 in-memory SQLite rows, testing skip, reload, resume, 100 quick decisions across page boundaries, undo, copy choices and large videos. A list reload per decision is a regression. Check live updates separately because this scenario disables the stream.

`test/review-workflow.test.js` checks private isolation, stale plans, atomic undo, filters, duplicate names and replaced keepers with temporary files and a simulated move.

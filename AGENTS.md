# AI Photo Manager

Start with [README.md](README.md). This Windows app indexes local photos and videos and helps people choose what to keep. Before changing media processing, trace one file from import to the user's decision.

- `frontend/main.js` and `frontend/App.vue` start Vue. Catalog updates arrive over SSE. For event changes, check `frontend/library-updates.js` and reconnecting tabs.
- `server/main.js` serves HTTP, `server/worker.js` runs background jobs and `server/db.js` manages SQLite. See `server/review*.js` for selection, `server/people.js` and `server/face-groups.js` for faces, `desktop/` for the Windows shell and `shared/library.js` for shared logic.
- Preserve manual decisions across reanalysis and model changes. Set a separate `PHOTO_DATA_DIR` for tests and use copies of synthetic media. Leave originals untouched. Keep images, coordinates, faces, names and logs inside the test environment.

## Verification

Use Node.js 24+, `npm ci` and `npm run check`. For interface changes read [the testing guide](quality/README.md) and run `npm run test:ui` with a separate catalog. Check progress across a restart and with two tabs open. Test the installer and system tray separately from the Vue build.

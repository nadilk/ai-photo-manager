# Quality checks

[Русский](README.ru.md) · [UI checklist](ui-audit.md) · [Development](../docs/development.md)

## Browser checks

Run `npm run test:ui` before releasing gallery changes. Playwright uses an isolated Edge profile, synthetic previews and test APIs. Use `UI_BROWSER=chrome` for Chrome or `UI_CAPTURE=1` to save screenshots to `.build`.

Check range selection in both directions across the second page and after scrolling, Escape, searches, filters and the absence of writes on selection. Check grid stability and the Recycle Bin dialog's title, progress spacing, counter and stop control. Exercise bulk actions with no results, a single file, several screens and at the limit. Verify the actual affected files, exclusions and cancellation. Button counts must reflect the whole action across pages. Only use disposable test media.

## Reference checks

`npm test` runs synthetic cases. The separate `npm run quality` compares existing results with independent annotations. It reads SQLite without running inference or changing the queue. To measure a model change, generate fresh answers first.

The default reference file is `%LOCALAPPDATA%\AI Photo Manager\Quality\reference.json`. Override `PHOTO_QUALITY_DIR` and `PHOTO_DATA_DIR` for isolated catalogs. Keep images, references and reports outside Git. A content SHA-256 follows file moves and renames. Review changed files again.

1. Inspect the media before viewing the prediction. Record only verifiable traits. Use score ranges and include negative examples.
2. Use `regression` for known failures and `holdout` for unseen cases. Keep each burst in one split. Replenish the holdout after tuning.
3. In `expect` use `topics`, `exclude`, `issues`, `noIssues`, `private`, `review`, `min`, `max` or `below` (another case ID). `video` checks timestamp coverage. `personal` can be `review`, `keep` or `default`. Compare the same rule and mode after processing finishes.

```json
{
  "version": 1,
  "cases": [{
    "id": "Q001",
    "digest": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "kind": "photo",
    "split": "regression",
    "note": "Fish in a pond",
    "expect": { "topics": ["animals", "outdoors"], "review": false, "min": 5 }
  }]
}
```

Run `npm run quality -- --baseline` before changing rules. Each annotation version has its own write-once baseline. Model output cannot serve as ground truth. Run `npm run quality` again to see new failures and fixes. Exit codes are 0 for agreement, 1 for mismatches and 2 for incomplete coverage. Review checks use automatic recommendations before manual choices and extra exact-duplicate checks.

## Topics and bursts

An optional `navigation.json` alongside references enables `node quality/navigation.js` during the quality run. Use `themes` entries with `digest` and `theme`, plus `pairs` entries with `left`, `right` and `same`. Identify items by SHA-256. For split bursts include a positive control pair in each part. Wait for comparisons to finish. Review hidden, missing or manually changed cases separately.

## New samples

Run `node quality/sample.js --checkpoint` to record the available analyzed public files locally. Later `node quality/sample.js` lists up to 20 new cases including videos, showing IDs and media types only. It skips copies, previously labeled bursts, private and rejected files. Inspect previews and video frames, record expectations, then compare predictions and update the checkpoint.

Use optional video expectation `origin` with `playback`, `accidental`, `other` or `insufficient` to check confirmed observations separately from the initial `video` timeline. Missing observations count as missing predictions. The optional boolean `queue` checks actual public review membership after user decisions. Keep those cases separate from blind quality measurements.

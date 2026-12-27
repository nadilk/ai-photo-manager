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

### Reading the report

Each split reports passed, mismatched and skipped checks by group. A case with any skipped check is incomplete. Its other checks still count, even if they fail. A single file can have several related mismatches.

| Group | What it measures |
| --- | --- |
| `technical` | Topics, defects, predicted privacy and video timeline coverage. For videos, `origin` checks an additional observation (`playback`, `accidental`, `other` or `insufficient`). A missing observation only skips `origin`. |
| `selection` | Independent expectations for `review` (catalog `for_review` before duplicate handling) and score bounds or comparisons. These values can reflect rule or learning effects. |
| `personal` | The stored rule answer. An explicit `default` means the rule did not apply. A missing answer is skipped. |
| `dependent` | Expected consequences of a personal rule. They are checked whenever an answer exists, including a wrong answer. |
| `queue` | Boolean membership of the selected file in the public review queue after visibility, decisions, favorites and duplicates. Keep this separate from blind measurements. |

`min`, `max` and `below` use one recommendation score. The report caps `score` at 3.5 for a personal `review` or an active utility recommendation (`utility_reason` present and `for_review=1`). This excludes the album's 6.5 display cap for documents and screens. Older schemas without `utility_reason` only support the personal cap.

For version 1 cases with `personal: "review"`, the report treats `review: true` and `max` of 3.5 or higher as dependent. With `personal: "keep"`, only `review: false` is inferred. Without a personal expectation, selection checks always stand on their own. To override inference, add `"dependsOnPersonal": ["review", "max"]` alongside `expect`. The list replaces all inferred dependencies. Use only fields present in `expect` from `review`, `min`, `max`, `below` and include a `personal` expectation. Use `[]` for independent selection checks.

The report separates `ruleOff`, `outsideRuleScope`, `noCaption` and `rulePending` from unavailable files and unfinished or failed analysis. A pending answer may be waiting for a retry. Stored answers survive a pause and still count. The queue summary counts available reference digests, once for the selected file and separately for any copy. Selection prefers completed analysis, then a primary copy, then the lowest catalog ID.

### Comparing snapshots

Run `npm run quality -- --baseline` before changing rules. Each reference file version has its own write-once baseline requiring complete coverage. Model output cannot serve as ground truth. Run `npm run quality` again after processing. Exit codes are 0 for agreement, 1 for mismatches and 2 for incomplete coverage, even with mismatches.

Only checks completed in both snapshots are compared. The tool warns about changed models, catalog rules, learning, personal mode, revision or scope and older baselines without context. Identical metadata cannot establish identical prompts, training examples, manual decisions or available copies. Compare the same files under controlled settings before attributing changes to a model.

## Topics and bursts

An optional `navigation.json` alongside references enables `node quality/navigation.js` during the quality run. Use `themes` entries with `digest` and `theme`, plus `pairs` entries with `left`, `right` and `same`. Identify items by SHA-256. For split bursts include a positive control pair in each part. Wait for comparisons to finish. Review hidden, missing or manually changed cases separately.

## New samples

Run `node quality/sample.js --checkpoint` to record the available analyzed public files locally. Later `node quality/sample.js` lists up to 20 new cases including videos, showing IDs and media types only. It skips copies, previously labeled bursts, private and rejected files. Inspect previews and video frames, record expectations, then compare predictions and update the checkpoint.

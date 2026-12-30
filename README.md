# AI Photo Manager

[Русский](README.ru.md) · [Download for Windows x64](https://github.com/nadilk/ai-photo-manager/releases/latest/download/AI-Photo-Manager-Setup.exe) · [User guide](docs/guide.md)

Back from a trip with a thousand photos? AI Photo Manager groups similar shots, helps you pick the best ones and finds exact copies. Later, when you want to see that little house by the lake again, try searching for it in words.

Choose the folders you want to browse. Photos and videos are analyzed on your computer. No cloud account is required.

![Library with filters, favorites and ratings on the thumbnails](docs/screenshots/library-en.jpg)

*The photos in this example are AI-generated.*

## Things to try

**Review.** Start with the shots the app suggests taking another look at. Open a photo to see why it was flagged. Press **K** to keep it, **D** to mark it for removal or **→** to skip it. Moving files to the Windows Recycle Bin takes a separate confirmation. Deleting a synced file can affect other devices.

**Video review.** The app checks sampled frames for a program filmed off a screen or an accidentally covered camera. It asks the local model for a second opinion before suggesting review. Existing videos are checked in the background, with progress saved across restarts. You can pause from the progress menu. Review never deletes anything automatically.

**Photo ratings.** Two shots can look almost identical until you notice the sharper face in one and the smile in the other. Open a photo to compare sharpness, lighting, composition and timing.

![Photo detail with a description and four ratings](docs/screenshots/detail-en.jpg)

*The photo in this example is AI-generated.*

**Private.** When you show family your vacation photos, you probably want to scroll without surprises. The model considers clothing and surroundings together. A swimsuit by the pool usually stays in the library. A photo in underwear, an intimate scene or an ambiguous shot may be hidden in **Private**.

Go to **Private → Show private items** to check. Use **Move to library** or **Make private** to correct a mistake. Originals stay in their folders. Check before sharing, especially with videos, where the model sees only sampled frames.

Use **Select** in either view to change privacy or mark several files for removal at once.

**My albums.** Select photos and click **Add to album**. One photo can be in both “Summer at the beach” and “Best of the year” without taking up extra disk space. Albums and topics use the highest-rated shots as covers. To pick your own, open the collection, click **Select**, choose one shot and click **Set as cover**.

![Choosing a cover for the “Summer in the mountains” album](docs/screenshots/album-en.jpg)

*The photos in this example are AI-generated.*

## Get started

1. [Download the installer](https://github.com/nadilk/ai-photo-manager/releases/latest/download/AI-Photo-Manager-Setup.exe). It’s unsigned, so Windows may show a warning. The [release page](https://github.com/nadilk/ai-photo-manager/releases/latest) includes the SHA-256 checksum.
2. Leave **FFmpeg** selected for video support. Choose a model or click **Later**.
3. Open the app from the tray and choose **Add folder**. Try one small folder first. The library opens in your browser. You can close the tab while analysis continues.

## Updates

From 2.7.0 the tray checks GitHub for stable releases once a day. The request includes no library data. Right-click the tray icon and choose **Updates → Check for updates** to check manually. The app verifies a signed release digest and the downloaded installer before restarting. To allow unattended upgrades, enable **Updates → Install updates when idle**. Close the library tabs and let analysis finish. For older versions, run the latest installer once.

## How processing works

The tray and library share the same progress snapshot. The video percentage refers to the video queue. Deferred work stays incomplete until a retry. If an open tab detects a newer server, finish working with your selection and reload the tab.

**Updating suggestions** uses saved results without sending files back to the model. The progress menu shows when suggestions were last updated successfully. Main analysis can finish even if you stopped a personal rule recheck for older files.

While the model analyzes one file, the app can prepare the next photo or video in memory if the computer has enough resources. It checks the queue again before using that preview. Pausing analysis clears the prefetched data. Identical requests can reuse a validated answer during the same pass.

New clips share one set of sampled frames across checks. Existing 2.7.0 results remain valid. The worker skips protected clips. Only suspected playback or accidental recordings need confirmation. Incomplete coverage cannot confirm either.

The Windows installer includes a helper that reports individual Recycle Bin receipts. For an unconfirmed move, check the source folder and Recycle Bin before trying again. Scanning verifies content after a timestamp change and preserves decisions and albums on unambiguous renames within a source.

## Which model should I choose?

All three models work both as built-in downloads and through an existing [Ollama](https://ollama.com/download/windows) installation.

| Model | Model size | When to choose it |
| --- | ---: | --- |
| [`qwen3.5:9b`](https://ollama.com/library/qwen3.5:9b) | 6.6 GB | Start here if you have enough memory. |
| [`qwen3-vl:8b-instruct`](https://ollama.com/library/qwen3-vl:8b-instruct) | 6.2 GB | If you prefer Qwen3-VL. |
| [`qwen3-vl:4b-instruct`](https://ollama.com/library/qwen3-vl:4b-instruct) | 3.3 GB | The smallest option for limited memory. |

Open **AI settings → Analysis model** to switch models, remove a built-in copy or download it again. Your existing ratings and decisions stay in place.

## Make review your own

In **AI settings → My selection rules**, try “Keep concert photos even when they’re dark.” Leave **Check photos and video frames directly** enabled and click **Save rule**. This lets the model spot details missing from captions. Choose **Entire library** to recheck existing photos or **New files only**. You can stop and resume a recheck.

Simple requests such as “Keep photos of landscapes” and “Review videos of screens” can limit checks to one media type. Look for a hint under the rule. Mention “photos and videos” to include both.

To try a rule, choose **Sample of 150 files → Start preview**. Compare matches in the main library with changes to the review queue. A match for a photo already in review won't add it twice. Click an example to enlarge it, use the arrow keys to browse and press Esc to close. Viewing examples leaves your files and decisions untouched.

Results for the entire library may differ. Cancel or continue with **Preview entire library** to reuse completed checks. **Apply to entire library** becomes available once the full preview is ready. Files marked **Not scheduled** can be checked later. Stopping a recheck preserves existing results and still checks new arrivals.

The app can suggest an old instrument reading for review even without a personal rule. This suggestion requires evidence of a measurement and a known capture date at least 90 days ago. It excludes documents, important personal contexts and medical readings. Other reasons, such as defects, copies and your own rules, can still apply. Favorites and manual decisions take precedence. A check never deletes files.

**Learn from my decisions** uses your individual choices to refine recommendations once enough similar examples span at least five capture dates. Switch it off in the same settings.

[Build from source](docs/development.md) · [Report a bug](https://github.com/nadilk/ai-photo-manager/issues/new/choose) · [Security](SECURITY.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY.md)

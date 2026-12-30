# Using AI Photo Manager

[Getting started](../README.md) · [Русский](guide.ru.md)

Find the version under AI Photo Manager in the sidebar. You can also hover over the tray icon or right-click it and read the first menu item.

## Folders and files

Choose **Library folders** to add a directory, run a scan or disconnect a folder. Disconnecting removes that folder’s catalog entries, ratings and manual decisions. The originals stay on disk. Save a copy of the catalog before disconnecting a folder you plan to use again. Files stored only in the cloud must be downloaded to the device for analysis.

The tray icon opens the library. Right-click it to pause analysis, disable startup at Windows sign-in or quit the local server. Pausing AI analysis still lets the app index files. You can close the browser without interrupting a scan. Check the bell for missing models, files that could not be decoded and folder errors. In the error list, click **Show in File Explorer** to locate the file.

## Finding photos

* Topics overlap. A pond with fish can appear in Nature and Animals. Manually choosing a topic replaces the automatic set.
* People groups repeated faces from the main gallery. Name or hide a face, merge groups, undo the last merge or detach a wrong match from a photo. Check suggestions before merging.
* Places uses GPS metadata to estimate the nearest city. The catalog keeps its original place naming convention to avoid splitting a city when you switch languages.
* Events use capture time, location and related scenes. You can edit suggested titles. Bursts use timing and visual similarity. A long burst may have several picks.
* Use **F** for full screen. During video playback, use Space to pause, arrow keys to seek five seconds, Shift and arrows to change files, and M to mute. HDR previews are tone-mapped to SDR. Compatible playback copies are created on demand.

## Understanding a recommendation

Photos of damage or equipment labels can appear in **Review** based on evidence in the photo itself. Similar views help identify a series. Repetition alone does not lower the rating. Choose **Keep** or add a favorite to dismiss the recommendation.

The app distinguishes personal results from temporary readings in photos and short videos. For example, it can retain a blood pressure reading and suggest a utility meter reading for review after 90 days from capture. Video recommendations based on a reading require samples spanning the clip and a duration of at most 30 seconds. Technical defects and personal rules still apply separately.

**One-time information** means the content appears to serve a single action or show a temporary status. For eligible photos and videos up to 30 seconds long, the app checks whether the content could still be useful as evidence, a reference or a memory. If it could, or the time horizon is unclear, the app skips this recommendation. It only appears at least 90 days after capture. The app may check eligible items in the background when updating a catalog. Your decisions and favorites stay in place.

The model may classify an equipment label as a document. For these records the app checks the capture date and looks for an identifier on a tag physically attached to the equipment. A number alone is insufficient. Recognized warranties, manuals and receipts are protected from this suggestion.

The four scores describe sharpness, lighting, composition and timing. The album score can be lower for documents, screenshots, temporary shots or clear defects. A low priority does not by itself mean you should delete a photo. Check the image and the explanation in the detail view.

In **AI settings → My selection rules**, describe what to keep and what to review. **Check photos and video frames directly** uses the image and sampled video frames. Turn it off for faster caption matching. Existing rules keep their previous mode on upgrade.

**Save rule** lets you recheck the **Entire library**, apply it to **New files only** (older items return to standard recommendations), or cancel. **Stop rechecking** preserves completed results. **Check remaining files** resumes the pass. Clear the text and save to disable the rule. Manual decisions and privacy settings take priority.

Individual decisions influence future suggestions for similar scenes. A change requires five supporting votes across different capture dates and 80% agreement. Undo removes the contribution. Bulk actions, private items and exact copies are excluded. After recycling, the catalog removes the item, previews and playback copies. Learning may retain its caption, capture day, scores, features, similarity vector and content hash. This does not change the measured quality or model weights.

## Albums and covers

Choose **Select → Add to album** in All photos. Choose an album or create one. Removing a file from an album or deleting the album leaves the original and all other albums intact. Private items and files marked for removal stay out of covers and counts.

In a topic or album, select one image and choose **Set as cover**. Open its settings to rename it or switch back to automatic selection. Automatic topic covers prefer high album ratings and avoid repeated images on ties.

## Local models

Under **AI settings → Analysis model**, choose any [supported model](../README.md#which-model-should-i-choose). Click **Download** beside a built-in model. The same row shows progress and lets you cancel. Setup copies local components when available and downloads the rest. Select the installed model and click **Use model** when you want to switch. The previous model stays active until then. For system Ollama, run e.g. `ollama pull qwen3.5:9b`, then refresh the list. Built-in copies can be removed or downloaded again without changing the system installation. A fresh download needs space for a second copy. If you remove the active model, connect another model to resume analysis.

## Removing files

If you delete a file in Explorer, the app hides it on the next scan. After 10 seconds it checks the folder again. If the folder is accessible and the file is still missing, the app removes the catalog entry and previews. This does not train the review system. Restoring the file later imports it as a new item.

**Ctrl+A** selects all matches for the current filters, including unloaded pages. Use Shift to select a range and Esc to cancel selection. **Ctrl+Z** can undo catalog review decisions. The public and private queues have separate histories. Moving files to the Windows Recycle Bin is a separate operation outside this undo history. Check synchronized folders before confirming.

## Updates

Quit from the tray before copying the catalog. The installer remembers the current user's data directory. To connect an existing catalog use `/LibraryDir="C:\Path\To\data"`. A silent upgrade with `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP-` skips optional downloads and restores the tray only if previously running. Uninstalling keeps the data. Back up originals separately.

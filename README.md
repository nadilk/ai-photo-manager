# AI Photo Manager

[Русский](README.ru.md) · [Windows releases](https://github.com/nadilk/ai-photo-manager/releases) · [Build from source](docs/development.md)

Find the best shots from a trip, look up an old photo by what’s in it, and review duplicates before you delete anything. AI Photo Manager watches folders you choose on Windows. Photos, face groups, GPS data and AI analysis stay on your computer.

![Photo library with filters, favorites and ratings on the thumbnails](docs/screenshots/library-en.jpg)

*Both screenshots use AI-generated demo photos.*

## Try it with one folder

1. Download **[AI Photo Manager for Windows x64](https://github.com/nadilk/ai-photo-manager/releases/latest/download/AI-Photo-Manager-Setup.exe)**. The installer is unsigned and Windows may block it. See the [release notes and SHA-256 checksum](https://github.com/nadilk/ai-photo-manager/releases/latest) or [build from source](docs/development.md).
2. Install for the current Windows user. Leave **FFmpeg** selected for video support. This optional download is about 120 MB.
3. Choose **Built-in Qwen 3.5 9B** or pick a compatible model already in Ollama. **Later** skips the model download. You can finish setup in **AI settings**.
4. Open the tray icon and choose **Add folder**. Start with a small folder so you can check the speed and results. The library opens in your browser at [127.0.0.1:4318](http://127.0.0.1:4318/). Closing the tab leaves analysis running.

**Requirements** · 64-bit Windows, a modern browser and space for the catalog and previews. The built-in setup checks free space before downloading. A compatible GPU can speed up analysis. CPU processing can take much longer. Memory needs depend on the model, driver and available GPU memory.

## Which model should I choose?

| Model | Approx. model download | When to use it |
| --- | ---: | --- |
| [`qwen3.5:9b`](https://ollama.com/library/qwen3.5:9b) | 6.6 GB | Default. The built-in option also downloads the local engine, about 8.4 GB total on a clean PC. |
| [`qwen3-vl:8b-instruct`](https://ollama.com/library/qwen3-vl:8b-instruct) | 6.2 GB | Use an existing Qwen3-VL installation through system Ollama. |
| [`qwen3-vl:4b-instruct`](https://ollama.com/library/qwen3-vl:4b-instruct) | 3.3 GB | Smallest supported option. Try it when memory is limited. Check its suggestions on your own photos. |

The desktop app supports these three vision model tags. To use system [Ollama](https://ollama.com/download/windows), run `ollama pull qwen3-vl:4b-instruct` or substitute another tag above. Refresh **AI settings**. System models stay in place. Switching models keeps completed ratings and your decisions.

The desktop app starts its own local Ollama process with cloud features disabled. Setup uses the internet to download missing components. Face detection, matching and image similarity use local ONNX models included in the installer.

## How review works

![A photo with a caption, topic and scores for sharpness, lighting, composition and timing](docs/screenshots/detail-en.jpg)

* **Browse** photos by people, places, events or topics. Search by file name, description or place. **Highlights** picks a representative from each burst.
* **Review** explains why a shot was flagged. Press **K** to keep it, **D** to mark it for removal or **→** to skip. For exact copies, choose which file path to keep. The app rechecks copies before recycling them.
* **Teach it your preferences** with individual keep and removal decisions. Recommendations need consistent choices across at least five capture dates. You can disable learning. A personal rule such as “Keep concert photos even when they’re dark” applies to descriptions and can miss details.
* **Choose English or Russian** in AI settings. New captions and event names are generated directly in the selected language. Existing descriptions stay searchable in their original language. Previously opened tabs pick up the new interface when reloaded.

**Marking a photo leaves the original on disk.** Moving marked files to the Windows Recycle Bin requires separate confirmation. Deletion in OneDrive can propagate to other devices. Make a backup before reviewing a large library.

## Privacy and limits

Private items are hidden from the main gallery. This is a viewing filter. Anyone with access to the Windows account may still access files, previews and the catalog. Check the model’s decisions, especially for private photos. Video analysis samples frames without sound. HEIC decoding depends on the decoder.

The default catalog is in `%LOCALAPPDATA%\Programs\AI Photo Manager\data`. Quit from the tray before backing up this directory. Originals and AI model files need their own backups. Uninstalling leaves the catalog in place.

[User guide](docs/guide.md) · [Development and testing](docs/development.md) · [Report a bug](https://github.com/nadilk/ai-photo-manager/issues/new/choose) · [Security](SECURITY.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY.md)

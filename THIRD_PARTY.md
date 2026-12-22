# Third-party software and data

The [MIT license](LICENSE) covers the project's own code. The following items retain their upstream terms. The application uses unmodified ONNX files offline. The model URLs and SHA-256 digests are in [setup-vision.ps1](scripts/setup-vision.ps1).

| Component | Use | Terms and sources |
| --- | --- | --- |
| [OpenAI CLIP, Xenova ONNX](https://huggingface.co/Xenova/clip-vit-base-patch32) | Image similarity | [MIT](desktop/licenses/clip.txt) |
| [OpenCV YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) | Face detection | [MIT](desktop/licenses/yunet.txt) |
| [OpenCV SFace](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface) | Face grouping | [Apache 2.0](desktop/licenses/sface.txt) |
| [MediaPipe Face Mesh, ONNX conversion](https://huggingface.co/naklitechie/face-landmarks-onnx) | Eye landmarks | [Apache 2.0 and provenance](desktop/face-mesh-LICENSE.txt) |
| [GeoNames](https://www.geonames.org/export/) | City coordinates and names, cities1000 snapshot | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), unmodified archive |
| [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) | Country boundaries | Public domain |
| [Node.js](https://github.com/nodejs/node) | Local server | MIT and bundled notices for the exact build in licenses/node-license.txt |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) | Model inference | [MIT](desktop/licenses/onnxruntime.txt) and [third-party notices](desktop/licenses/onnxruntime-notices.txt) |
| [Sharp](https://github.com/lovell/sharp) and [libvips](https://github.com/libvips/libvips/releases/tag/v8.18.8) | Image decoding | Apache 2.0 and LGPL 3.0 or later. The DLLs can be replaced in node_modules/@img/sharp-win32-x64/lib. See the package README, versions.json, [source and build scripts](https://github.com/lovell/sharp-libvips) and [LGPL](desktop/licenses/LGPL-3.0.txt). |
| [Vue](https://github.com/vuejs/core), [Lucide](https://lucide.dev/license) and other npm dependencies | UI and runtime | See package-lock.json and licenses/npm-notices.txt in the installed app. |

## Optional downloads

* [FFmpeg Windows Essentials](https://github.com/GyanD/codexffmpeg/releases/tag/9.1) is a standalone GPLv3 executable downloaded directly from its distributor only if selected. The installer contains no FFmpeg binary. [FFmpeg licensing](https://ffmpeg.org/legal.html). See the downloaded LICENSE and README alongside ffmpeg.exe.
* [Ollama](https://github.com/ollama/ollama/blob/main/LICENSE) is a separate local service. The app can use an existing installation or download an engine from Ollama's GitHub releases.
* Model weights are separate downloads. Ollama lists Apache 2.0 for [Qwen 3.5 9B](https://ollama.com/library/qwen3.5:9b), [Qwen3-VL 8B Instruct](https://ollama.com/library/qwen3-vl:8b-instruct) and [Qwen3-VL 4B Instruct](https://ollama.com/library/qwen3-vl:4b-instruct).

For release maintainers, review the notices and corresponding sources whenever a dependency changes. Keep copies of the matching library sources available alongside distributed binaries. The installer copies license texts into the application directory and its licenses and resources folders.

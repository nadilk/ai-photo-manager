# Development and releases

[English](../README.md) · [Русский](../README.ru.md)

## Local source build

Use Windows x64, Node.js 24 or later and npm. Use a dedicated folder for test data. Stop the installed app from the tray before using port 4318, or choose another port. The desktop model picker is available only in the installed application.

```powershell
npm ci
.\setup-video.ps1
.\setup-vision.ps1
.\setup-geography.ps1
ollama pull qwen3.5:9b
npm run build
npm start
```

Open [the library](http://127.0.0.1:4318/). The scripts fetch FFmpeg, ONNX files and offline maps. The source server defaults to `data` and the system Ollama endpoint at `http://127.0.0.1:11434`. Use local models only. Set `PHOTO_MODEL` to a tag in the [model table](../README.md#which-model-should-i-choose). Additional overrides include `PHOTO_OLLAMA_URL` (loopback), `PHOTO_DATA_DIR`, `PHOTO_RESOURCES_DIR`, `FFMPEG_PATH` and `PORT`. For the Vite development UI run `npm run dev` in a second terminal with the default API port.

`start.cmd` opens the installed version if present. Otherwise it builds from source and uses a separate local Ollama port, 11435. Use `npm start` for an unambiguous source launch.

## Checks

```powershell
$env:PHOTO_DATA_DIR = Join-Path $PWD '.build\test-data'
$env:PHOTO_QUALITY_DIR = Join-Path $PWD '.build\test-quality'
npm run check
npm run test:ui
```

Use synthetic files only. The video tests require FFmpeg with VP8, FFV1 and zscale. Browser checks use installed Edge through Playwright. Set `UI_BROWSER=chrome` to use Chrome. [More test scenarios](../quality/README.md) include optional private reference checks. Never commit a catalog, screenshots from a real library, sample hashes, logs or model files.

## Windows packaging

```powershell
.\desktop\build.ps1
```

The script uses the .NET Framework x64 compiler, Inno Setup and Node.js. It builds `release\AI-Photo-Manager-Setup.exe`. The installer includes the local server, UI, ONNX models, maps and attribution. FFmpeg and Qwen are separate choices. For silent deployments, install FFmpeg separately or point `FFMPEG_PATH` at a compatible executable.

## Release checklist

1. Update the version in package.json, package-lock.json, desktop/setup.iss and desktop/Tray.cs. Review [notices and upstream sources](../THIRD_PARTY.md).
2. The [Windows workflow](../.github/workflows/windows.yml) checks pushes and pull requests, including clean installation, restart, model detection without Ollama, upgrade and uninstall on a disposable runner. The hosted test defers the multi-gigabyte model download. It never uses a personal catalog.
3. Before distributing a binary, test the interactive wizard, model download and real playback on clean hardware. Check application-control compatibility. The build currently has no code signing certificate.
4. After merging a reviewed version, pushing a matching `vX.Y.Z` tag builds the installer and SHA-256 file and creates a **draft** GitHub release. Inspect the exact files and notes before publishing. A branch push cannot publish a release or change repository visibility.

## Для разработки на русском

Для запуска из исходников выполните команды в первом блоке. Нужны Windows x64, Node.js 24+ и локальная Ollama. Модель задаётся через `PHOTO_MODEL`. Для разработки запускайте `npm start`, поскольку `start.cmd` при наличии установленной версии откроет её. Сборка установщика выполняется командой `.\desktop\build.ps1`. Файл появится в `release`. Перед проверкой задайте отдельные каталоги из блока Checks. [Подробные сценарии](../quality/README.md) работают на синтетических файлах. Приватные эталоны в Git не добавляйте.

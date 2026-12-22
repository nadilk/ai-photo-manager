import { readdir, realpath, stat } from 'node:fs/promises';
import { watch } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import koffi from 'koffi';

const images = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.avif',
  '.tif',
  '.tiff',
  '.gif',
  '.heic',
  '.heif',
]);
const videos = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.mts']);
const windows = process.platform === 'win32';
const attributes =
  windows && koffi.load('kernel32.dll').func('uint32_t __stdcall GetFileAttributesW(str16 path)');

export function mediaKind(file) {
  const extension = path.extname(file).toLowerCase();
  if (images.has(extension)) return 'photo';
  if (videos.has(extension)) return 'video';
}

export function contains(root, file) {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export async function folder(input) {
  if (
    typeof input !== 'string' ||
    !path.isAbsolute(input) ||
    input.length > 32767 ||
    (windows && !/^[a-z]:[\\/]/i.test(input))
  ) {
    throw new Error('Укажите абсолютный путь к папке на диске.');
  }
  const canonical = await realpath(input);
  if (!(await stat(canonical)).isDirectory()) throw new Error('Выберите папку.');
  return canonical;
}

const offline = (attributes) => Boolean(attributes & (0x1000 | 0x40000 | 0x400000));

export async function assertSource(photo, signal) {
  signal?.throwIfAborted();
  const file = await realpath(photo.path);
  if (!contains(photo.root, file) || path.relative(photo.path, file)) {
    throw new Error('Файл перемещён или стал ссылкой. Обновите папку.');
  }
  const info = await stat(file);
  if (!info.isFile() || info.size !== photo.size || Math.trunc(info.mtimeMs) !== photo.modified) {
    throw new Error('Файл изменился. Ожидается повторное сканирование.');
  }
  if (windows) {
    const flags = attributes(path.toNamespacedPath(file));
    if (flags === 0xffffffff || offline(flags))
      throw new Error('Файл недоступен. Сохраните его на этом устройстве.');
  }
}

export async function revealFile(photo, launch = spawn) {
  try {
    await assertSource(photo);
  } catch {
    throw Object.assign(new Error('Файл перемещён, изменён или недоступен. Проверьте подключение диска и обновите папку.'), { statusCode: 409 });
  }
  try {
    const child = launch(path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'),
      ['/select,', photo.path], { shell: false, stdio: 'ignore' });
    await once(child, 'spawn');
    child.unref();
  } catch {
    throw Object.assign(new Error('Не удалось открыть Проводник.'), { statusCode: 409 });
  }
}

export async function inventory(root, excluded) {
  if ((await realpath(root)) !== root) throw new Error('Папка перемещена или заменена ссылкой.');
  const files = [];
  const pending = [root];
  let complete = true;
  while (pending.length) {
    const entries = await readdir(pending.pop(), { withFileTypes: true }).catch(() => null);
    if (!entries) {
      complete = false;
      continue;
    }
    for (const entry of entries) {
      const file = path.join(entry.parentPath, entry.name);
      if (file === excluded) continue;
      if (entry.isDirectory()) {
        if (windows && offline(attributes(path.toNamespacedPath(file)))) complete = false;
        else pending.push(file);
      }
      if (entry.isFile() && mediaKind(file)) {
        const info = await stat(file).catch(() => null);
        if (info)
          files.push({
            path: file,
            size: info.size,
            modified: Math.trunc(info.mtimeMs),
            available: !windows || !offline(attributes(path.toNamespacedPath(file))),
          });
      }
    }
  }
  return { files, complete };
}

export function watchFolder(root, changed, excluded) {
  try {
    const watcher = watch(root, { recursive: true, persistent: false }, (_event, file) => {
      if (!file || !contains(excluded, path.join(root, file))) changed();
    });
    watcher.on('error', () => watcher.close());
    return watcher;
  } catch {
    return null;
  }
}

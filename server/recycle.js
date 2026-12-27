import { mkdir } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import trash from 'trash';

const root = fileURLToPath(new URL('../', import.meta.url));
let developmentBuild;
async function buildHelper() {
  const output = path.join(root, '.build', 'Recycle.exe');
  await mkdir(path.dirname(output), { recursive: true });
  const compiler = path.join(
    process.env.SystemRoot,
    'Microsoft.NET',
    'Framework64',
    'v4.0.30319',
    'csc.exe',
  );
  await promisify(execFile)(
    compiler,
    ['/nologo', '/platform:x64', '/out:' + output, path.join(root, 'desktop', 'Recycle.cs')],
    { windowsHide: true },
  );
  return output;
}

// A broken pipe or aborted operation never justifies replaying the request.
// Preserve individual receipts even if the shell aborted the rest.
export async function recycleFiles(paths, { rows, receipt }) {
  if (process.platform !== 'win32') {
    await trash(paths, { glob: false });
    return new Set(); // No Windows receipts on other platforms.
  }
  const helper =
    process.env.PHOTO_DESKTOP === '1'
      ? path.join(root, 'Recycle.exe')
      : await (developmentBuild ??= buildHelper());
  if (paths.some((p) => /[\r\n\t]/.test(p))) throw new Error('Invalid path');
  const worker = idle ?? start(helper);
  idle = null;
  clearTimeout(worker.timer);
  const confirmed = new Set();
  await new Promise((resolve) => {
    worker.finish = (reusable) => {
      worker.finish = worker.line = null;
      if (reusable && !idle && worker.child.stdin.writable) {
        idle = worker;
        worker.timer = setTimeout(() => {
          if (idle === worker) idle = null;
          worker.child.stdin.end();
        }, 3000);
      } else worker.child.stdin.end();
      resolve();
    };
    worker.line = (line) => {
      if (line === 'done') return worker.finish(true);
      if (!/^\d+$/.test(line)) return;
      const id = rows[Number(line)]?.id;
      if (id == null || confirmed.has(id)) return;
      confirmed.add(id);
      receipt();
    };
    // The blank line commits a complete batch. EOF discards partial input.
    worker.child.stdin.write(
      rows.map((p) => [p.size, p.modified, p.path].join('\t') + '\n').join('') + '\n',
    );
  });
  return confirmed;
}

// Keep at most one warm shell process between adjacent HTTP requests. Each
// request still creates its own IFileOperation, with fresh checks and sinks.
let idle;
function start(helper) {
  const child = spawn(helper, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const worker = { child };
  const output = createInterface({ input: child.stdout });
  output.on('line', (line) => worker.line?.(line));
  child.stdin.on('error', () => {});
  child.on('error', () => {});
  child.on('close', () => {
    if (idle === worker) idle = null;
    clearTimeout(worker.timer);
    worker.finish?.(false);
  });
  return worker;
}

import test from 'node:test';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
test(
  'Windows AI planner checks disk, copy, cancellation and integrity offline',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'ai-plan-'));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
    const folder = join(root, 'models', 'manifests', 'registry.ollama.ai', 'library', 'qwen3.5');
    const blobs = join(root, 'models', 'blobs');
    await mkdir(folder, { recursive: true });
    await mkdir(blobs, { recursive: true });
    await writeFile(join(blobs, 'other'), 'test');
    async function layer(type, contents) {
      const hash = createHash('sha256').update(contents).digest('hex');
      await writeFile(join(blobs, 'sha256-' + hash), contents);
      return {
        mediaType: 'application/vnd.ollama.image.' + type,
        digest: 'sha256:' + hash,
        size: 4,
      };
    }
    await writeFile(
      join(folder, '9b'),
      JSON.stringify({
        config: await layer('config', 'conf'),
        layers: [await layer('model', 'data'), await layer('projector', 'eyes')],
      }),
    );
    const vl = join(folder, '..', 'qwen3-vl');
    await mkdir(vl);
    for (const size of ['4b', '8b']) {
      await writeFile(join(vl, size + '-instruct'), JSON.stringify({
        config: await layer('config', 'conf'),
        layers: [await layer('model', 'vl' + size), await layer('projector', 'eyes')],
      }));
    }
    const target = join(root, 'test.exe');
    await run(
      join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
      [
        '/nologo',
        '/codepage:65001',
        '/out:' + target,
        '/reference:System.Net.Http.dll',
        '/reference:System.Web.Extensions.dll',
        '/reference:System.IO.Compression.FileSystem.dll',
        join('desktop', 'AiPlan.cs'),
        join('desktop', 'AiChoice.cs'),
        join('test', 'AiPlanTests.cs'),
      ],
      { windowsHide: true },
    );
    await run(target, [root], { windowsHide: true });
  },
);

test('Windows updater rejects rollback, prerelease, bad signature and changed installer',
  { skip: process.platform !== 'win32' }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'update-'));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
    const target = join(root, 'test.exe');
    await run(join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), [
      '/nologo', '/codepage:65001', '/out:' + target, '/reference:System.Net.Http.dll',
      '/reference:System.Web.Extensions.dll', join('desktop','Updates.cs'), join('test','UpdateTests.cs'),
    ], { windowsHide: true });
    await run(target, [], { windowsHide: true });
  });

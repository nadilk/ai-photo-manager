// Preserve the notices of runtime packages and the modules bundled by Vite.
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const read = path => readFileSync(path, 'utf8');
const packages = JSON.parse(read('package-lock.json')).packages;
const notices = [];
for (const [directory, info] of Object.entries(packages)) {
  if (info.dev || !directory || !existsSync(directory)) continue;
  const name = JSON.parse(read(join(directory, 'package.json'))).name;
  const files = readdirSync(directory).filter(f => /^(licen[sc]e|copyright|notice)(\.|$)/i.test(f));
  notices.push([name + ' ' + info.version + ' · ' + info.license,
    ...files.map(file => read(join(directory, file)))].join('\n'));
}
writeFileSync('.build/npm-notices.txt', notices.join('\n\n' + '='.repeat(72) + '\n\n'));

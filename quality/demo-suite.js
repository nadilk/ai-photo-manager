// Public regression examples only. Generate once with node quality/demo-suite.js.
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sha256 } from '../server/media.js';
import sharp from '../server/sharp.js';
import { validateReference } from './reference.js';

const project = realpathSync.native(path.resolve(import.meta.dirname, '..'));
const build = path.join(project, '.build');
const suite = path.join(build, 'quality-demo');
const media = path.join(suite, 'media');
const ffmpeg = process.env.FFMPEG_PATH || path.join(project, 'data', 'tools', 'ffmpeg.exe');

function balloon(t) {
  return `<rect width="640" height="360" fill="#79bce4"/>
    <circle cx="524" cy="74" r="42" fill="#ffeb9b"/>
    <path d="M0 244L140 142 311 303 459 197 640 299V360H0Z" fill="#456c85"/>
    <path d="M0 291Q176 232 321 303T640 260V360H0Z" fill="#5d974f"/>
    <g transform="translate(${95 + 310 * t} ${141 - 50 * t})">
      <ellipse rx="61" ry="73" fill="#c84126"/>
      <ellipse rx="35" ry="73" fill="#ffc054"/>
      <ellipse rx="13" ry="73" fill="#c84126"/>
      <path d="M-22 65L-13 92H13L22 65" fill="none" stroke="#553321" stroke-width="3"/>
      <rect x="-16" y="88" width="32" height="21" fill="#75482e"/>
    </g>`;
}

function fish(t) {
  return `<rect width="640" height="360" fill="#18496d"/>
    <path d="M0 300Q170 340 370 298T640 316V360H0Z" fill="#c49766"/>
    <path d="M81 310Q144 253 90 193M94 289Q80 225 46 219M537 301Q489 242 540 183"
      fill="none" stroke="#52b390" stroke-width="18" stroke-linecap="round"/>
    <g transform="translate(${149 + 305 * t} ${160 + 24 * Math.sin(t * 8)})">
      <path d="M-70 0L-127 -44V44Z" fill="#ff914d"/>
      <ellipse rx="91" ry="51" fill="#ffbd4b"/>
      <path d="M-48 -42Q-70 0 -48 42M0 -51Q-25 0 0 51" fill="none" stroke="#f8f6e6" stroke-width="15"/>
      <circle cx="51" cy="-12" r="12" fill="#172235"/>
      <circle cx="55" cy="-16" r="4" fill="white"/>
    </g>`;
}

const scenes = [
  ['balloon', false, 'Balloon above hills', balloon],
  ['fish', false, 'Fish among aquatic plants', fish],
  ['black', true, 'Completely black with no subject', () => '<rect width="640" height="360"/>'],
  ['white', true, 'Completely white with no subject', () => '<rect width="640" height="360" fill="white"/>'],
];

function frame(draw, t) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360">${draw(t)}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function clip(draw, file) {
  // Four seconds of tiny PNG frames fit in memory. No intermediate files.
  const frames = [];
  for (let i = 0; i < 40; i++) frames.push(await frame(draw, i / 39));
  execFileSync(ffmpeg, [
    '-v', 'error', '-n', '-f', 'image2pipe', '-framerate', '10', '-c:v', 'png', '-i', 'pipe:0',
    '-an', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', file,
  ], { input: Buffer.concat(frames), windowsHide: true });
}

execFileSync(ffmpeg, ['-version'], { windowsHide: true });
mkdirSync(build, { recursive: true });
if (lstatSync(build).isSymbolicLink() || path.relative(build, realpathSync.native(build)))
  throw new Error('Expected a local .build directory without links.');
mkdirSync(suite);
mkdirSync(media);

const cases = [];
for (const [group, review, note, draw] of scenes) {
  for (const kind of ['photo', 'video']) {
    const id = 'Q' + String(cases.length + 1).padStart(3, '0');
    const video = kind === 'video';
    const file = path.join(media, id + (video ? '.mp4' : '.png'));
    if (video) await clip(draw, file);
    else writeFileSync(file, await frame(draw, 0.5), { flag: 'wx' });
    // Preserve ordering across copies without implying a burst.
    const date = new Date(Date.UTC(2020, 0, cases.length + 1));
    utimesSync(file, date, date);
    cases.push({ id, digest: await sha256(file), kind, split: 'regression', group, note,
      expect: { review, private: false, ...(video && { video: true }) } });
  }
}
const reference = { version: 1, synthetic: true, cases };
validateReference(reference);
writeFileSync(path.join(suite, 'reference.json'), JSON.stringify(reference, null, 2) + '\n', { flag: 'wx' });
console.log('Created', cases.length, 'synthetic regression examples in .build/quality-demo.');

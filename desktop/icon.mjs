import sharp from 'sharp';
import { writeFile } from 'node:fs/promises';

const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const header = Buffer.alloc(6 + sizes.length * 16);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
const images = [];
let offset = header.length;
for (const [index, size] of sizes.entries()) {
  const png = await sharp('public/aperture.svg', { density: 576 }).resize(size).png().toBuffer();
  const start = 6 + index * 16;
  header[start] = header[start + 1] = size % 256;
  header.writeUInt16LE(1, start + 4);
  header.writeUInt16LE(32, start + 6);
  header.writeUInt32LE(png.length, start + 8);
  header.writeUInt32LE(offset, start + 12);
  images.push(png);
  offset += png.length;
}
await writeFile('.build/app.ico', Buffer.concat([header, ...images]));

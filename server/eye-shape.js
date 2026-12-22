import sharp from './sharp.js';

// Project the nose onto the line between the eyes. A large offset means
// one eye may be hidden by a profile, even when the head is tilted.
export function frontal([ax, ay, bx, by, nx, ny]) {
  const dx = bx - ax,
    dy = by - ay;
  const fraction = ((nx - ax) * dx + (ny - ay) * dy) / (dx * dx + dy * dy);
  return Math.abs(fraction - 0.5) <= 0.2;
}

// Sample along the eye line, using 60 units per interocular distance.
// Landmarks are in the detector's 640px square, pixels in a 320px crop.
function lidShape(pixels, cx, cy, dx, dy) {
  const samples = [];
  for (let j = -9; j <= 9; j++) {
    for (let i = -14; i <= 14; i++) {
      const x = Math.round((cx + (dx * i - dy * j) / 60) / 2);
      const y = Math.round((cy + (dy * i + dx * j) / 60) / 2);
      if (x < 0 || x >= 320 || y < 0 || y >= 320) return null;
      samples.push(pixels[y * 320 + x]);
    }
  }
  const sorted = samples.toSorted((a, b) => a - b);
  const dark = sorted[Math.floor(samples.length * 0.01)];
  const light = sorted[Math.floor(samples.length * 0.82)];
  if (light - dark < 65) return null;
  const columns = new Uint8Array(29),
    rows = new Uint8Array(19);
  for (const [index, value] of samples.entries()) {
    if (value >= dark + (light - dark) * 0.4) continue;
    columns[index % 29]++;
    rows[Math.floor(index / 29)]++;
  }
  return { width: Math.max(...rows), height: Math.max(...columns) };
}

// A narrow dark line instead of a round pupil only warrants another look.
// Both eyes must be measurable. The visual check must still confirm both shut.
export function possibleBlink(pixels, landmarks) {
  if (!frontal(landmarks)) return false;
  const [ax, ay, bx, by, , ny] = landmarks;
  const dx = bx - ax,
    dy = by - ay;
  const distance = Math.hypot(dx, dy);
  const pitch = (ny - (ay + by) / 2) / distance;
  if (distance < 115 || pitch <= 0.3 || pitch >= 0.75) return false;
  const left = lidShape(pixels, ax, ay, dx, dy),
    right = lidShape(pixels, bx, by, dx, dy);
  if (!left || !right) return false;
  return [left, right].some(({ width, height }) => width >= 18 && height <= 7);
}

export async function soloCrops(file, face, detect, signal, observeOnly = false) {
  const { width, height } = await sharp(file).metadata();
  const size = Math.min(
    width,
    height,
    Math.round(Math.max(width * face.w, height * face.h) * 1.28),
  );
  if (size < 90) return [];
  const left = Math.round(face.x * width - size / 2),
    top = Math.round(face.y * height - size / 2);
  if (left < 0 || top < 0 || left + size > width || top + size > height) return [];
  const crop = await sharp(file)
    .extract({ left, top, width: size, height: size })
    .resize(310)
    .jpeg({ quality: 94 })
    .toBuffer();
  signal.throwIfAborted();
  const faces = await detect(crop);
  if (faces.length !== 1) return [];
  // A slight turn foreshortens one eye. Only allow these crops for
  // non-scoring observations. A full profile is still ambiguous.
  if (observeOnly) {
    const [ax, ay, bx, by] = faces[0].landmarks;
    return size >= 160 && Math.hypot(bx - ax, by - ay) >= 115 ? [crop] : [];
  }
  const pixels = await sharp(crop).resize(320, 320).greyscale().raw().toBuffer();
  return possibleBlink(pixels, faces[0].landmarks) ? [crop] : [];
}

import * as ort from 'onnxruntime-node';
import sharp from './sharp.js';
import path from 'node:path';
import { eyeOpening } from './series-eyes.js';

export function unit(data) {
  let square = 0;
  for (const x of data) square += x * x;
  const norm = Math.sqrt(square) || 1;
  return Float32Array.from(data, (x) => x / norm);
}

function tensor(rgb, side, bgr = false) {
  const n = side * side;
  const pixels = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    pixels[i] = rgb[3 * i + (bgr ? 2 : 0)];
    pixels[n + i] = rgb[3 * i + 1];
    pixels[2 * n + i] = rgb[3 * i + (bgr ? 0 : 2)];
  }
  return new ort.Tensor('float32', pixels, [1, 3, side, side]);
}

async function embedding(session, input) {
  const rgb = await sharp(input).resize(224, 224, { fit: 'cover' }).raw().toBuffer();
  const t = tensor(rgb, 224);
  const mean = [0.48145466, 0.4578275, 0.40821073],
    scale = [0.26862954, 0.26130258, 0.27577711];
  for (let c = 0; c < 3; c++) {
    for (let i = c * 50176; i < (c + 1) * 50176; i++)
      t.data[i] = (t.data[i] / 255 - mean[c]) / scale[c];
  }
  return unit((await session.run({ pixel_values: t })).image_embeds.data);
}

function decode(output) {
  const boxes = [];
  for (const s of [8, 16, 32]) {
    const cls = output['cls_' + s].data,
      obj = output['obj_' + s].data,
      box = output['bbox_' + s].data,
      points = output['kps_' + s].data;
    for (let i = 0; i < cls.length; i++) {
      const confidence = Math.sqrt(Math.max(0, cls[i] * obj[i]));
      if (confidence < 0.86) continue;
      const col = i % (640 / s),
        row = Math.floor(i / (640 / s));
      const x = (col + box[4 * i]) * s,
        y = (row + box[4 * i + 1]) * s;
      const width = Math.exp(box[4 * i + 2]) * s,
        height = Math.exp(box[4 * i + 3]) * s;
      if (width < 36 || height < 40) continue;
      const landmarks = points
        .slice(10 * i, 10 * i + 10)
        .map((p, j) => (p + (j % 2 ? row : col)) * s);
      boxes.push({ confidence, x, y, width, height, landmarks });
    }
  }
  const faces = [];
  for (const b of boxes.sort((a, b) => b.confidence - a.confidence)) {
    if (
      faces.some(
        (f) =>
          Math.abs(f.x - b.x) < 0.25 * (b.width + f.width) &&
          Math.abs(f.y - b.y) < 0.25 * (b.height + f.height),
      )
    )
      continue;
    faces.push(b);
    if (faces.length === 12) break;
  }
  return faces;
}

// Fit the five landmarks to the 112 px SFace template. Sample the inverse
// transform directly to avoid an extra rotated, full-resolution image.
const template = [
  38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041,
];
function align(rgb, points) {
  let x = 0,
    y = 0,
    u = 0,
    v = 0;
  for (let i = 0; i < 10; i += 2) {
    x += points[i] / 5;
    y += points[i + 1] / 5;
    u += template[i] / 5;
    v += template[i + 1] / 5;
  }
  let a = 0,
    b = 0,
    d = 0;
  for (let i = 0; i < 10; i += 2) {
    const dx = points[i] - x,
      dy = points[i + 1] - y,
      du = template[i] - u,
      dv = template[i + 1] - v;
    a += dx * du + dy * dv;
    b += dy * du - dx * dv;
    d += du * du + dv * dv;
  }
  a /= d;
  b /= d;
  const crop = Buffer.alloc(112 * 112 * 3);
  for (let j = 0; j < 112; j++)
    for (let i = 0; i < 112; i++) {
      const px = x + a * (i - u) - b * (j - v),
        py = y + b * (i - u) + a * (j - v);
      if (px < 0 || px >= 639 || py < 0 || py >= 639) continue;
      const ix = Math.floor(px),
        iy = Math.floor(py),
        fx = px - ix,
        fy = py - iy;
      for (let k = 0; k < 3; k++) {
        const p = (iy * 640 + ix) * 3 + k;
        crop[(j * 112 + i) * 3 + k] =
          (1 - fy) * ((1 - fx) * rgb[p] + fx * rgb[p + 3]) +
          fy * ((1 - fx) * rgb[p + 1920] + fx * rgb[p + 1923]);
      }
    }
  return tensor(crop, 112);
}

function load(dir, name) {
  return ort.InferenceSession.create(path.join(dir, name + '.onnx'), {
    intraOpNumThreads: 3,
    interOpNumThreads: 1,
    logSeverityLevel: 3,
  });
}

async function faces(input, yunet, sface) {
  const { data, info } = await sharp(input)
    .resize(640, 640, { fit: 'inside' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const rgb = Buffer.alloc(640 * 640 * 3);
  for (let i = 0; i < info.height; i++)
    data.copy(rgb, i * 1920, i * info.width * 3, (i + 1) * info.width * 3);
  const result = [];
  for (const f of decode(await yunet.run({ input: tensor(rgb, 640, true) }))) {
    if (f.x >= info.width || f.y >= info.height) continue;
    const face = {
      x: f.x / info.width,
      y: f.y / info.height,
      w: f.width / info.width,
      h: f.height / info.height,
      quality: f.confidence * Math.sqrt(f.width),
    };
    if (sface) face.vector = unit((await sface.run({ data: align(rgb, f.landmarks) })).fc1.data);
    else face.landmarks = f.landmarks;
    result.push(face);
  }
  return result;
}

// Video checks only need geometry. No identity vectors or CLIP model.
export async function openFaceDetector(dir) {
  const yunet = await load(dir, 'yunet');
  return (input) => faces(input, yunet);
}

export async function openVision(dir) {
  let mesh;
  const [clip, yunet, sface] = await Promise.all(
    ['clip', 'yunet', 'sface'].map((name) => load(dir, name)),
  );
  return {
    async eyeOpening(rgb) {
      mesh ??= await load(dir, 'face_landmarks');
      const input = new ort.Tensor('float32', Float32Array.from(rgb, (v) => v / 255), [1, 256, 256, 3]);
      const result = await mesh.run({ input_12: input });
      return eyeOpening(result.Identity.data, result.Identity_1.data[0]);
    },
    embed: (input) => embedding(clip, input),
    faces: (input) => faces(input, yunet, sface),
  };
}

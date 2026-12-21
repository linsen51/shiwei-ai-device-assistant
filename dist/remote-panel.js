"use strict";

// Local Chinese/English OCR (PP-OCRv4 detection + recognition, ONNX/WASM).
window.shiweiRemotePanel = (() => {
  const { runtime, readBundledModel } = window.shiweiOnnx;
  let modelsPromise;
  let inferenceQueue = Promise.resolve();

  async function loadModels() {
    const ort = await runtime();
    const embedded = document.getElementById("embedded-remote-characters");
    const characters = embedded ? JSON.parse(embedded.textContent)
      : await (await fetch("remote-ocr/characters.json")).json();
    const options = { executionProviders: ["wasm"] };
    const detector = await ort.InferenceSession.create(
      await readBundledModel("bundled-remote-det", "remote-ocr/det.onnx.gz"), options);
    try {
      const recognizer = await ort.InferenceSession.create(
        await readBundledModel("bundled-remote-rec", "remote-ocr/rec.onnx.gz"), options);
      return { ort, detector, recognizer, characters };
    } catch (error) {
      await detector.release();
      throw error;
    }
  }

  function getModels() {
    modelsPromise ??= loadModels().catch(error => { modelsPromise = null; throw error; });
    return modelsPromise;
  }

  async function run(session, tensor, signal) {
    const previous = inferenceQueue;
    let release;
    inferenceQueue = new Promise(resolve => { release = resolve; });
    try {
      await previous;
      signal.throwIfAborted();
      const results = await session.run({ [session.inputNames[0]]: tensor });
      return results[session.outputNames[0]];
    } finally {
      tensor.dispose();
      release();
    }
  }

  function imageCanvas(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  function pixels(canvas, target, offset = 0, stride = canvas.width) {
    const { width, height } = canvas;
    const rgba = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, width, height).data;
    const plane = stride * height;
    // PP-OCR models accept BGR, mapped from 0..255 to -1..1.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const src = (y * width + x) * 4;
        const dst = offset + y * stride + x;
        target[dst] = rgba[src + 2] / 127.5 - 1;
        target[dst + plane] = rgba[src + 1] / 127.5 - 1;
        target[dst + plane * 2] = rgba[src] / 127.5 - 1;
      }
    }
  }

  function documentRegion(heat, width, height, queue, count) {
    let sumX = 0, sumY = 0, sumXX = 0, sumYY = 0, sumXY = 0, total = 0;
    for (let index = 0; index < count; index++) {
      const pixel = queue[index], x = pixel % width, y = Math.floor(pixel / width);
      sumX += x; sumY += y;
      sumXX += x * x; sumYY += y * y; sumXY += x * y;
      total += heat[pixel];
    }
    const xx = sumXX / count - (sumX / count) ** 2;
    const yy = sumYY / count - (sumY / count) ** 2;
    const xy = sumXY / count - (sumX / count) * (sumY / count);
    const spread = Math.hypot(xx - yy, 2 * xy);
    const candidate = Math.atan2(2 * xy, xx - yy) / 2;
    // Straighten elongated, sloping text lines. Keep isolated characters upright.
    const angle = spread > (xx + yy) * .50 && Math.abs(candidate) < Math.PI / 3 ? candidate : 0;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
    for (let index = 0; index < count; index++) {
      const x = queue[index] % width, y = Math.floor(queue[index] / width);
      const u = x * cos + y * sin, v = -x * sin + y * cos;
      minU = Math.min(minU, u); maxU = Math.max(maxU, u);
      minV = Math.min(minV, v); maxV = Math.max(maxV, v);
    }
    const w = maxU - minU + 1, h = maxV - minV + 1;
    const score = total / (w * h);
    if (w < 3 || h < 3 || score < .32) return null;
    const padX = Math.max(2, Math.min(w, h) * .88);
    const padY = Math.max(2, Math.min(w, h) * .55);
    const corners = [
      [minU - padX, minV - padY], [maxU + 1 + padX, minV - padY],
      [maxU + 1 + padX, maxV + 1 + padY], [minU - padX, maxV + 1 + padY],
    ].map(([u, v]) => [(u * cos - v * sin) / width, (u * sin + v * cos) / height]);
    return { corners, score };
  }

  function textRegions(heat, width, height, documentMode) {
    const size = width * height;
    const mask = new Uint8Array(size);
    // Slight dilation joins letters on the same detected text line.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = y * width + x;
        if (heat[index] < .30) continue;
        mask[index] = 1;
        if (x + 1 < width) mask[index + 1] = 1;
        if (y + 1 < height) {
          mask[index + width] = 1;
          if (x + 1 < width) mask[index + width + 1] = 1;
        }
      }
    }
    const queue = new Int32Array(size);
    const regions = [];
    for (let start = 0; start < size; start++) {
      if (!mask[start]) continue;
      queue[0] = start;
      mask[start] = 0;
      let head = 0, tail = 1;
      let left = width, right = 0, top = height, bottom = 0;
      while (head < tail) {
        const index = queue[head++];
        const x = index % width;
        const y = Math.floor(index / width);
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
        for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
          for (let col = Math.max(0, x - 1); col <= Math.min(width - 1, x + 1); col++) {
            const neighbor = row * width + col;
            if (!mask[neighbor]) continue;
            mask[neighbor] = 0;
            queue[tail++] = neighbor;
          }
        }
      }
      const w = right - left + 1, h = bottom - top + 1;
      if (documentMode) {
        if (w < 3 || h < 3 || tail < 10) continue;
        const box = documentRegion(heat, width, height, queue, tail);
        if (box) regions.push(box);
        continue;
      }
      if (w < 5 || h < 4 || tail < 12 || h > height * .45 || (h > height * .15 && w < h * 2.2) || w < h * .8) continue;
      let total = 0;
      for (let y = top; y <= bottom; y++) {
        for (let x = left; x <= right; x++) total += heat[y * width + x];
      }
      const score = total / (w * h);
      if (score < .30) continue;
      const pad = Math.max(2, h * .45);
      regions.push({ left: Math.max(0, left - pad) / width, top: Math.max(0, top - pad) / height,
        right: Math.min(width, right + 1 + pad) / width, bottom: Math.min(height, bottom + 1 + pad) / height, score });
    }
    return regions.sort((a, b) => b.score - a.score);
  }

  function decode(data, offset, steps, characters) {
    const classes = characters.length;
    let text = "", confidence = 0, count = 0, last = -1;
    let firstStep = steps, lastStep = -1;
    for (let step = 0; step < steps; step++) {
      let best = 0, score = -Infinity;
      const row = offset + step * classes;
      for (let index = 0; index < classes; index++) {
        if (data[row + index] > score) {
          best = index;
          score = data[row + index];
        }
      }
      if (best && best !== last) {
        text += characters[best];
        confidence += score;
        count++;
      }
      if (best) {
        firstStep = Math.min(firstStep, step);
        lastStep = step;
      }
      last = best;
    }
    return { text: text.trim(), confidence: count ? confidence / count : 0, firstStep, lastStep };
  }

  function cropSize(box) {
    if (!box.corners) return [box.right - box.left, box.bottom - box.top];
    const [topLeft, topRight, , bottomLeft] = box.corners;
    return [Math.hypot(topRight[0] - topLeft[0], topRight[1] - topLeft[1]),
      Math.hypot(bottomLeft[0] - topLeft[0], bottomLeft[1] - topLeft[1])];
  }

  function drawTextCrop(ctx, image, box, width) {
    if (!box.corners) {
      ctx.drawImage(image, box.left, box.top, box.right - box.left, box.bottom - box.top, 0, 0, width, 48);
      return;
    }
    const [origin, right, , bottom] = box.corners;
    const dx = right[0] - origin[0], dy = right[1] - origin[1];
    const ex = bottom[0] - origin[0], ey = bottom[1] - origin[1];
    const determinant = dx * ey - dy * ex;
    const a = width * ey / determinant, c = -width * ex / determinant;
    const b = -48 * dy / determinant, d = 48 * dx / determinant;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, 48);
    ctx.setTransform(a, b, c, d, -a * origin[0] - c * origin[1], -b * origin[0] - d * origin[1]);
    ctx.drawImage(image, 0, 0);
  }

  async function readRegions(image, crops, models, signal, documentMode) {
    // Group lines with the same padded width so short key labels remain legible.
    const groups = new Map();
    for (const box of crops) {
      const [cropWidth, cropHeight] = cropSize(box);
      const width = Math.min(documentMode ? 1920 : 640, Math.max(1, Math.ceil(48 * cropWidth / cropHeight)));
      const stride = Math.max(96, Math.ceil(width / 32) * 32);
      if (!groups.has(stride)) groups.set(stride, []);
      groups.get(stride).push({ box, width });
    }
    const lines = [];
    for (const [stride, group] of groups) {
      const batchSize = documentMode ? Math.min(6, Math.max(1, Math.floor(1920 / stride))) : 6;
      for (let start = 0; start < group.length; start += batchSize) {
        signal.throwIfAborted();
        const batch = group.slice(start, start + batchSize);
        const plane = 3 * 48 * stride;
        const input = new Float32Array(batch.length * plane);
        batch.forEach(({ box, width }, index) => {
          const canvas = imageCanvas(width, 48);
          const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
          drawTextCrop(ctx, image, box, width);
          pixels(canvas, input, index * plane, stride);
        });
        const result = await run(models.recognizer, new models.ort.Tensor("float32", input, [batch.length, 3, 48, stride]), signal);
        try {
          const [, steps, classes] = result.dims;
          if (classes !== models.characters.length) throw new Error("OCR 字典与模型不匹配。");
          batch.forEach(({ box, width }, index) => {
            const line = decode(result.data, index * steps * classes, steps, models.characters);
            if (!line.text || line.confidence < (documentMode ? .35 : .45)) return;
            const bounds = [box.left / image.naturalWidth, box.top / image.naturalHeight,
              box.right / image.naturalWidth, box.bottom / image.naturalHeight];
            if (documentMode) {
              const polygon = box.corners.map(([x, y]) => [x / image.naturalWidth, y / image.naturalHeight]);
              lines.push({ text: line.text, confidence: line.confidence, box: bounds, polygon });
              return;
            }
            // Use CTC alignment to focus on the recognized letters rather than
            // nearby pictograms included in the detector's wider region.
            const contentSteps = steps * width / stride;
            const start = Math.max(0, (line.firstStep - 1.5) / contentSteps);
            const end = Math.min(1, (line.lastStep + 2) / contentSteps);
            const span = bounds[2] - bounds[0], vertical = bounds[3] - bounds[1];
            const textBox = start < end ? [bounds[0] + span * start, bounds[1] + vertical * .15,
              bounds[0] + span * end, bounds[3] - vertical * .15] : bounds;
            lines.push({ text: line.text, confidence: line.confidence, box: bounds, textBox });
          });
        } finally {
          result.dispose();
        }
      }
    }
    return lines;
  }

  async function scan(image, region, models, signal, documentMode = false) {
    signal.throwIfAborted();
    const scale = Math.min(2, (documentMode ? 1800 : 1440) / Math.max(region.width, region.height));
    const width = Math.max(32, Math.round(region.width * scale / 32) * 32);
    const height = Math.max(32, Math.round(region.height * scale / 32) * 32);
    const canvas = imageCanvas(width, height);
    const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
    if (documentMode) {
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(image, region.x, region.y, region.width, region.height, 0, 0, width, height);
    const input = new Float32Array(3 * width * height);
    pixels(canvas, input);
    const output = await run(models.detector, new models.ort.Tensor("float32", input, [1, 3, height, width]), signal);
    let boxes, truncated = false;
    try {
      const [, , h, w] = output.dims;
      const regions = textRegions(output.data, w, h, documentMode);
      const limit = documentMode ? 320 : 56;
      truncated = regions.length > limit;
      boxes = regions.slice(0, limit).map(box => {
        if (documentMode) {
          const corners = box.corners.map(([x, y]) => [region.x + x * region.width, region.y + y * region.height]);
          return { corners, left: Math.max(0, Math.min(...corners.map(point => point[0]))),
            top: Math.max(0, Math.min(...corners.map(point => point[1]))),
            right: Math.min(image.naturalWidth, Math.max(...corners.map(point => point[0]))),
            bottom: Math.min(image.naturalHeight, Math.max(...corners.map(point => point[1]))) };
        }
        return { left: Math.max(0, Math.floor(region.x + box.left * region.width)),
          top: Math.max(0, Math.floor(region.y + box.top * region.height)),
          right: Math.min(image.naturalWidth, Math.ceil(region.x + box.right * region.width)),
          bottom: Math.min(image.naturalHeight, Math.ceil(region.y + box.bottom * region.height)) };
      });
    } finally {
      output.dispose();
    }
    return { lines: await readRegions(image, boxes, models, signal, documentMode), truncated };
  }

  function normalize(text) {
    return text.normalize("NFKC").toUpperCase().replace(/[\s|/\\:·]/g, "");
  }

  function center(line) {
    return [(line.box[0] + line.box[2]) / 2, (line.box[1] + line.box[3]) / 2];
  }

  function merge(lines) {
    const merged = [];
    for (const line of lines.sort((a, b) => b.confidence - a.confidence)) {
      const [x, y] = center(line);
      if (merged.some(other => {
        const [xx, yy] = center(other);
        return normalize(line.text) === normalize(other.text) && Math.abs(x - xx) < .025 && Math.abs(y - yy) < .025;
      })) continue;
      merged.push(line);
    }
    return merged;
  }

  async function inspect(data, signal, hasProfile) {
    const image = new Image();
    image.src = data;
    await image.decode();
    const models = await getModels();
    const width = image.naturalWidth, height = image.naturalHeight;
    const { lines: full } = await scan(image, { x: 0, y: 0, width, height }, models, signal);
    let lines = full;
    // A remote may occupy only a narrow portion of an otherwise wide photo.
    if (width > height * .9 && !hasProfile(full)) {
      const anchors = full.filter(line => line.confidence >= .72 && /^(MODE|SET|MIDEA|模式|定时|TIMER)$/.test(normalize(line.text)));
      const middle = anchors.length ? anchors.reduce((sum, line) => sum + center(line)[0], 0) / anchors.length : .5;
      const cropWidth = Math.round(Math.max(width * .36, height * .29));
      const x = Math.max(0, Math.min(width - cropWidth, Math.round(middle * width - cropWidth / 2)));
      const { lines: close } = await scan(image, { x, y: 0, width: cropWidth, height }, models, signal);
      lines = full.concat(close);
    }
    signal.throwIfAborted();
    return { image, lines: merge(lines) };
  }

  function readingRows(lines) {
    const rows = [];
    for (const line of lines.sort((a, b) => center(a)[1] - center(b)[1] || a.box[0] - b.box[0])) {
      const y = center(line)[1], height = line.box[3] - line.box[1];
      const row = rows[rows.length - 1];
      if (row && Math.abs(y - row.y) <= Math.min(row.height, height) * .45) {
        row.lines.push(line);
      } else {
        rows.push({ y, height, lines: [line] });
      }
    }
    return rows.map(row => row.lines.sort((a, b) => a.box[0] - b.box[0]));
  }

  async function inspectDocument(image, signal, onProgress = () => {}) {
    const models = await getModels();
    const width = image.naturalWidth, height = image.naturalHeight;
    // Read tall screenshots in overlapping bands, keeping whole horizontal lines.
    const bandHeight = Math.max(1200, Math.min(2000, width * 1.65));
    const count = height > bandHeight * 1.35 ? Math.min(6, Math.ceil(height / bandHeight)) : 1;
    const lines = [];
    let truncated = false;
    for (let index = 0; index < count; index++) {
      signal.throwIfAborted();
      onProgress(index + 1, count);
      const top = Math.round(index * height / count), bottom = Math.round((index + 1) * height / count);
      const margin = count > 1 ? Math.round((bottom - top) * .12) : 0;
      const y = Math.max(0, top - margin);
      const region = { x: 0, y, width, height: Math.min(height, bottom + margin) - y };
      const result = await scan(image, region, models, signal, true);
      truncated ||= result.truncated;
      for (const line of result.lines) {
        const middle = center(line)[1] * height;
        if (middle >= top && (middle < bottom || index === count - 1)) lines.push(line);
      }
    }
    signal.throwIfAborted();
    const rows = readingRows(lines);
    return { lines: rows.flat(), text: rows.map(row => row.map(line => line.text).join(" ")).join("\n"), truncated };
  }

  function draw(canvas, image, highlights, anchors = highlights) {
    if (!highlights.length && !anchors.length) return false;
    const boxes = anchors.concat(highlights).map(line => line.box);
    const width = image.naturalWidth, height = image.naturalHeight;
    const left = Math.min(...boxes.map(box => box[0])) * width;
    const top = Math.min(...boxes.map(box => box[1])) * height;
    const right = Math.max(...boxes.map(box => box[2])) * width;
    const bottom = Math.max(...boxes.map(box => box[3])) * height;
    const margin = Math.max(45, (right - left) * .35, (bottom - top) * .23);
    const x = Math.max(0, left - margin), y = Math.max(0, top - margin);
    const cropWidth = Math.min(width, right + margin) - x, cropHeight = Math.min(height, bottom + margin) - y;
    const scale = Math.min(2, 850 / Math.max(cropWidth, cropHeight));
    canvas.width = Math.round(cropWidth * scale);
    canvas.height = Math.round(cropHeight * scale);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, x, y, cropWidth, cropHeight, 0, 0, canvas.width, canvas.height);
    ctx.lineWidth = Math.max(2, Math.max(canvas.width, canvas.height) / 180);
    ctx.strokeStyle = "#2854e1";
    const pad = ctx.lineWidth * 1.5;
    for (const line of highlights) {
      const box = line.textBox || line.box;
      const [x1, y1, x2, y2] = box;
      const bx = (x1 * width - x) * scale, by = (y1 * height - y) * scale;
      const bw = (x2 - x1) * width * scale, bh = (y2 - y1) * height * scale;
      ctx.strokeRect(bx - pad, by - pad, bw + pad * 2, bh + pad * 2);
    }
    return true;
  }

  return { inspect, inspectDocument, draw, center, normalize };
})();

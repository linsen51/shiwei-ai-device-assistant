"use strict";

window.shiweiYolo = (() => {
  const legacyClasses = ["打印机控制面板", "打印机进纸托盘", "遥控器屏幕"];
  const colors = ["#47e0ff", "#ffca55", "#eb8cff"];
  const { runtime, readBundledModel } = window.shiweiOnnx;
  let categorySession;
  let categoryRequests = Promise.resolve();
  let activeModel;
  let ongoing = Promise.resolve();

  function validateFile(file) {
    if (!/\.onnx$/i.test(file.name) || file.size < 1 || file.size > 32 * 1024 * 1024) {
      throw new Error("请选择 32 MB 以内的 .onnx 模型文件。");
    }
  }

  async function modelBytes(source) {
    if (source.file) {
      validateFile(source.file);
      return source.file.arrayBuffer();
    }
    return readBundledModel("bundled-model-" + source.route, source.path);
  }

  async function open(source) {
    const ort = await runtime();
    const bytes = await modelBytes(source);
    let session;
    try {
      session = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
      if (session.inputNames.length !== 1 || session.outputNames.length !== 1) throw new Error("Unexpected model signature");
      const shape = session.inputMetadata?.[0]?.shape;
      const size = shape?.[2] || source.size || 640;
      const validSize = Number.isInteger(size) && size >= 256 && size <= 768 && size % 32 === 0;
      if (!validSize || (shape && (shape[0] !== 1 || shape[1] !== 3 || shape[3] !== size))) {
        throw new Error("Unexpected model input shape");
      }
      const probe = await run(ort, session, new Float32Array(3 * size * size), size);
      const classes = probe.dims[1] === 5 ? [source.label] : legacyClasses;
      readShape(probe, classes.length);
      return { source, ort, session, classes, size };
    } catch {
      await session?.release().catch(() => {});
      throw new Error("模型无法运行。请导入用识维训练脚本导出的固定尺寸 YOLOv8 ONNX。");
    }
  }

  async function run(ort, session, pixels, size) {
    const tensor = new ort.Tensor("float32", pixels, [1, 3, size, size]);
    const result = await session.run({ [session.inputNames[0]]: tensor });
    return result[session.outputNames[0]];
  }

  function readShape(output, numClasses) {
    const [batch, channels, count] = output.dims;
    if (output.type !== "float32" || output.dims.length !== 3 || batch !== 1 ||
        channels !== 4 + numClasses || count < 1 || count > 30000) {
      throw new Error("模型输出和识维的部件类别不匹配。");
    }
    return count;
  }

  async function readPhoto(url) {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  }

  function identifyCategory(source, photoUrl) {
    const attempt = categoryRequests.then(async () => {
      const ort = await runtime();
      categorySession ??= modelBytes(source)
        .then(bytes => ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] }))
        .catch(error => { categorySession = null; throw error; });
      const session = await categorySession;
      const image = await readPhoto(photoUrl);
      const { pixels } = preprocess(image, source.size, photoWithoutDarkFrame(image));
      const output = await run(ort, session, pixels, source.size);
      if (output.dims.length !== 2 || output.dims[0] !== 1 || output.dims[1] !== source.classes.length ||
          !output.data.every(score => Number.isFinite(score) && score >= 0 && score <= 1)) {
        throw new Error("设备类别模型的输出无法读取。");
      }
      const ranked = source.classes.map((route, index) => ({ route, score: output.data[index] }));
      ranked.sort((a, b) => b.score - a.score);
      return { ...ranked[0], lead: ranked[0].score - ranked[1].score, ranked,
        documentScore: ranked.find(item => item.route === "document")?.score || 0 };
    });
    categoryRequests = attempt.catch(() => {});
    return attempt;
  }

  function photoWithoutDarkFrame(image) {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 160 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const { width, height } = canvas;
    const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
    ctx.drawImage(image, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    const darkEdge = (line, horizontal) => {
      const count = horizontal ? width : height;
      let bright = 0;
      for (let p = 0; p < count; p += 1) {
        const index = (horizontal ? line * width + p : p * width + line) * 4;
        if (Math.max(data[index], data[index + 1], data[index + 2]) > 28) bright += 1;
      }
      return bright / count < .015;
    };
    const countDark = (length, horizontal, reverse) => {
      let count = 0;
      while (count < Math.floor(length / 6) && darkEdge(reverse ? length - 1 - count : count, horizontal)) count += 1;
      return count;
    };
    const opposite = (a, b) => a >= 2 && b >= 2 && Math.abs(a-b) <= 4 ? [a, b] : [0, 0];
    const [left, right] = opposite(countDark(width, false, false), countDark(width, false, true));
    const [top, bottom] = opposite(countDark(height, true, false), countDark(height, true, true));
    const sx = image.naturalWidth / width, sy = image.naturalHeight / height;
    return { x: left * sx, y: top * sy, width: (width-left-right) * sx, height: (height-top-bottom) * sy };
  }

  function preprocess(image, size, crop = { x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight }) {
    const { width, height } = crop;
    const scale = size / Math.max(width, height);
    const resizedWidth = Math.round(width * scale);
    const resizedHeight = Math.round(height * scale);
    const padX = Math.floor((size - resizedWidth) / 2);
    const padY = Math.floor((size - resizedHeight) / 2);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
    ctx.fillStyle = "#727272";
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(image, crop.x, crop.y, width, height, padX, padY, resizedWidth, resizedHeight);
    const rgba = ctx.getImageData(0, 0, size, size).data;
    const area = size * size;
    const pixels = new Float32Array(3 * area);
    for (let i = 0; i < area; i += 1) {
      pixels[i] = rgba[i * 4] / 255;
      pixels[i + area] = rgba[i * 4 + 1] / 255;
      pixels[i + area * 2] = rgba[i * 4 + 2] / 255;
    }
    return { pixels, width, height, scale, padX, padY };
  }

  function overlap(a, b) {
    const intersection = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
      Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    return intersection / (a.area + b.area - intersection);
  }

  function decode(output, photo, minScore, classes) {
    const count = readShape(output, classes.length);
    const { data } = output;
    const { width, height, scale, padX, padY } = photo;
    const toPixel = (value, pad, max) => Math.max(0, Math.min(max, (value - pad) / scale));
    const candidates = [];
    for (let i = 0; i < count; i += 1) {
      let classId = 0;
      let score = data[4 * count + i];
      for (let cls = 1; cls < classes.length; cls += 1) {
        const probability = data[(4 + cls) * count + i];
        if (probability > score) { classId = cls; score = probability; }
      }
      if (!(score >= minScore && score <= 1)) continue;
      const cx = data[i], cy = data[count + i];
      const halfW = data[count * 2 + i] / 2, halfH = data[count * 3 + i] / 2;
      const left = toPixel(cx - halfW, padX, width), right = toPixel(cx + halfW, padX, width);
      const top = toPixel(cy - halfH, padY, height), bottom = toPixel(cy + halfH, padY, height);
      const area = (right - left) * (bottom - top);
      if (right > left && bottom > top) candidates.push({ classId, label: classes[classId], score, left, top, right, bottom, area });
    }
    candidates.sort((a, b) => b.score - a.score);
    const boxes = [];
    for (const candidate of candidates.slice(0, 300)) {
      if (boxes.some(box => box.classId === candidate.classId && overlap(box, candidate) > 0.45)) continue;
      boxes.push(candidate);
      if (boxes.length >= 12) break;
    }
    return boxes;
  }

  function detect(source, photoUrl, minScore, signal) {
    const attempt = ongoing.then(async () => {
      if (signal.aborted) return;
      if (activeModel?.source !== source) {
        if (activeModel) await activeModel.session.release().catch(() => {});
        activeModel = null;
        activeModel = await open(source);
      }
      if (signal.aborted) return;
      const { ort, session, classes, size } = activeModel;
      const image = await readPhoto(photoUrl);
      const photo = preprocess(image, size);
      const output = await run(ort, session, photo.pixels, size);
      return { image, boxes: decode(output, photo, minScore, classes) };
    });
    ongoing = attempt.catch(() => {});
    return attempt;
  }

  function draw(canvas, { image, boxes }) {
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext("2d", { alpha: false });
    ctx.drawImage(image, 0, 0);
    const font = Math.max(12, Math.round(canvas.width / 42));
    const margin = Math.ceil(font / 4);
    ctx.font = "600 " + font + "px sans-serif";
    ctx.textBaseline = "middle";
    for (const box of boxes) {
      const { left, top, right, bottom, classId, label, score } = box;
      const title = label + " " + Math.round(score * 100) + "%";
      const height = font + margin * 2;
      const width = Math.min(canvas.width, ctx.measureText(title).width + margin * 2);
      const x = Math.min(left, canvas.width - width);
      const y = Math.max(0, top - height);
      ctx.lineWidth = Math.max(2, canvas.width / 280);
      ctx.strokeStyle = "#171e30";
      ctx.strokeRect(left, top, right - left, bottom - top);
      ctx.lineWidth *= 0.6;
      ctx.strokeStyle = ctx.fillStyle = colors[classId];
      ctx.strokeRect(left, top, right - left, bottom - top);
      ctx.fillRect(x, y, width, height);
      ctx.fillStyle = "#101828";
      ctx.fillText(title, x + margin, y + height / 2, Math.max(1, width - margin * 2));
    }
  }

  return { open, detect, draw, identifyCategory };
})();

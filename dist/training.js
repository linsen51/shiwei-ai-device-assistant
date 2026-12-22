(() => {
  const get = (id) => document.getElementById(id);
  const legacyClasses = [
    { name: "printer_control_panel", label: "打印机控制面板", color: "#245bd2" },
    { name: "printer_input_tray", label: "打印机进纸托盘", color: "#cf422a" },
    { name: "remote_screen", label: "遥控器屏幕", color: "#00805c" },
  ];
  const targets = {
    printer: ["printer", "打印机"],
    remote: ["remote_control", "遥控器"],
    washer: ["washing_machine", "洗衣机"],
    router: ["router", "路由器"],
    monitor: ["computer_monitor", "显示器"],
    custom: ["custom_device", "自定义设备"],
  };
  const target = get("training-route");
  const category = get("training-class");
  const canvas = get("training-canvas");
  const context = canvas.getContext("2d");
  const picker = get("training-file");
  const practice = get("training-practice");
  const split = get("training-split");
  const editor = get("training-editor");
  const queues = new Map();
  let route = target.value;
  let classes = legacyClasses;
  let queue = [];
  queues.set(route, queue);
  const batchId = Date.now().toString(36) + "-" + crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
  const maxSamples = 40;
  let photo = null;
  let boxes = [];
  let drag = null;
  let revision = 0;
  let cursor = { x: .5, y: .5 };
  let keyboardStart = null;

  target.addEventListener("change", () => {
    if (!photo?.practice && (boxes.length || drag || keyboardStart)) {
      target.value = route;
      setStatus("请先加入当前样本或撤销标注，再切换训练目标。", true);
      return;
    }
    if (photo?.practice) {
      ++revision;
      resetEditor();
    }
    route = target.value;
    const entry = targets[route];
    classes = entry ? [{ name: entry[0], label: entry[1], color: "#245bd2" }] : legacyClasses;
    category.replaceChildren(...classes.map((item, index) => new Option(item.label, index)));
    if (!queues.has(route)) queues.set(route, []);
    queue = queues.get(route);
    renderQueue();
    setStatus();
  });

  function setStatus(message = "", error = false) {
    const target = get("training-status");
    target.textContent = message;
    target.hidden = !message;
    target.classList.toggle("error", error);
  }

  function renderQueue() {
    const validation = queue.filter((item) => item.split === "val").length;
    const training = queue.length - validation;
    get("training-count").textContent = "训练 " + training + " 张 · 验证 " + validation + " 张";
    get("training-total").textContent = training;
    get("validation-total").textContent = validation;
    get("training-export").disabled = !queue.length;
    get("export-hint").textContent = !queue.length ? "加入照片后可打包下载。"
      : !validation || !training ? "当前可下载。开始训练前，请补齐训练集和验证集。"
        : "压缩包包含照片、标注、配置文件和训练说明。";
    get("training-queue").replaceChildren(...queue.map((item, index) => {
      const row = document.createElement("li");
      const thumbnail = document.createElement("img");
      thumbnail.alt = "";
      thumbnail.src = item.thumbnail;
      const label = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = item.name;
      const details = document.createElement("span");
      details.textContent = (item.split === "val" ? "验证集" : "训练集") + " · " + item.boxes.length + " 个框";
      label.append(name, details);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "flat-button";
      remove.textContent = "移除";
      remove.setAttribute("aria-label", "移除 " + item.name);
      remove.addEventListener("click", () => {
        queue.splice(index, 1);
        URL.revokeObjectURL(item.thumbnail);
        renderQueue();
        setStatus("样本已移除。");
      });
      row.append(thumbnail, label, remove);
      return row;
    }));
  }

  function bounds(start, end) {
    return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
      w: Math.abs(start.x - end.x), h: Math.abs(start.y - end.y) };
  }

  function paintBox(box, active = false) {
    const { width, height } = canvas;
    const x = box.x * width;
    const y = box.y * height;
    const w = box.w * width;
    const h = box.h * height;
    if (!w || !h) return;
    context.save();
    context.fillStyle = classes[box.classId].color + "30";
    context.strokeStyle = classes[box.classId].color;
    context.lineWidth = Math.max(2, width / 230);
    if (active) context.setLineDash([context.lineWidth * 2, context.lineWidth]);
    context.fillRect(x, y, w, h);
    context.strokeRect(x, y, w, h);
    context.restore();
  }

  function paint() {
    if (!photo) return;
    context.drawImage(photo.image, 0, 0);
    for (const box of boxes) paintBox(box);
    const active = drag || (keyboardStart && { start: keyboardStart, end: cursor });
    if (active) {
      paintBox({ ...bounds(active.start, active.end), classId: Number(get("training-class").value) }, true);
    }
    if (document.activeElement === canvas && !drag) {
      const x = cursor.x * canvas.width;
      const y = cursor.y * canvas.height;
      const radius = Math.max(4, canvas.width / 100);
      context.beginPath();
      context.moveTo(x - radius, y);
      context.lineTo(x + radius, y);
      context.moveTo(x, y - radius);
      context.lineTo(x, y + radius);
      context.lineWidth = 2;
      context.strokeStyle = "#111827";
      context.stroke();
    }
  }

  function renderBoxes() {
    const isPractice = Boolean(photo?.practice);
    get("training-undo").disabled = !boxes.length;
    get("training-add").disabled = !photo || !boxes.length || isPractice;
    get("training-add").hidden = isPractice;
    get("training-split-field").hidden = isPractice;
    get("training-practice-note").hidden = !isPractice;
    get("training-add").textContent = split.value === "val" ? "加入验证集" : "加入训练集";
    get("training-boxes").replaceChildren(...boxes.map((box, index) => {
      const row = document.createElement("li");
      const label = document.createElement("span");
      label.textContent = "框 " + (index + 1) + " · " + classes[box.classId].label;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "flat-button";
      remove.textContent = "移除";
      remove.setAttribute("aria-label", "移除标注框 " + (index + 1));
      remove.addEventListener("click", () => {
        boxes.splice(index, 1);
        renderBoxes();
      });
      row.append(label, remove);
      return row;
    }));
    paint();
  }

  function resetEditor() {
    photo = null;
    drag = null;
    keyboardStart = null;
    boxes = [];
    editor.hidden = true;
  }

  async function openPhoto(source, example = null) {
    const turn = ++revision;
    const selectedRoute = route;
    resetEditor();
    setStatus("正在打开照片…");
    try {
      const file = example ? await (await fetch(source)).blob() : source;
      const bitmap = await createImageBitmap(file);
      try {
        if (turn !== revision || (example && selectedRoute !== route)) return;
        const image = document.createElement("canvas");
        const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
        image.width = Math.max(1, Math.round(bitmap.width * scale));
        image.height = Math.max(1, Math.round(bitmap.height * scale));
        const painter = image.getContext("2d", { alpha: false });
        painter.fillStyle = "#ffffff";
        painter.fillRect(0, 0, image.width, image.height);
        painter.drawImage(bitmap, 0, 0, image.width, image.height);
        photo = { name: file.name, image, practice: Boolean(example) };
        const credit = get("training-practice-source");
        credit.hidden = !example?.source;
        if (example?.source) {
          credit.href = example.source;
          credit.title = example.author || "原图与许可";
        }
        if (example) {
          category.value = "0";
          picker.value = "";
        }
        canvas.width = image.width;
        canvas.height = image.height;
        cursor = { x: .5, y: .5 };
        editor.hidden = false;
        renderBoxes();
        setStatus("");
        if (example) canvas.focus();
        return true;
      } finally {
        bitmap.close();
      }
    } catch {
      if (turn === revision) setStatus("无法读取这张照片，请尝试 JPG 或 PNG。", true);
    }
  }

  async function loadRecognitionPhoto(file, preferredRoute) {
    if (!file || picker.disabled) return;
    if (photo && !photo.practice && (boxes.length || drag || keyboardStart)) {
      setStatus("请先加入当前样本或撤销标注，再打开识别页的照片。", true);
      return;
    }
    if (Object.hasOwn(targets, preferredRoute) && target.value !== preferredRoute) {
      target.value = preferredRoute;
      target.dispatchEvent(new Event("change"));
    }
    picker.value = "";
    if (await openPhoto(file)) setStatus("已载入智能识别中的照片。请核对训练目标，再画框加入样本。");
  }

  picker.addEventListener("change", () => {
    const file = picker.files[0];
    if (!file || picker.disabled) return;
    if (file.size > 16 * 1024 * 1024) {
      picker.value = "";
      return setStatus("请选择 16 MB 以内的照片。", true);
    }
    void openPhoto(file);
  });

  practice.addEventListener("click", () => {
    if (practice.disabled) return;
    if (photo && !photo.practice && (boxes.length || drag || keyboardStart)) {
      return setStatus("请先加入当前样本或撤销标注，再打开练习照片。", true);
    }
    const sampleRoute = route === "legacy" ? "printer" : route === "custom" ? "router" : route;
    const example = (route === "legacy" && deviceModels["printer-panel"]?.example) || deviceModels[sampleRoute]?.example || {};
    const sampleId = sampleRoute === "remote" ? "cool" : sampleRoute;
    const source = example.data || samples.get(sampleId);
    if (source) void openPhoto(source, example);
  });

  const clamp = (value) => Math.min(1, Math.max(0, value));
  function point(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
  }

  function finishBox(start, end) {
    const box = bounds(start, end);
    if (box.w < .01 || box.h < .01) {
      setStatus("标注框太小，请框住整个可见部件。", true);
      paint();
      return;
    }
    boxes.push({ ...box, classId: Number(get("training-class").value) });
    setStatus("已添加 " + classes[boxes.at(-1).classId].label + " 的标注框。");
    renderBoxes();
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (!photo || drag || event.button !== 0) return;
    keyboardStart = null;
    canvas.setPointerCapture(event.pointerId);
    const start = point(event);
    drag = { id: event.pointerId, start, end: start };
  });
  canvas.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId) return;
    drag.end = point(event);
    paint();
  });
  canvas.addEventListener("pointerup", (event) => {
    if (drag?.id !== event.pointerId) return;
    const start = drag.start;
    drag = null;
    finishBox(start, point(event));
  });
  canvas.addEventListener("pointercancel", () => { drag = null; paint(); });
  canvas.addEventListener("focus", paint);
  canvas.addEventListener("blur", paint);
  canvas.addEventListener("keydown", (event) => {
    if (!photo) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (keyboardStart) {
        const start = keyboardStart;
        keyboardStart = null;
        finishBox(start, cursor);
      } else {
        keyboardStart = { ...cursor };
        setStatus("已选择一个框角。用方向键移动，再按 Enter 完成。");
      }
      return;
    }
    const offset = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!offset) return;
    event.preventDefault();
    const distance = event.shiftKey ? .07 : .015;
    cursor = { x: clamp(cursor.x + offset[0] * distance), y: clamp(cursor.y + offset[1] * distance) };
    paint();
  });
  split.addEventListener("change", renderBoxes);
  get("training-undo").addEventListener("click", () => { boxes.pop(); renderBoxes(); });
  get("training-add").addEventListener("click", async () => {
    if (!photo || photo.practice || !boxes.length) return;
    if (queue.length >= maxSamples) return setStatus("本次最多加入 40 张。请先下载样本再开启下一批。", true);
    const entry = { name: photo.name, split: split.value, boxes: boxes.slice() };
    const turn = ++revision;
    picker.disabled = true;
    practice.disabled = true;
    target.disabled = true;
    editor.hidden = true;
    try {
      const jpg = await new Promise((resolve) => photo.image.toBlob(resolve, "image/jpeg", .92));
      if (!jpg) throw new Error("image encoding failed");
      const data = new Uint8Array(await jpg.arrayBuffer());
      queue.push({ ...entry, data, thumbnail: URL.createObjectURL(jpg) });
      resetEditor();
      picker.value = "";
      renderQueue();
      setStatus("已加入：" + entry.name);
    } catch {
      if (turn === revision) editor.hidden = false;
      setStatus("保存照片失败，请重试。", true);
    } finally {
      picker.disabled = false;
      practice.disabled = false;
      target.disabled = false;
    }
  });

  const encoder = new TextEncoder();
  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  // Stored ZIP entries keep the download self-contained without a browser package.
  function zipArchive(files) {
    const content = [];
    const entries = [];
    let offset = 0;
    for (const [filename, value] of Object.entries(files)) {
      const data = typeof value === "string" ? encoder.encode(value) : value;
      const name = encoder.encode(filename);
      const checksum = crc32(data);
      const local = new DataView(new ArrayBuffer(30 + name.length));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x800, true);
      local.setUint16(12, 0x21, true);
      local.setUint32(14, checksum, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);
      new Uint8Array(local.buffer, 30).set(name);
      content.push(local.buffer, data);
      const entry = new DataView(new ArrayBuffer(46 + name.length));
      entry.setUint32(0, 0x02014b50, true);
      entry.setUint16(4, 20, true);
      entry.setUint16(6, 20, true);
      entry.setUint16(8, 0x800, true);
      entry.setUint16(14, 0x21, true);
      entry.setUint32(16, checksum, true);
      entry.setUint32(20, data.length, true);
      entry.setUint32(24, data.length, true);
      entry.setUint16(28, name.length, true);
      if (filename.endsWith("/")) entry.setUint32(38, 0x10, true);
      entry.setUint32(42, offset, true);
      new Uint8Array(entry.buffer, 46).set(name);
      entries.push(entry.buffer);
      offset += local.byteLength + data.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, entries.reduce((size, item) => size + item.byteLength, 0), true);
    end.setUint32(16, offset, true);
    return new Blob([...content, ...entries, end.buffer], { type: "application/zip" });
  }

  get("training-export").addEventListener("click", () => {
    if (!queue.length) return;
    const empty = new Uint8Array();
    const filename = route === "legacy" ? "shiwei-yolov8-dataset.zip" : "shiwei-" + route + "-dataset.zip";
    const files = { "images/train/": empty, "images/val/": empty, "labels/train/": empty, "labels/val/": empty };
    files["data.yaml"] = "train: images/train\nval: images/val\nnames:\n" +
      classes.map((entry, index) => "  " + index + ": " + entry.name).join("\n") + "\n";
    files["README.txt"] = [
      "Prepare data", "Use real, authorized photos. Mark all visible target parts.",
      "Use train photos for training and val photos for validation.",
      "Keep photos from the same device in the same split.",
      "For training and browser export, the Shiwei source ZIP includes train_yolo.py. It can combine several dataset ZIPs.",
      "The default initial checkpoint is yolov8n.pt.",
      "", "Train", "Open this folder in your terminal.",
      "python -m pip install ultralytics onnx",
      "python train_yolo.py " + filename + " --route " + route + " --run-dir shiwei-" + route + "-run",
      "", "Reference: https://docs.ultralytics.com/datasets/detect", "",
    ].join("\n");
    queue.forEach((image, index) => {
      const file = "device-" + batchId + "-" + String(index + 1).padStart(4, "0");
      files["images/" + image.split + "/" + file + ".jpg"] = image.data;
      files["labels/" + image.split + "/" + file + ".txt"] = image.boxes.map((box) => {
        const coords = [box.x + box.w / 2, box.y + box.h / 2, box.w, box.h];
        return box.classId + " " + coords.map((value) => value.toFixed(6)).join(" ");
      }).join("\n") + "\n";
    });
    const url = URL.createObjectURL(zipArchive(files));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    setStatus("已导出 " + queue.length + " 张样本。");
  });
  renderQueue();
  window.shiweiTraining = { loadRecognitionPhoto };
})();

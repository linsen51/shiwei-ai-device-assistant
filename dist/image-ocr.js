"use strict";

window.shiweiImageOCR = (() => {
  const get = id => document.getElementById(id);
  const input = get("ocr-file"), upload = get("ocr-upload"), runButton = get("ocr-run");
  const preview = get("ocr-preview"), overlay = get("ocr-overlay");
  const reference = get("ocr-reference"), output = get("ocr-output");
  const sampleButtons = [...document.querySelectorAll("[data-ocr-sample]")];
  let photo = null, result = null, request = null, loading = false, revision = 0;
  let samplesPromise;

  function setStatus(message = "", error = false, target = get("ocr-status")) {
    target.textContent = message;
    target.hidden = !message;
    target.classList.toggle("error", error);
  }

  function updateControls() {
    runButton.disabled = !photo || loading || Boolean(request);
    runButton.textContent = request ? "识别中…" : "开始文字识别";
    get("ocr-rotate").disabled = !photo || loading || Boolean(request);
    get("ocr-copy").disabled = get("ocr-download").disabled = !result?.text;
  }

  function refreshPreview() {
    const marked = Boolean(result?.lines.length && get("ocr-show-boxes").checked);
    preview.hidden = !photo || marked;
    overlay.hidden = !photo || !marked;
    get("ocr-upload-prompt").hidden = Boolean(photo);
    get("ocr-replace").hidden = !photo;
    get("ocr-photo-info").hidden = !photo;
    get("ocr-box-toggle").hidden = !result?.lines.length;
    upload.classList.toggle("has-preview", Boolean(photo));
    if (photo) {
      preview.src = photo.url;
      get("ocr-file-name").textContent = photo.name;
    } else {
      preview.removeAttribute("src");
      get("ocr-file-name").textContent = "";
    }
    for (const button of sampleButtons) {
      button.setAttribute("aria-pressed", String(photo?.sample === button.dataset.ocrSample));
    }
  }

  function clearResult() {
    result = null;
    output.value = "";
    get("ocr-result").hidden = true;
    get("ocr-empty").hidden = false;
    get("ocr-lines").replaceChildren();
    get("ocr-line-details").open = false;
    get("ocr-line-details").hidden = true;
    get("ocr-eval-detail").hidden = true;
    setStatus("", false, get("ocr-copy-status"));
    refreshPreview();
    updateControls();
  }

  function releasePhoto() {
    if (photo?.objectUrl) URL.revokeObjectURL(photo.url);
    photo = null;
  }

  function cancelRecognition() {
    request?.abort();
    request = null;
  }

  function reset() {
    revision++;
    cancelRecognition();
    loading = false;
    releasePhoto();
    reference.value = "";
    input.value = "";
    get("ocr-show-boxes").checked = true;
    upload.classList.remove("dragging");
    clearResult();
    setStatus();
  }

  async function selectPhoto(resolveSource, keepReference = false) {
    const ticket = ++revision;
    const replacing = Boolean(photo || loading);
    cancelRecognition();
    releasePhoto();
    loading = true;
    if (replacing && !keepReference) reference.value = "";
    get("ocr-show-boxes").checked = true;
    clearResult();
    setStatus("正在读取图片…");
    let objectUrl;
    try {
      const source = await resolveSource();
      if (ticket !== revision) return false;
      if (source.blob) objectUrl = URL.createObjectURL(source.blob);
      const url = objectUrl || source.data;
      const image = new Image();
      image.src = url;
      await image.decode();
      if (ticket !== revision) return false;
      if (!image.naturalWidth || !image.naturalHeight) throw new Error("empty image");
      photo = { image, url, objectUrl: Boolean(objectUrl), name: source.name, sample: source.sample };
      objectUrl = undefined; // The active photo now owns it.
      if (source.reference !== undefined) reference.value = source.reference;
      setStatus("图片已就绪，点击「开始文字识别」。");
      refreshPreview();
      return true;
    } catch {
      if (ticket === revision) setStatus("无法读取图片，请选择一张可打开的 JPG、PNG 或 WebP 图片。", true);
      return false;
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (ticket === revision) {
        loading = false;
        updateControls();
      }
    }
  }

  function selectFile(file) {
    if (!file) return;
    if (!file.size || (file.type && !file.type.startsWith("image/")) || file.size > 24 * 1024 * 1024) {
      setStatus("请选择大小不超过 24 MB 的图片文件。", true);
      return;
    }
    void selectPhoto(() => ({ blob: file, name: file.name }));
  }

  function getSamples() {
    const embedded = get("embedded-ocr-samples");
    if (embedded) return Promise.resolve(JSON.parse(embedded.textContent));
    samplesPromise ??= fetch("ocr-samples.json").then(response => {
      if (!response.ok) throw new Error("sample file missing");
      return response.json();
    }).catch(error => { samplesPromise = null; throw error; });
    return samplesPromise;
  }

  for (const button of sampleButtons) {
    button.addEventListener("click", () => {
      const sample = button.dataset.ocrSample;
      void selectPhoto(async () => ({ ...(await getSamples())[sample], sample }));
    });
  }

  function normalizedCharacters(text) {
    return Array.from(text.normalize("NFKC").replace(/\s/gu, ""));
  }

  function editDistance(referenceChars, recognizedChars) {
    let start = 0, refEnd = referenceChars.length, readEnd = recognizedChars.length;
    while (start < refEnd && start < readEnd && referenceChars[start] === recognizedChars[start]) start++;
    while (refEnd > start && readEnd > start && referenceChars[refEnd - 1] === recognizedChars[readEnd - 1]) {
      refEnd--;
      readEnd--;
    }
    let left = referenceChars.slice(start, refEnd), right = recognizedChars.slice(start, readEnd);
    if (!left.length || !right.length) return left.length + right.length;
    if (right.length > left.length) [left, right] = [right, left];
    let previous = new Uint32Array(right.length + 1), current = new Uint32Array(right.length + 1);
    for (let column = 0; column <= right.length; column++) previous[column] = column;
    for (let row = 1; row <= left.length; row++) {
      current[0] = row;
      for (let column = 1; column <= right.length; column++) {
        current[column] = Math.min(previous[column] + 1, current[column - 1] + 1,
          previous[column - 1] + Number(left[row - 1] !== right[column - 1]));
      }
      [previous, current] = [current, previous];
    }
    return previous[right.length];
  }

  const percent = value => (value * 100).toFixed(1) + "%";

  function updateAccuracy() {
    if (!result) return;
    const expected = normalizedCharacters(reference.value);
    const actual = normalizedCharacters(result.text);
    const detail = get("ocr-eval-detail");
    detail.hidden = !expected.length;
    if (!expected.length) {
      get("ocr-accuracy").textContent = "—";
      get("ocr-accuracy-note").textContent = "填写正确原文后计算";
      return;
    }
    const edits = editDistance(expected, actual);
    const errorRate = edits / expected.length;
    get("ocr-accuracy").textContent = percent(Math.max(0, 1 - errorRate));
    get("ocr-accuracy-note").textContent = "与正确原文按字符对照";
    detail.textContent = "原文 " + expected.length + " 字符 · 结果 " + actual.length + " 字符 · 编辑差异 " + edits +
      " 次（含错字、漏字和多字） · 字符错误率 " + percent(errorRate);
  }

  function drawOverlay() {
    const image = photo.image;
    const scale = Math.min(1, 1700 / Math.max(image.naturalWidth, image.naturalHeight));
    overlay.width = Math.max(1, Math.round(image.naturalWidth * scale));
    overlay.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = overlay.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, overlay.width, overlay.height);
    ctx.drawImage(image, 0, 0, overlay.width, overlay.height);
    ctx.lineWidth = Math.max(2, Math.max(overlay.width, overlay.height) / 500);
    for (const line of result.lines) {
      const points = line.polygon;
      ctx.beginPath();
      points.forEach(([x, y], index) => {
        const method = index ? "lineTo" : "moveTo";
        ctx[method](x * overlay.width, y * overlay.height);
      });
      ctx.closePath();
      ctx.strokeStyle = line.confidence >= .75 ? "#2455d9" : "#cb741d";
      ctx.stroke();
    }
  }

  function showResult() {
    output.value = result.text;
    let confidenceSum = 0, characterCount = 0;
    const list = get("ocr-lines");
    list.replaceChildren();
    for (const line of result.lines) {
      const length = normalizedCharacters(line.text).length;
      confidenceSum += line.confidence * length;
      characterCount += length;
      const item = document.createElement("li");
      const text = document.createElement("span"), score = document.createElement("small");
      text.textContent = line.text;
      score.textContent = percent(line.confidence);
      item.classList.toggle("low-confidence", line.confidence < .75);
      item.append(text, score);
      list.append(item);
    }
    get("ocr-confidence").textContent = characterCount ? percent(confidenceSum / characterCount) : "—";
    get("ocr-count").textContent = characterCount + " 字符 · " + result.lines.length + " 文字块";
    get("ocr-line-details").hidden = !result.lines.length;
    updateAccuracy();
    if (result.lines.length) drawOverlay();
    get("ocr-empty").hidden = true;
    get("ocr-result").hidden = false;
    refreshPreview();
    updateControls();
  }

  async function recognize() {
    if (!photo || loading || request) return;
    const selected = photo;
    const controller = new AbortController();
    request = controller;
    clearResult();
    setStatus("正在加载本地 OCR 模型，首次使用可能需要一些时间…");
    try {
      const recognized = await window.shiweiRemotePanel.inspectDocument(selected.image, controller.signal, (part, total) => {
        if (request === controller) setStatus(total === 1 ? "正在检测和识别文字…" : "正在识别图片区域 " + part + " / " + total + "…");
      });
      if (request !== controller || photo !== selected) return;
      result = recognized;
      showResult();
      setStatus(recognized.truncated ? "图片文字区域过多，已读取部分文字。可分区裁剪后继续识别。"
        : recognized.lines.length ? "文字识别完成。蓝框标记文字区域，橙框标记置信度较低的区域。"
          : "未检测到可读文字，可以换一张更清晰的图片。");
      if (matchMedia("(max-width: 760px)").matches) get("ocr-result").scrollIntoView({ block: "nearest" });
    } catch (error) {
      if (request === controller && !controller.signal.aborted) {
        setStatus("文字识别失败，请重新识别或换一张图片。", true);
        console.warn("OCR inference failed", error);
      }
    } finally {
      if (request === controller) {
        request = null;
        updateControls();
      }
    }
  }

  async function rotatePhoto() {
    if (!photo || loading || request) return;
    const selected = photo, image = selected.image;
    const scale = Math.min(1, 3200 / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = height;
    canvas.height = width;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(height, 0);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(image, 0, 0, width, height);
    await selectPhoto(() => new Promise((resolve, reject) => canvas.toBlob(blob => {
      if (blob) resolve({ blob, name: selected.name, sample: selected.sample });
      else reject(new Error("rotation failed"));
    }, "image/png")), true);
  }

  get("ocr-form").addEventListener("submit", event => { event.preventDefault(); void recognize(); });
  get("ocr-reset").addEventListener("click", reset);
  get("ocr-rotate").addEventListener("click", rotatePhoto);
  get("ocr-show-boxes").addEventListener("change", refreshPreview);
  reference.addEventListener("input", updateAccuracy);
  input.addEventListener("change", () => {
    const file = input.files[0];
    input.value = "";
    selectFile(file);
  });
  upload.addEventListener("click", event => { if (event.target !== input) input.click(); });
  for (const eventName of ["dragenter", "dragover", "dragleave", "drop"]) {
    upload.addEventListener(eventName, event => {
      event.preventDefault();
      upload.classList.toggle("dragging", eventName === "dragenter" || eventName === "dragover");
      if (eventName === "drop") selectFile(event.dataTransfer.files[0]);
    });
  }

  get("ocr-copy").addEventListener("click", async () => {
    if (!result?.text) return;
    const target = get("ocr-copy-status");
    try {
      await navigator.clipboard.writeText(result.text);
      setStatus("已复制文字。", false, target);
    } catch {
      output.focus();
      output.select();
      setStatus("文字已选中，可按 Ctrl+C 复制。", false, target);
    }
  });
  get("ocr-download").addEventListener("click", () => {
    if (!result?.text) return;
    const anchor = document.createElement("a");
    anchor.href = URL.createObjectURL(new Blob([result.text], { type: "text/plain;charset=utf-8" }));
    anchor.download = (photo.name.replace(/\.[^.]+$/, "") || "识维") + "-文字识别.txt";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
  });

  async function loadDevicePhoto(devicePhoto) {
    const loaded = await selectPhoto(() => devicePhoto.file ? { blob: devicePhoto.file, name: devicePhoto.file.name }
      : { data: devicePhoto.remoteData || devicePhoto.data, name: "设备照片.jpg" });
    if (loaded) void recognize();
  }

  return { reset, loadDevicePhoto };
})();

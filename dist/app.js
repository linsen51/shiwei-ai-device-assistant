"use strict";

const get = (id) => document.getElementById(id);
const form = get("ask-form");
const question = get("question");
const customDevice = get("custom-device");
const fileInput = get("file-input");
const contextInput = get("context-input");
const audioInput = get("audio-input");
const sendRecording = get("send-recording");
const preview = get("preview");
const upload = get("upload-area");
const voice = get("voice-button");
const ask = get("ask-button");
const identifyPhoto = get("identify-photo");
const settings = get("settings");
const settingsForm = get("settings-form");
const detectionThreshold = get("yolo-threshold");
const samples = new Map();
const sampleButtons = [];
const standalone = Boolean(get("embedded-guide"));
const idleAction = "开始识别";
const autoDevice = {
  label: "智能识别",
  instruction: "上传一张完整的设备照片，也可以先输入或说出想完成的操作。确认设备类型后即可继续查询。",
  samples: [],
  question: "我想让空调两个小时后自动关机",
};
const autoExampleRoute = "remote";

let guide;
let directModel;
let engine = "demo";
let explicitEngine = false;
let deviceModels = {};
const modelOverrides = new Map();
const thresholds = new Map();
let importingModel = false;
let apiKey = "";
let workspaceId = "";
let serverHasKey = false;
let currentPhoto = null;
let contextPhoto = null;
let currentAudio = null;
let audioUrl = "";
let pendingQuery = null;
let recording = null;
let startingMic = false;
let micRevision = 0;
let activeRoute = "";
let deviceReview = null;
let reviewedPhoto = null;
let photoForRoute = null;
let photoForPanel = null;
let audioImport = null;
let reaskWithContext = false;
const imageRevisions = { device: 0, context: 0 };
const loadingImages = new Set();

function modelFor(route = activeRoute) {
  return modelOverrides.get(route) || deviceModels[route];
}

function thresholdFor(route = activeRoute) {
  return thresholds.get(route) || modelFor(route)?.threshold || "0.18";
}

function status(message = "", isError = false, target = get("status")) {
  target.textContent = message;
  target.hidden = !message;
  target.classList.toggle("error", isError);
  if (target === get("status")) {
    get("set-up-cloud").hidden = true;
    get("set-up-yolo").hidden = true;
  }
}

function offerCloud(message) {
  status(message);
  get("set-up-cloud").hidden = false;
}

function offerPhotoModels(message) {
  offerCloud(message);
  get("set-up-yolo").hidden = false;
}

function showEmpty() {
  deviceReview = null;
  get("answer").hidden = true;
  get("empty-result").hidden = false;
  get("printer-guide").hidden = true;
  get("detection-image").hidden = true;
  get("detection-image").classList.remove("panel-ocr-image");
  get("panel-image-caption").hidden = true;
  get("remote-panel-check").hidden = true;
  get("device-review-actions").hidden = true;
  get("printer-recheck-panel").hidden = true;
  const autoActions = get("auto-route-actions");
  autoActions.hidden = true;
  autoActions.replaceChildren();
}

function showResult(result) {
  const labels = { recognized: "已识别", need_photo: "需要补拍", no_device: "请检查照片", review: "需要核对设备类别",
    operation: "离线操作说明", operation_unknown: "操作问题" };
  get("answer").dataset.status = result.status;
  get("answer-label").textContent = result.label || (engine === "demo" && result.status === "recognized" ? "示例结果" : labels[result.status]);
  get("answer-title").textContent = result.title;
  get("answer-description").textContent = result.description;
  const device = get("device-meta");
  device.hidden = !result.category && !result.panelName;
  device.textContent = result.panelName ? "面板布局 · " + result.panelName
    : [result.category, result.brand, result.model || "型号待确认"].filter(Boolean).join(" · ");
  const panelCaption = get("panel-image-caption");
  panelCaption.hidden = true;
  if (result.image && (result.highlights?.length || result.showPanelImage)) {
    const canvas = get("detection-image");
    const marked = Boolean(result.highlights?.length);
    canvas.setAttribute("aria-label", result.deviceText ? "照片中读取到的设备提示文字"
      : marked ? "照片中识别到的遥控器按键文字" : "照片中的遥控器面板区域");
    canvas.classList.add("panel-ocr-image");
    canvas.hidden = !window.shiweiRemotePanel.draw(canvas, result.image, result.highlights || [], result.anchors);
    panelCaption.textContent = result.deviceText ? "蓝框标记照片中读取到的提示文字。"
      : marked ? "蓝框标记照片中识别到的相关按键文字。" : "照片中的相关面板区域。";
    panelCaption.hidden = canvas.hidden;
  }
  fillList("clues", "clues-group", result.clues);
  fillList("next-step", "steps-group", result.steps);
  renderOperationChoices("operation-followups", result.questions);
  renderRemotePanelChoices(result);
  const heard = get("heard-question");
  heard.hidden = !result.heard;
  heard.textContent = result.heard ? "听到的问题 · " + result.heard : "";
  const reference = result.reference;
  get("source-group").hidden = !reference;
  const kind = reference?.type === "manual" ? "用户上传的说明书" : "";
  get("source-note").textContent = [kind, reference?.note].filter(Boolean).join(" · ");
  const source = get("source");
  source.hidden = !reference?.url;
  if (reference?.url) source.href = reference.url;
  else source.removeAttribute("href");
  source.textContent = reference?.label || "";
  const printerAction = get("printer-guide-result");
  printerAction.hidden = activeRoute !== "printer" || reference?.url !== guide.entries.printer.sourceUrl;
  printerAction.dataset.model = result.model || "";
  get("result-actions").hidden = activeRoute === "auto" || engine !== "cloud" ||
    !(result.status === "need_photo" || (result.status === "recognized" && !result.model));
  get("result-photo").textContent = result.status === "recognized" ? "补拍铭牌并识别" : "补图并识别";
  get("answer-details").hidden = false;
  get("empty-result").hidden = true;
  get("answer").hidden = false;
  if (matchMedia("(max-width: 760px)").matches) {
    get("answer").scrollIntoView({ block: "nearest" });
  }
}

function looksLikeDocument(guess) {
  return guess.documentScore >= .48 || (guess.route === "document" && guess.score >= .36);
}

function strongCategory(guess) {
  return guess.score >= .72 && guess.lead >= .23;
}

function showDeviceReview(photo, selectedRoute, guess) {
  const documentLike = looksLikeDocument(guess);
  const unrelated = (guess.route === "other" && guess.score >= .78) || documentLike;
  const suggestedRoute = !unrelated && strongCategory(guess) && guess.route !== selectedRoute &&
    Object.hasOwn(guide.routes, guess.route) ? guess.route : "";
  const selected = guide.routes[selectedRoute].label;
  const suggested = guide.routes[suggestedRoute]?.label;
  deviceReview = { photo, suggestedRoute, canContinue: !unrelated };
  const switchButton = get("device-review-switch");
  switchButton.hidden = !suggested;
  switchButton.textContent = suggested ? "带照片去" + suggested + "识别" : "";
  get("device-review-continue").hidden = unrelated;
  get("device-review-ocr").hidden = !documentLike;
  get("device-review-replace").hidden = !unrelated;
  get("device-review-actions").hidden = false;
  showResult({
    status: "review",
    title: documentLike ? "这张图更像文档或截图"
      : unrelated ? "未确认到支持的设备"
        : suggested ? "照片更像" + suggested : "暂时无法确认是" + selected,
    description: documentLike ? "可以转到图片文字识别，读取文档或截图中的文字。"
      : unrelated ? "请换成能看见设备外观的实拍照片。"
      : suggested ? "当前选的是" + selected + "。可以带着这张照片切换设备入口。"
      : "试着补拍清楚的整机照片，或按你选定的类别尝试检测。",
  });
}

function openAutoRoute(photo, route, reviewed = false) {
  if (activeRoute !== "auto" || currentPhoto !== photo || ask.disabled) return;
  photoForRoute = { route, photo, reviewed, question: question.value.trim() };
  location.hash = route;
}

function renderAutoActions(photo, guess, recommended, documentLike, other) {
  const container = get("auto-route-actions");
  const main = document.createElement("div");
  main.className = "flow-buttons";
  const button = (label, action, primary = false) => {
    const element = document.createElement("button");
    element.type = "button";
    element.className = primary ? "primary-button" : "secondary-button";
    element.textContent = label;
    element.addEventListener("click", action);
    return element;
  };

  if (documentLike) {
    main.append(button("转到图片文字识别", () => openAutoRoute(photo, "ocr"), true));
  } else {
    if (recommended) main.append(button("进入" + guide.routes[recommended].label + "助手", () => openAutoRoute(photo, recommended), true));
    else if (other) main.append(button("使用自定义设备", () => openAutoRoute(photo, "custom"), true));
    main.append(button("读取图中文字", () => openAutoRoute(photo, "ocr")));
    if (photo.file) main.append(button("标注这张照片", () => {
      if (ask.disabled || photo !== currentPhoto) return;
      photoForRoute = { route: "training", photo, trainingTarget: recommended || "custom" };
      location.hash = "training";
    }));
  }
  main.append(button("更换照片", () => { if (!ask.disabled) fileInput.click(); }));
  container.replaceChildren(main);

  if (!documentLike) {
    const details = document.createElement("details");
    details.open = !recommended && !other;
    const summary = document.createElement("summary");
    summary.textContent = recommended || other ? "更正设备类别" : "选择与你实物一致的设备类别";
    const options = document.createElement("div");
    options.className = "auto-category-options";
    options.setAttribute("role", "group");
    options.setAttribute("aria-label", "设备类别候选");
    for (const item of guess.ranked) {
      if (!deviceModels[item.route] || !guide.routes[item.route] || item.route === recommended) continue;
      const option = button("", () => openAutoRoute(photo, item.route, true));
      option.classList.add("auto-category-option");
      const name = document.createElement("span");
      name.textContent = guide.routes[item.route].label;
      const confidence = document.createElement("span");
      confidence.textContent = "置信度 " + Math.round(item.score * 100) + "%";
      option.append(name, confidence);
      options.append(option);
    }
    if (!other) {
      options.append(button("其他设备（自定义）", () => openAutoRoute(photo, "custom")));
    }
    const note = document.createElement("p");
    note.className = "field-help";
    note.textContent = "类别置信度来自模型估计，请结合实物核对。";
    details.append(summary, options, note);
    container.append(details);
  }
  container.hidden = false;
}

function showAutoResult(photo, guess, scan) {
  const documentLike = looksLikeDocument(guess);
  const other = guess.route === "other" && guess.score >= .78;
  const boxes = scan?.detections?.boxes || [];
  const recommended = !documentLike && !other && boxes.length ? scan.route : "";
  const suggested = guide.routes[guess.route]?.label;
  const score = Math.round((documentLike ? guess.documentScore : guess.score) * 100);
  const canvas = get("detection-image");
  if (recommended) {
    canvas.setAttribute("aria-label", "智能识别得到的候选设备检测框");
    window.shiweiYolo.draw(canvas, scan.detections);
    canvas.hidden = false;
  }
  showResult({
    status: recommended ? "recognized" : "review",
    label: recommended ? "设备类型建议" : documentLike ? "图片内容判断" : "待确认",
    title: documentLike ? "这张图更像文档或截图" : recommended ? "照片更像" + suggested
      : other ? "暂未识别到内置设备类别" : "请选择设备类别",
    description: documentLike ? "文档类别置信度 " + score + "%。可以直接读取这张图片里的文字。"
      : recommended ? "类别模型置信度 " + score + "%，定位模型检测到 " + boxes.length + " 个候选目标。请核对照片上的框，确认后进入助手。"
        : other ? "可以使用自定义设备入口，或查看其他候选类别。"
          : suggested && strongCategory(guess) ? "照片外观更像" + suggested + "，暂未找到可靠的定位框。请核对类别或更换照片。"
            : "分类结果存在不确定性，请选择正确的设备类别或重新拍摄。",
    clues: boxes.map(box => box.label + " · 定位置信度 " + Math.round(box.score * 100) + "%"),
  });
  renderAutoActions(photo, guess, recommended, documentLike, other);
}

async function runAutoRecognition() {
  const photo = currentPhoto;
  const categoryModel = deviceModels["device-check"];
  if (!photo) return status("请先上传设备照片，或试用实拍示例。", true);
  if (!categoryModel) return status("设备类别模型文件缺失，请重新打开完整识维。", true);

  showEmpty();
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort("timeout"), 90000);
  lockQuery(request, "正在识别…");
  status("正在本机判断照片的设备类别。");
  let guess;
  try {
    guess = photo.categoryGuess ??= await window.shiweiYolo.identifyCategory(categoryModel, photo.data);
    if (request.signal.aborted) return;
    const model = deviceModels[guess.route];
    let scan;
    if (!looksLikeDocument(guess) && strongCategory(guess) && model && guide.routes[guess.route]) {
      status("正在使用" + model.name + "定位候选设备。");
      const threshold = Number(model.threshold);
      const detections = await window.shiweiYolo.detect(model, photo.data, threshold, request.signal);
      if (request.signal.aborted) return;
      scan = { route: guess.route, model, threshold, detections };
      photo.autoDetection = scan;
    }
    showAutoResult(photo, guess, scan);
    status();
  } catch (error) {
    if (!request.signal.aborted) {
      if (guess) {
        showAutoResult(photo, guess);
        status("类别判断已完成，定位模型暂时无法运行。仍可选择设备类别继续。", true);
      } else {
        status("类别识别失败，请检查模型文件或重新上传照片。", true);
      }
      console.warn("Automatic device recognition:", error);
    }
  } finally {
    clearTimeout(timeout);
    if (pendingQuery === request) {
      if (request.signal.reason === "timeout") {
        if (guess) showAutoResult(photo, guess);
        status("模型识别超时，请重试或手动选择设备类别。", true);
      }
      pendingQuery = null;
      unlockQuery();
    }
  }
}

function showYoloResult(detections, model, categoryUncertain = false) {
  const boxes = detections.boxes;
  const canvas = get("detection-image");
  canvas.setAttribute("aria-label", "照片上的部件检测框，标签和置信度列在下方");
  if (boxes.length) window.shiweiYolo.draw(canvas, detections);
  canvas.hidden = boxes.length === 0;
  showResult({
    status: categoryUncertain ? "review" : boxes.length ? "recognized" : "need_photo",
    title: boxes.length ? (categoryUncertain ? "找到 " + boxes.length + " 个候选框" : "检测到 " + boxes.length + " 个目标") : "没有检测到该设备或部件",
    description: categoryUncertain ? "设备类别待确认。以下是按你选定的模型尝试得到的结果。"
      : "使用「" + model.name + "」在当前浏览器中检测。",
    clues: boxes.map(box => box.label + " · 置信度 " + Math.round(box.score * 100) + "%"),
    steps: boxes.length
      ? ["核对照片上的框。可以直接输入常见操作问题，也可以切换到通义千问结合照片提问。"]
      : ["请拍清整个设备，换一个角度或补光后再试。"],
  });
  get("printer-recheck-panel").hidden = categoryUncertain || model.route !== "printer" || !deviceModels["printer-panel"];
}

function fillList(listId, groupId, items = []) {
  const elements = items.map((item) => {
    const li = document.createElement("li");
    li.textContent = item;
    return li;
  });
  get(listId).replaceChildren(...elements);
  get(groupId).hidden = elements.length === 0;
}

function drawSample(mode) {
  const canvas = document.createElement("canvas");
  canvas.width = 720;
  canvas.height = 460;
  const ctx = canvas.getContext("2d");
  const background = ctx.createLinearGradient(0, 0, 720, 460);
  background.addColorStop(0, "#dee8fb");
  background.addColorStop(1, "#bacdea");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, 720, 460);

  const rounded = (x, y, w, h, radius, color) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fillStyle = color;
    ctx.fill();
  };
  if (mode !== "cool" && mode !== "dry") {
    drawAppliance(ctx, rounded, mode);
    return canvas;
  }
  ctx.save();
  ctx.shadowColor = "#253b6e50";
  ctx.shadowBlur = 30;
  ctx.shadowOffsetY = 12;
  rounded(189, 38, 342, 472, 39, "#f9fafb");
  ctx.restore();
  rounded(220, 76, 280, 180, 23, "#345057");
  const screen = ctx.createLinearGradient(220, 76, 500, 256);
  screen.addColorStop(0, "#cdddc8");
  screen.addColorStop(1, "#a9c2af");
  rounded(229, 85, 262, 162, 16, screen);
  ctx.fillStyle = "#263e39";
  ctx.font = "700 68px monospace";
  ctx.fillText("25°", 345, 184);
  ctx.strokeStyle = "#263e39";
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  const centerX = 286;
  const centerY = 154;
  if (mode === "cool") {
    for (let angle = 0; angle < 6; angle += 1) {
      ctx.save();
      ctx.translate(centerX, centerY);
      ctx.rotate(angle * Math.PI / 3);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -32);
      ctx.moveTo(-9, -26);
      ctx.lineTo(0, -17);
      ctx.lineTo(9, -26);
      ctx.stroke();
      ctx.restore();
    }
  } else {
    ctx.beginPath();
    ctx.moveTo(centerX, centerY - 33);
    ctx.bezierCurveTo(centerX + 12, centerY - 12, centerX + 26, centerY + 1, centerX + 25, centerY + 16);
    ctx.bezierCurveTo(centerX + 24, centerY + 44, centerX - 24, centerY + 44, centerX - 25, centerY + 16);
    ctx.bezierCurveTo(centerX - 26, centerY + 1, centerX - 12, centerY - 12, centerX, centerY - 33);
    ctx.stroke();
  }
  rounded(219, 286, 104, 53, 18, "#e1e7f1");
  rounded(352, 286, 147, 53, 18, "#e1e7f1");
  rounded(219, 358, 104, 52, 18, "#e9edf4");
  rounded(352, 358, 147, 52, 18, "#e9edf4");
  ctx.font = "650 18px system-ui, sans-serif";
  ctx.fillStyle = "#455870";
  ctx.textAlign = "center";
  ctx.fillText("开关", 271, 319);
  ctx.fillText("MODE", 425, 319);
  ctx.fillText("＋", 271, 391);
  ctx.fillText("－", 425, 391);
  return canvas;
}

function drawAppliance(ctx, round, id) {
  const caption = (text, x, y, size, color = "#405471") => {
    ctx.font = "700 " + size + "px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  };
  const dot = (x, y, radius, color) => round(x - radius, y - radius, radius * 2, radius * 2, radius, color);
  if (id === "washer") {
    round(156, 39, 408, 430, 24, "#f8fafc");
    round(176, 64, 368, 90, 13, "#dce4ee");
    round(356, 78, 163, 61, 9, "#252d3c");
    caption("4C", 437, 121, 41, "#9cecfe");
    dot(250, 109, 22, "#9ca9be");
    dot(360, 296, 126, "#a3b2c6");
    dot(360, 296, 108, "#374961");
    dot(360, 296, 91, "#7597b8");
    return;
  }
  if (id === "printer") {
    round(161, 94, 398, 281, 22, "#f9fafb");
    round(203, 118, 311, 106, 11, "#263447");
    caption("LOAD PAPER", 360, 184, 34, "#def1ff");
    round(190, 245, 340, 22, 8, "#8a9bb2");
    round(219, 288, 282, 56, 10, "#d0daea");
    return;
  }
  if (id === "router") {
    round(162, 87, 19, 196, 8, "#33465c");
    round(539, 87, 19, 196, 8, "#33465c");
    round(135, 204, 450, 144, 25, "#243247");
    for (const [x, label, color] of [[225, "Power", "#73d7a9"], [360, "Internet", "#707d8c"], [495, "Wi‑Fi", "#73d7a9"]]) {
      dot(x, 260, 10, color);
      caption(label, x, 306, 22, "#edf5ff");
    }
    return;
  }
  round(92, 42, 536, 311, 18, "#29384a");
  round(108, 58, 504, 276, 8, "#17283e");
  round(223, 160, 274, 70, 10, "#354963");
  caption("NO SIGNAL", 360, 206, 34, "#ecf5ff");
  round(334, 350, 53, 55, 5, "#334457");
  round(244, 402, 232, 18, 8, "#334457");
}

function photoChanged(photo) {
  currentPhoto = photo;
  if (activeRoute !== "auto" && !explicitEngine) applyEngine(photo && !photo.sample && modelFor() ? "yolo" : "demo");
  preview.hidden = !photo;
  if (photo) preview.src = photo.data;
  else preview.removeAttribute("src");
  get("replace-label").hidden = !photo;
  get("upload-prompt").hidden = Boolean(photo);
  upload.classList.toggle("has-preview", Boolean(photo));
  for (const button of sampleButtons) {
    button.setAttribute("aria-pressed", String(photo?.sample === button.dataset.sample));
  }
  showEmpty();
  refreshSubmit();
}

function blobAsData(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function clearContext() {
  imageRevisions.context += 1;
  loadingImages.delete("context");
  contextPhoto = null;
  contextInput.value = "";
  get("context-name").textContent = "";
  get("remove-context").hidden = true;
}

function isDeviceIdentification(text) {
  return /^(?:请)?(?:帮我)?(?:识别(?:一下)?(?:设备|图片|照片|这个设备|这台设备)?|这是什么设备|这是哪种设备)[？?。]?$/.test(text);
}

function isOperationQuestion(typed) {
  if (!typed || activeRoute === "custom" || !guide?.routes[activeRoute] || (engine === "cloud" && currentPhoto)) return false;
  const sampleQuestion = engine === "demo" && typed === guide.entries[currentPhoto?.sample]?.question;
  return !isDeviceIdentification(typed) && !sampleQuestion;
}

function refreshSubmit(micBusy = false) {
  const disabled = Boolean(micBusy || recording || startingMic || audioImport || pendingQuery || loadingImages.size);
  const operation = isOperationQuestion(question.value.trim());
  ask.disabled = disabled;
  identifyPhoto.disabled = disabled;
  identifyPhoto.hidden = !currentPhoto || !operation;
  if (!pendingQuery) ask.textContent = activeRoute === "auto" ? "开始智能识别" : operation ? "查询操作" : idleAction;
  get("auto-route-actions").querySelectorAll("button").forEach(button => { button.disabled = disabled; });
}

question.addEventListener("input", () => refreshSubmit());

function panelOperationResult(route, text, result, inspection) {
  const matches = window.shiweiOperations.panelEvidence(route, inspection.lines);
  const match = result.topic ? matches.find(item => item.topic === result.topic)
    : matches.length === 1 ? matches[0] : null;
  const readable = inspection.lines.filter(line => line.confidence >= .78).slice(0, 5);
  const highlights = match?.lines || readable;
  const evidence = highlights.map(line => "读到「" + line.text + "」 · 文字置信度 " + Math.round(line.confidence * 100) + "%");
  const photoEvidence = highlights.length ? { image: inspection.image, highlights, anchors: highlights, clues: evidence, deviceText: true } : {};
  if (match) {
    const answer = window.shiweiOperations.answer(route, text, match.topic);
    return { ...answer, ...photoEvidence, label: "照片提示匹配",
      reference: { ...answer.reference, note: answer.reference.note + " 请核对设备品牌、型号及面板上的实际提示。" } };
  }
  if (result.topic) {
    return { ...result, ...photoEvidence, label: "离线通用参考",
      reference: { ...result.reference, note: result.reference.note + " 照片中的文字未能确认这一提示，请核对实物后使用说明。" } };
  }
  return { ...result, ...photoEvidence, label: readable.length ? "面板文字已读取" : "需要补拍",
    title: matches.length > 1 ? "发现多个候选提示" : readable.length ? "请核对设备提示" : "未读到清晰的提示文字",
    description: matches.length > 1 ? "请选择与实际显示内容一致的操作问题。"
      : readable.length ? "已读取部分文字，暂时没有足够的资料确认具体含义。请补充设备型号或错误代码。"
        : "请靠近设备屏幕重新拍摄，确保报错文字清晰完整。",
    questions: matches.length > 1 ? window.shiweiOperations.list(route, matches.map(item => item.topic)) : result.questions,
  };
}

async function showPanelOperation(route, text, result, photo) {
  const display = inspection => showResult(panelOperationResult(route, text, result, inspection));
  if (photo.panelInspection) {
    display(photo.panelInspection);
    status();
    return;
  }
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort("timeout"), 90000);
  lockQuery(request, "读取面板中…");
  status("正在本机读取设备面板的提示文字，并核对已收录的操作资料。");
  try {
    const image = new Image();
    image.src = photo.remoteData || photo.data;
    await image.decode();
    const inspection = await window.shiweiRemotePanel.inspectDocument(image, request.signal);
    if (request.signal.aborted || currentPhoto !== photo) return;
    photo.panelInspection = { image, ...inspection };
    display(photo.panelInspection);
    status();
  } catch (error) {
    if (!request.signal.aborted && currentPhoto === photo) {
      console.warn("Device panel OCR:", error);
      display({ lines: [] });
      status("面板文字识别未完成，请补拍后重试。", true);
    }
  } finally {
    clearTimeout(timeout);
    if (pendingQuery === request) {
      if (request.signal.reason === "timeout") {
        display({ lines: [] });
        status("面板识别超时，请重试或换一张清晰的照片。", true);
      }
      pendingQuery = null;
      unlockQuery();
    }
  }
}

async function showOperation(text, topic) {
  if (pendingQuery) return;
  showEmpty();
  const result = window.shiweiOperations.answer(activeRoute, text, topic);
  const photo = currentPhoto;
  if (photo && !photo.sample && (window.shiweiOperations.isPanelQuestion(activeRoute, text) ||
      (topic && photo.panelInspection && window.shiweiOperations.panelEvidence(activeRoute, photo.panelInspection.lines).some(item => item.topic === topic)))) {
    await showPanelOperation(activeRoute, text, result, photo);
    return;
  }
  if (activeRoute !== "remote" || !result.topic || !photo || photo.sample) {
    if (activeRoute === "remote" && result.topic) {
      result.label = "离线通用参考";
      if (photo?.sample && result.topic.startsWith("timer")) {
        result.reference.note = "当前示意图只展示了开关、模式和温度键。上传实拍遥控器正面后可匹配具体的定时按键。";
      } else if (!photo) {
        result.reference.note += " 上传完整遥控器照片可按实际面板查询。";
      }
    }
    showResult(result);
    status();
    return;
  }
  const guideForPhoto = inspection => window.shiweiRemoteGuide.resultFor(result, text, inspection, photo.remoteConfirmation);
  if (photo.remoteInspection || photo.remoteConfirmation) {
    showResult(guideForPhoto(photo.remoteInspection));
    status();
    return;
  }

  const request = new AbortController();
  lockQuery(request, "识别按键中…");
  status("正在本机读取照片上的按键文字并匹配说明书，首次加载可能需要一些时间。");
  try {
    const inspection = await window.shiweiRemoteGuide.inspect(photo.remoteData || photo.data, request.signal);
    if (request.signal.aborted || currentPhoto !== photo) return;
    photo.remoteInspection = inspection;
    showResult(guideForPhoto(inspection));
    status();
  } catch (error) {
    if (!request.signal.aborted && currentPhoto === photo) {
      console.warn("Remote panel OCR:", error);
      showResult(guideForPhoto({ failed: true }));
      status();
    }
  } finally {
    if (pendingQuery === request) {
      pendingQuery = null;
      unlockQuery();
    }
  }
}

function renderRemotePanelChoices(result) {
  const panel = get("remote-panel-check");
  const options = get("remote-panel-options");
  const toggle = get("remote-panel-toggle");
  panel.hidden = !result.panelChoices || activeRoute !== "remote" || !currentPhoto;
  if (panel.hidden) return;
  const photo = currentPhoto;
  const originalQuestion = question.value.trim();
  options.hidden = result.status !== "need_photo";
  toggle.textContent = options.hidden ? "更正面板布局" : "收起面板布局";
  toggle.setAttribute("aria-expanded", String(!options.hidden));
  const choices = result.panelConfirmed ? [{ id: "", label: "重新自动匹配照片" }, ...result.panelChoices] : result.panelChoices;
  get("remote-panel-choices").replaceChildren(...choices.map(choice => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary-button";
    button.textContent = choice.label;
    button.dataset.layout = choice.id;
    if (photo.remoteConfirmation === choice.id) button.setAttribute("aria-pressed", "true");
    button.addEventListener("click", () => {
      if (ask.disabled || activeRoute !== "remote" || photo !== currentPhoto) return;
      photo.remoteConfirmation = choice.id;
      const text = question.value.trim() || originalQuestion;
      question.value = text;
      refreshSubmit();
      void showOperation(text, text === originalQuestion ? result.topic : undefined);
    });
    return button;
  }));
}

get("remote-panel-toggle").addEventListener("click", () => {
  const options = get("remote-panel-options");
  options.hidden = !options.hidden;
  get("remote-panel-toggle").setAttribute("aria-expanded", String(!options.hidden));
  get("remote-panel-toggle").textContent = options.hidden ? "更正面板布局" : "收起面板布局";
});
get("remote-panel-replace").addEventListener("click", () => fileInput.click());

function renderOperationChoices(id, choices = []) {
  const group = get(id);
  group.replaceChildren(...choices.map(choice => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = choice.question;
    button.addEventListener("click", () => {
      if (ask.disabled) return;
      question.value = choice.question;
      refreshSubmit();
      void showOperation(choice.question, choice.id);
    });
    return button;
  }));
  group.hidden = choices.length === 0;
}

async function selectImage(file, kind = "device") {
  if (!file || pendingQuery) return;
  if (!file.type.startsWith("image/") || file.size > 16 * 1024 * 1024) {
    status("请选择 16 MB 以内的图片，例如 JPG、PNG 或 WebP。", true);
    return;
  }
  const revision = ++imageRevisions[kind];
  loadingImages.add(kind);
  refreshSubmit();
  try {
    const bitmap = await createImageBitmap(file);
    try {
      if (revision !== imageRevisions[kind]) return;
      const scale = Math.min(1, 1440 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d", { alpha: false });
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/jpeg", .86);
      if (kind === "context") {
        contextPhoto = data;
        get("context-name").textContent = file.name;
        get("remove-context").hidden = false;
        showEmpty();
        status("已添加参考照片。");
      } else {
        const previousSample = guide?.entries[currentPhoto?.sample];
        if (previousSample?.question === question.value) question.value = "";
        if (currentPhoto) clearContext();
        const photo = { data, file };
        if (activeRoute !== "custom") {
          // Keep a sharper copy for reading small panel lettering. The existing
          // preview and cloud/detection upload retain their original size limit.
          const ocrScale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
          canvas.width = Math.max(1, Math.round(bitmap.width * ocrScale));
          canvas.height = Math.max(1, Math.round(bitmap.height * ocrScale));
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          photo.remoteData = canvas.toDataURL("image/jpeg", .96);
        }
        photoChanged(photo);
        if (activeRoute === "auto") status("已上传照片，点击「开始智能识别」。也可以先输入你想完成的操作。");
        else if (activeRoute === "remote" && engine !== "cloud") status("已上传遥控器照片。输入操作问题即可识别照片按键并匹配说明书。");
        else if (engine === "demo") offerPhotoModels("已上传设备照片。可选择在线识别或自训模型。");
        else if (engine === "yolo" && modelFor()) status("当前使用「" + modelFor().name + "」。点击「开始识别」检测照片。");
        else status();
      }
    } finally {
      bitmap.close();
    }
    return true;
  } catch {
    if (revision === imageRevisions[kind]) status("图片无法读取，请换一张 JPG 或 PNG 图片。", true);
  } finally {
    if (revision === imageRevisions[kind]) {
      loadingImages.delete(kind);
      refreshSubmit();
    }
  }
}

function clearAudio() {
  currentAudio = null;
  sendRecording.checked = false;
  get("send-recording-option").hidden = true;
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = "";
  get("audio-preview").removeAttribute("src");
  get("audio-preview").load();
  get("voice-preview").hidden = true;
}

function micUi(isOn, isProcessing = false) {
  voice.classList.toggle("recording", isOn && !isProcessing);
  get("voice-label").textContent = isProcessing ? (startingMic ? "打开麦克风…" : "正在转写…")
    : (isOn ? "停止录音" : "语音转文字");
  voice.disabled = isProcessing || Boolean(pendingQuery);
  get("audio-file-button").disabled = isOn || Boolean(pendingQuery);
  get("remove-audio").disabled = isOn || Boolean(pendingQuery);
  sendRecording.disabled = isOn || Boolean(pendingQuery);
  get("settings-button").disabled = isOn || Boolean(pendingQuery);
  refreshSubmit(isOn);
}

async function readRecording(recordedBlob) {
  const decoding = new AudioContext();
  try {
    const decoded = await decoding.decodeAudioData(await recordedBlob.arrayBuffer());
    if (decoded.duration < .1 || decoded.duration > 15.5) {
      throw new RangeError("请选择长度在 0.1 到 15 秒之间的录音。");
    }
    const frequency = 16000;
    const frames = Math.ceil(Math.min(15, decoded.duration) * frequency);
    const converter = new OfflineAudioContext(1, frames, frequency);
    const source = converter.createBufferSource();
    source.buffer = decoded;
    source.connect(converter.destination);
    source.start();
    const samples = (await converter.startRendering()).getChannelData(0);
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const header = new DataView(buffer);
    const fourCC = (offset, tag) => [...tag].forEach((char, i) => header.setUint8(offset + i, char.charCodeAt(0)));
    fourCC(0, "RIFF");
    header.setUint32(4, buffer.byteLength - 8, true);
    fourCC(8, "WAVE");
    fourCC(12, "fmt ");
    header.setUint32(16, 16, true);
    header.setUint16(20, 1, true);
    header.setUint16(22, 1, true);
    header.setUint32(24, frequency, true);
    header.setUint32(28, frequency * 2, true);
    header.setUint16(32, 2, true);
    header.setUint16(34, 16, true);
    fourCC(36, "data");
    header.setUint32(40, samples.length * 2, true);
    samples.forEach((sample, i) => {
      const bounded = Math.max(-1, Math.min(1, sample));
      header.setInt16(44 + i * 2, bounded * (bounded < 0 ? 32768 : 32767), true);
    });
    return { samples, wave: new Blob([buffer], { type: "audio/wav" }) };
  } finally {
    await decoding.close();
  }
}

async function prepareAudio(blob, isCurrent) {
  status("正在本机转写普通话…");
  const { samples, wave } = await readRecording(blob);
  if (!isCurrent()) return;
  const data = await blobAsData(wave);
  if (!isCurrent()) return;
  clearAudio();
  currentAudio = data;
  audioUrl = URL.createObjectURL(wave);
  get("audio-preview").src = audioUrl;
  get("voice-preview").hidden = false;
  get("send-recording-option").hidden = activeRoute === "auto" || engine !== "cloud";
  try {
    const transcript = await window.shiweiSpeech.recognize(samples, isCurrent);
    if (!isCurrent()) return;
    if (!transcript) {
      status("没有识别到清晰的语音。可以试听、重录，或直接输入文字。", true);
      return;
    }
    const draft = question.value.trim();
    const sampleQuestion = guide?.entries[currentPhoto?.sample]?.question;
    const prefix = draft && draft !== sampleQuestion ? draft + "\n" : "";
    if (prefix.length >= question.maxLength) {
      status("文字框已满，请删减后再转写。", true);
      return;
    }
    question.value = (prefix + transcript).slice(0, question.maxLength);
    if (activeRoute === "auto") status("语音已转成文字。上传设备照片并确认类别后，即可继续查询这项操作。");
    else if (engine === "cloud") status("语音已转成文字，可以修改后提问。");
    else offerCloud("语音已转成文字，可以编辑，或结合设备照片继续提问。");
  } catch {
    if (isCurrent()) status("本机语音转写失败。可以试听录音，或直接输入文字。", true);
  }
}

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    status("当前浏览器无法直接录音。可以点击「上传录音」，或在 Edge、Chrome 中打开体验版。", true);
    return;
  }
  const revision = ++micRevision;
  startingMic = true;
  get("reset").disabled = true;
  micUi(true, true);
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (revision !== micRevision) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    const session = { recorder, stream, timer: null, discard: false };
    recorder.onerror = () => {
      if (recording !== session) return;
      clearTimeout(session.timer);
      stream.getTracks().forEach((track) => track.stop());
      recording = null;
      micUi(false);
      status("录音没有完成，请再试一次。", true);
    };
    recorder.onstop = async () => {
      clearTimeout(session.timer);
      stream.getTracks().forEach((track) => track.stop());
      if (session.discard || recording !== session) return;
      micUi(true, true);
      try {
        await prepareAudio(new Blob(chunks, { type: recorder.mimeType }),
          () => !session.discard && recording === session);
      } catch (error) {
        if (recording === session) {
          status(error instanceof RangeError ? error.message : "这段录音无法使用，请再录一次。", true);
        }
      } finally {
        if (recording === session) {
          recording = null;
          micUi(false);
        }
      }
    };
    recorder.start();
    recording = session;
    session.timer = setTimeout(() => {
      if (recorder.state === "recording") recorder.stop();
    }, 15000);
    micUi(true);
    status("正在录音，最长 15 秒。说完点「停止录音」。");
  } catch (error) {
    stream?.getTracks().forEach((track) => track.stop());
    if (revision !== micRevision) return;
    micUi(false);
    status(error.name === "NotAllowedError" ? "麦克风权限尚未开启。可以允许麦克风，或点击「上传录音」。"
      : "无法打开麦克风，请检查录音设备，或点击「上传录音」。", true);
  } finally {
    if (revision === micRevision) {
      startingMic = false;
      get("reset").disabled = false;
      refreshSubmit();
    }
  }
}

voice.addEventListener("click", () => {
  if (recording?.recorder.state === "recording") {
    recording.recorder.stop();
  } else if (!pendingQuery && !audioImport && !recording && !startingMic) {
    void startRecording();
  }
});

get("audio-file-button").addEventListener("click", () => audioInput.click());
audioInput.addEventListener("change", async () => {
  const file = audioInput.files[0];
  audioInput.value = "";
  if (!file || recording || startingMic || audioImport || pendingQuery) return;
  if (file.size > 16 * 1024 * 1024) return status("请选择 16 MB 以内、最长 15 秒的录音。", true);
  const importing = {};
  audioImport = importing;
  micUi(true, true);
  try {
    await prepareAudio(file, () => audioImport === importing);
  } catch (error) {
    if (audioImport === importing) {
      status(error instanceof RangeError ? error.message : "无法读取录音，请试试 WAV 或 MP3 文件。", true);
    }
  } finally {
    if (audioImport === importing) {
      audioImport = null;
      micUi(false);
    }
  }
});

function demoAnswer(typed) {
  const entry = guide.entries[currentPhoto.sample];
  return {
    status: "recognized",
    category: entry.category,
    brand: entry.brand,
    title: typed === entry.question ? entry.label : entry.category,
    description: entry.description,
    clues: entry.clues,
    steps: entry.steps,
    reference: { label: entry.sourceLabel, url: entry.sourceUrl, note: "示意图配套的厂商资料。" },
  };
}

function normalizeDirectResult(result, payload) {
  const safeText = (value, limit) => typeof value === "string"
    ? value.replace(/https?:\/\/\S+/g, "").trim().slice(0, limit) : "";
  const safeList = (value, count, limit) => Array.isArray(value)
    ? value.slice(0, count).map((item) => safeText(item, limit)).filter(Boolean) : [];
  const state = result.status;
  const category = state === "no_device" ? "" : safeText(result.category, 45);
  const brand = state === "no_device" ? "" : safeText(result.brand, 45);
  if (!["recognized", "need_photo", "no_device"].includes(state) || (state === "recognized" && !category)) {
    throw new Error("模型未返回可读取的识别结果，请重试。");
  }
  const guideId = safeText(result.guide_id, 50);
  const entry = Object.hasOwn(guide.entries, guideId) ? guide.entries[guideId] : null;
  const note = safeText(result.source_note, 280);
  let reference = { type: "general", note: "模型给出的通用说明，需结合对应型号的资料确认。" };
  if (state === "recognized" && result.source_type === "guide" && entry &&
      entry.category === category && entry.brand.toLowerCase() === brand.toLowerCase()) {
    reference = { type: "guide", label: entry.sourceLabel, url: entry.sourceUrl,
      note: "厂商公开参考。具体操作请核对设备型号。" };
  } else if (state !== "no_device" && result.source_type === "manual" && payload.context_image && note) {
    reference = { type: "manual", note };
  } else if (state !== "recognized" || result.source_type === "image") {
    reference = { type: "image", note: "由照片中可见的内容判断。" };
  }
  return {
    status: state,
    category,
    brand,
    model: state === "no_device" ? "" : safeText(result.model, 90),
    title: safeText(result.title, 80) || category ||
      (state === "need_photo" ? "请补拍设备照片" : "照片中未发现设备"),
    description: safeText(result.description, 650) || (state === "recognized"
      ? "请结合设备上的文字与标记核对。" : "请上传包含设备外观、面板或铭牌的清晰照片。"),
    clues: safeList(result.clues, 4, 140),
    steps: safeList(result.steps, 3, 220),
    heard: payload.audio ? safeText(result.heard, 200) : "",
    reference,
  };
}

async function askDirect(payload, signal) {
  const host = payload.workspaceId ? payload.workspaceId + ".cn-beijing.maas.aliyuncs.com" : "dashscope.aliyuncs.com";
  const parts = [
    { type: "text", text: JSON.stringify({
      typed_question: payload.question || "请识别照片里的设备。",
      route_hint: payload.device_route === "custom" ? payload.custom_device : guide.routes[payload.device_route]?.label || "",
      has_context_photo: Boolean(payload.context_image),
      reference_entries: directModel.references,
    }) },
    { type: "image_url", image_url: { url: payload.image } },
  ];
  if (payload.context_image) parts.push({ type: "image_url", image_url: { url: payload.context_image } });
  if (payload.audio) parts.push({
    type: "input_audio",
    input_audio: { data: payload.audio.replace(/^data:audio\/wav;base64,/, "data:;base64,"), format: "wav" },
  });
  const response = await fetch("https://" + host + "/compatible-mode/v1/chat/completions", {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + payload.apiKey },
    signal,
    body: JSON.stringify({
      ...directModel.options,
      messages: [{ role: "system", content: directModel.prompt }, { role: "user", content: parts }],
    }),
  });
  if (!response.ok) {
    if ([401, 403].includes(response.status)) {
      throw new Error("百炼拒绝了请求。请核对 API Key 的地域、业务空间和模型权限。");
    }
    if (response.status === 429) throw new Error("百炼暂时限制了请求，请稍后重试并检查账户额度。");
    if (response.status === 404) throw new Error("未找到百炼接入点或模型，请检查业务空间 ID 和模型权限。");
    throw new Error("百炼查询失败（HTTP " + response.status + "），请检查模型设置或稍后重试。");
  }
  try {
    const envelope = await response.json();
    const content = envelope.choices[0].message.content.trim();
    const fence = String.fromCharCode(96).repeat(3);
    const jsonText = content.startsWith(fence) && content.endsWith(fence)
      ? content.slice(content.indexOf("\n") + 1, -3).trim() : content;
    return normalizeDirectResult(JSON.parse(jsonText), payload);
  } catch {
    throw new Error("模型未返回可读取的识别结果，请重试。");
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!activeRoute || pendingQuery || recording || startingMic || audioImport || loadingImages.size) return;
  if (!guide) return status("正在读取资料，请稍后再试。", true);
  if (activeRoute === "auto") {
    await runAutoRecognition();
    return;
  }
  const photoOnly = event.submitter === identifyPhoto;
  const typed = photoOnly ? "" : question.value.trim();
  if (!photoOnly && isOperationQuestion(typed)) {
    await showOperation(typed);
    return;
  }
  if (!currentPhoto) return status("请先上传图片，或选择一张示例图。", true);
  const photo = currentPhoto;
  const route = activeRoute;
  const panelRequested = route === "printer" && photoForPanel === photo;
  photoForPanel = null;
  const localModel = panelRequested ? deviceModels["printer-panel"]
    : photo.modelExample ? deviceModels[route] : modelFor();
  const categoryUncertain = reviewedPhoto === photo;
  reviewedPhoto = null;
  const categoryModel = !photo.sample && !photo.modelExample && localModel === deviceModels[route]
    ? deviceModels["device-check"] : null;
  if (engine === "yolo" && !localModel) {
    status("请在「模型设置」导入当前设备的 ONNX 模型。", true);
    get("set-up-yolo").hidden = false;
    return;
  }
  showEmpty();
  if (engine === "demo") {
    if (!currentPhoto.sample) return offerPhotoModels("请选择在线识别或自训模型来分析照片。");
    showResult(demoAnswer(typed));
    status();
    return;
  }

  const request = new AbortController();
  const timeout = setTimeout(() => request.abort("timeout"), 50000);
  lockQuery(request, "识别中…");
  status(engine === "yolo" ? (categoryModel && !categoryUncertain ? "正在核对照片里的设备类别。" : "正在用自训模型检测设备。")
    : "正在查看图片、问题与设备资料。");
  try {
    if (engine === "yolo") {
      if (categoryModel && !categoryUncertain) {
        photo.categoryGuess ??= await window.shiweiYolo.identifyCategory(categoryModel, photo.data);
        if (request.signal.aborted) return;
        const guess = photo.categoryGuess;
        if (guess.documentScore >= .48 || guess.route !== route || guess.score < .55 || guess.lead < .16) {
          showDeviceReview(photo, route, guess);
          status();
          return;
        }
        status("设备类别已核对，正在检测照片。");
      }
      const threshold = photo.modelExample || panelRequested ? localModel.threshold : thresholdFor(route);
      const detections = await window.shiweiYolo.detect(localModel, photo.data, Number(threshold), request.signal);
      if (detections && !request.signal.aborted) {
        showYoloResult(detections, localModel, categoryUncertain);
        status();
      }
      return;
    }
    const payload = { image: currentPhoto.data, context_image: contextPhoto, audio: !photoOnly && sendRecording.checked ? currentAudio : null,
      question: typed, device_route: activeRoute, custom_device: customDevice.value.trim(), apiKey, workspaceId };
    let result;
    if (standalone) {
      result = await askDirect(payload, request.signal);
    } else {
      const response = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: request.signal,
        body: JSON.stringify(payload),
      });
      result = await response.json();
      if (!response.ok) throw new Error(result.error || "查询遇到问题，请重试。");
    }
    if (request.signal.aborted) return;
    showResult(result);
    status();
  } catch (error) {
    if (request.signal.reason === "timeout") {
      status(engine === "yolo" ? "本机检测超时，可换一张照片重试。" : "识别超时，请检查网络后重试。", true);
    } else if (!request.signal.aborted) {
      const connectionError = standalone ? "连不上百炼。请检查网络及模型设置，也可以用 Edge 或 Chrome 打开体验版。"
        : "无法连接本机程序，请确认启动窗口仍然打开。";
      status(engine === "yolo" ? "模型检测失败，请换图重试，或重新导入 ONNX 模型。"
        : (error instanceof TypeError ? connectionError : error.message), true);
    }
  } finally {
    clearTimeout(timeout);
    if (pendingQuery === request) {
      pendingQuery = null;
      unlockQuery();
    }
  }
});

get("device-review-switch").addEventListener("click", () => {
  if (pendingQuery || !deviceReview?.suggestedRoute) return;
  photoForRoute = { route: deviceReview.suggestedRoute, photo: deviceReview.photo };
  location.hash = photoForRoute.route;
});

get("device-review-continue").addEventListener("click", () => {
  if (pendingQuery || !deviceReview?.canContinue) return;
  reviewedPhoto = deviceReview.photo;
  form.requestSubmit(identifyPhoto);
});
get("device-review-ocr").addEventListener("click", () => {
  if (pendingQuery || !deviceReview?.photo) return;
  photoForRoute = { route: "ocr", photo: deviceReview.photo };
  location.hash = "ocr";
});
get("device-review-replace").addEventListener("click", () => fileInput.click());
get("printer-recheck-panel").addEventListener("click", () => {
  if (pendingQuery || !currentPhoto || !deviceModels["printer-panel"]) return;
  photoForPanel = currentPhoto;
  form.requestSubmit(identifyPhoto);
});

function lockQuery(request, action) {
  pendingQuery = request;
  micUi(false);
  fileInput.disabled = true;
  get("context-button").disabled = true;
  get("remove-context").disabled = true;
  get("remove-audio").disabled = true;
  question.disabled = true;
  customDevice.disabled = true;
  sampleButtons.forEach(button => { button.disabled = true; });
  get("model-example-button").disabled = true;
  ask.textContent = action;
}

function unlockQuery() {
  fileInput.disabled = false;
  get("context-button").disabled = false;
  get("remove-context").disabled = false;
  get("remove-audio").disabled = false;
  question.disabled = false;
  customDevice.disabled = false;
  sampleButtons.forEach((button) => { button.disabled = false; });
  get("model-example-button").disabled = false;
  micUi(false);
}

function resetForm() {
  imageRevisions.device += 1;
  loadingImages.delete("device");
  clearContext();
  pendingQuery?.abort();
  pendingQuery = null;
  audioImport = null;
  reaskWithContext = false;
  micRevision += 1;
  startingMic = false;
  get("reset").disabled = false;
  if (recording) {
    recording.discard = true;
    clearTimeout(recording.timer);
    if (recording.recorder.state === "recording") recording.recorder.stop();
    recording.stream.getTracks().forEach((track) => track.stop());
    recording = null;
  }
  unlockQuery();
  fileInput.value = "";
  question.value = "";
  customDevice.value = "";
  upload.classList.remove("dragging");
  clearAudio();
  photoChanged(null);
  status();
}

get("reset").addEventListener("click", resetForm);

get("remove-audio").addEventListener("click", () => {
  clearAudio();
  if (activeRoute !== "auto" && engine === "demo" && currentPhoto && !currentPhoto.sample) {
    offerPhotoModels("已上传设备照片。可选择在线识别或自训模型。");
  } else {
    status();
  }
});
upload.addEventListener("click", (event) => {
  if (event.target !== fileInput) fileInput.click();
});
fileInput.addEventListener("change", () => {
  void selectImage(fileInput.files[0]);
  fileInput.value = "";
});
get("context-button").addEventListener("click", () => {
  reaskWithContext = false;
  contextInput.click();
});
get("result-photo").addEventListener("click", () => {
  reaskWithContext = true;
  contextInput.click();
});
contextInput.addEventListener("cancel", () => { reaskWithContext = false; });
contextInput.addEventListener("change", async () => {
  const file = contextInput.files[0];
  const reask = reaskWithContext;
  reaskWithContext = false;
  contextInput.value = "";
  if (await selectImage(file, "context") && reask && engine === "cloud") form.requestSubmit();
});
get("remove-context").addEventListener("click", () => {
  clearContext();
  refreshSubmit();
  showEmpty();
  status();
});
for (const eventName of ["dragenter", "dragover", "dragleave", "drop"]) {
  upload.addEventListener(eventName, (event) => {
    event.preventDefault();
    const dragging = eventName === "dragenter" || eventName === "dragover";
    upload.classList.toggle("dragging", dragging && !pendingQuery);
    if (eventName === "drop") void selectImage(event.dataTransfer.files[0]);
  });
}
function addSamples() {
  for (const [sample, entry] of Object.entries(guide.entries)) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.sample = sample;
    button.setAttribute("aria-pressed", "false");
    const thumbnail = document.createElement("canvas");
    thumbnail.width = 48;
    thumbnail.height = 34;
    thumbnail.setAttribute("aria-hidden", "true");
    const title = { cool: "遥控器 · 雪花", dry: "遥控器 · 水滴" }[sample] || entry.category;
    button.append(thumbnail, title);
    get("examples").append(button);
    sampleButtons.push(button);
    const art = drawSample(sample);
    samples.set(sample, art.toDataURL("image/jpeg", .94));
    const thumb = thumbnail.getContext("2d");
    if (sample === "cool" || sample === "dry") {
      thumb.drawImage(art, 204, 57, 306, 217, 0, 0, thumbnail.width, thumbnail.height);
    } else {
      thumb.drawImage(art, 0, 0, thumbnail.width, thumbnail.height);
    }
    button.addEventListener("click", () => {
      const previousSample = guide.entries[currentPhoto?.sample];
      imageRevisions.device += 1;
      loadingImages.delete("device");
      clearContext();
      photoChanged({ data: samples.get(sample), sample });
      if ((!question.value.trim() || previousSample?.question === question.value) && !currentAudio) {
        question.value = entry.question;
      }
      refreshSubmit();
      status("已载入示意图，点击「" + ask.textContent + "」查看结果。");
    });
  }
}

let homeExampleRequested = false;

function renderDeviceMenu() {
  const routerExample = deviceModels.router?.example;
  if (routerExample) {
    get("home-example-photo").src = routerExample.data;
    get("home-example").hidden = false;
  }
  for (const [id, device] of Object.entries(guide.routes)) {
    const card = document.createElement("a");
    card.className = "device-tile";
    card.href = "#" + id;
    card.dataset.device = id;
    const art = document.createElement("div");
    art.className = "device-art";
    const imgUrl = samples.get(device.samples[0]);
    if (imgUrl) {
      const img = document.createElement("img");
      img.src = imgUrl;
      img.alt = "";
      art.append(img);
    } else {
      art.classList.add("custom-art");
      art.setAttribute("aria-hidden", "true");
      const plus = document.createElement("span");
      plus.textContent = "+";
      art.append(plus);
    }
    const copy = document.createElement("div");
    copy.className = "device-tile-copy";
    const title = document.createElement("strong");
    title.textContent = device.label;
    const hint = document.createElement("span");
    hint.textContent = deviceModels[id] ? deviceModels[id].hint : device.hint;
    copy.append(title, hint);
    card.append(art, copy);
    get("device-menu").append(card);
  }
}

function showRoute(focusHeading = false) {
  if (!guide) return;
  const hash = location.hash.slice(1);
  const route = ["training", "ocr", "auto"].includes(hash) || Object.hasOwn(guide.routes, hash) ? hash : "";
  const incoming = photoForRoute?.route === route ? photoForRoute : null;
  photoForRoute = null;
  if (route !== activeRoute && activeRoute) {
    if (activeRoute === "ocr") window.shiweiImageOCR.reset();
    else resetForm();
  }
  activeRoute = route;
  renderModeLabel();
  const automatic = route === "auto";
  const device = automatic ? autoDevice : guide.routes[route];
  const training = route === "training";
  const ocr = route === "ocr";
  get("device-home").hidden = Boolean(device) || training || ocr;
  get("recognition-view").hidden = !device;
  get("training-view").hidden = !training;
  get("ocr-view").hidden = !ocr;
  get("settings-button").hidden = ocr || automatic;
  document.title = training ? "识维 · 制作训练集" : ocr ? "识维 · 图片文字识别"
    : automatic ? "识维 · 智能识别" : device ? "识维 · " + device.label + "识别" : "识维 · AI 设备助手";
  if (device) {
    get("recognition-title").textContent = automatic ? device.label : device.label + "识别";
    get("route-instruction").textContent = device.instruction;
    get("input-subtitle").textContent = automatic ? "五类设备 · 文档检测" : device.label;
    get("printer-guide-start").hidden = route !== "printer";
    get("photo-hint").textContent = automatic ? "拍下完整设备，或上传图片与截图" : "支持 JPG、PNG 或 WebP 图片";
    get("context-field").hidden = automatic || engine !== "cloud";
    get("send-recording-option").hidden = automatic || engine !== "cloud" || !currentAudio;
    updateQuestionField(device);
    renderOperationChoices("operation-choices", automatic ? [] : window.shiweiOperations.list(route));
    get("custom-device-field").hidden = route !== "custom";
    get("examples").hidden = !device.samples.length;
    get("empty-hint").textContent = automatic ? "上传照片，查看类别建议和下一步操作。"
      : device.samples.length
      ? "上传设备照片，或先试一下这类设备的示例。"
      : "上传要识别的设备照片。实拍识别可在「模型设置」启用。";
    for (const button of sampleButtons) button.hidden = !device.samples.includes(button.dataset.sample);
    const example = deviceModels[automatic ? autoExampleRoute : route]?.example;
    get("model-example").hidden = !example;
    get("model-example-button").textContent = automatic ? "试用遥控器实拍图" : "试识别实拍照片";
    if (example) {
      const credit = get("model-example-credit");
      credit.href = example.source;
      credit.title = example.author || "原图与许可";
    }
  }
  refreshSubmit();
  if (focusHeading) {
    window.scrollTo(0, 0);
    get(training ? "training-title" : ocr ? "ocr-title" : device ? "recognition-title" : "home-title").focus({ preventScroll: true });
  }
  if (homeExampleRequested) {
    homeExampleRequested = false;
    if (route === "router") runModelExample();
  }
  if (incoming) {
    if (ocr) {
      window.shiweiImageOCR.loadDevicePhoto(incoming.photo);
    } else if (training) {
      window.shiweiTraining.loadRecognitionPhoto(incoming.photo.file, incoming.trainingTarget);
    } else if (route === "custom" && !modelFor(route)) {
      photoChanged(incoming.photo);
      question.value = incoming.question || "";
      refreshSubmit();
      offerPhotoModels("已保留照片与问题。可以导入自定义模型，或设置在线识别。");
    } else {
      applyEngine("yolo");
      photoChanged(incoming.photo);
      question.value = incoming.question || "";
      refreshSubmit();
      if (incoming.reviewed) reviewedPhoto = incoming.photo;
      const cached = incoming.photo.autoDetection;
      if (incoming.question && isOperationQuestion(question.value.trim())) {
        form.requestSubmit(ask);
      } else if (!incoming.reviewed && cached?.route === route && cached.detections &&
          cached.model === modelFor(route) && cached.threshold === Number(thresholdFor(route))) {
        showYoloResult(cached.detections, cached.model);
        status("已载入智能识别结果，可以继续用文字或语音查询操作。");
      } else {
        form.requestSubmit(identifyPhoto);
      }
    }
  }
}

window.addEventListener("hashchange", () => showRoute(true));

get("home-example-button").addEventListener("click", () => {
  homeExampleRequested = true;
  location.hash = "router";
});

function runModelExample() {
  if (pendingQuery || recording || startingMic || audioImport || loadingImages.size) return;
  const automatic = activeRoute === "auto";
  const model = deviceModels[automatic ? autoExampleRoute : activeRoute];
  if (!model?.example) return;
  if (!automatic) applyEngine("yolo");
  photoChanged({ data: model.example.data, modelExample: !automatic });
  form.requestSubmit(identifyPhoto);
}

get("model-example-button").addEventListener("click", runModelExample);

function applyEngine(mode) {
  if (mode !== "cloud") clearContext();
  if (mode !== "cloud") sendRecording.checked = false;
  engine = mode;
  get("send-recording-option").hidden = mode !== "cloud" || !currentAudio;
  updateQuestionField(guide?.routes[activeRoute]);
  get("context-field").hidden = mode !== "cloud";
  renderModeLabel();
  refreshSubmit();
}

function updateQuestionField(device) {
  if (!device) return;
  if (activeRoute === "auto") {
    get("question-label").textContent = "想完成的操作";
    get("question-note").textContent = "选填 · 支持语音";
    question.placeholder = "例如：" + autoDevice.question;
    return;
  }
  const custom = activeRoute === "custom";
  get("question-label").textContent = custom && engine === "yolo" ? "语音转写" : "你的问题";
  get("question-note").textContent = custom ? "选填" : activeRoute === "remote" ? "可结合实拍按键查询" : "操作问题可直接问";
  const firstQuestion = window.shiweiOperations.list(activeRoute)[0]?.question;
  question.placeholder = "例如：" + (firstQuestion || device.question);
}
function renderModeLabel() {
  get("mode-label").textContent = activeRoute === "training" ? "训练集标注"
    : activeRoute === "ocr" ? "本地 OCR"
    : activeRoute === "auto" ? "本地智能识别"
    : { demo: "本地示例", cloud: "通义千问", yolo: "自训模型" }[engine];
}

function syncSettings() {
  const choice = settingsForm.elements.engine.value;
  get("cloud-fields").hidden = choice !== "cloud";
  get("yolo-fields").hidden = choice !== "yolo";
  const model = modelFor();
  get("yolo-current").textContent = model ? "将使用 · " + model.name
    : activeRoute === "custom" ? "请导入这一设备的模型。可先填写自定义设备名称。"
      : "进入设备页面后，识维会加载对应的内置模型。";
  get("restore-device-model").hidden = !modelOverrides.has(activeRoute) || !deviceModels[activeRoute];
}

function openSettings(choice = engine) {
  if (settings.open || startingMic || recording || audioImport || pendingQuery) return;
  settingsForm.elements.engine.value = choice;
  detectionThreshold.value = thresholds.get(activeRoute) || "";
  get("api-key").value = apiKey;
  get("workspace-id").value = workspaceId;
  status("", false, get("settings-status"));
  syncSettings();
  settings.showModal();
}

get("settings-button").addEventListener("click", () => openSettings());
get("set-up-cloud").addEventListener("click", () => openSettings("cloud"));
get("set-up-yolo").addEventListener("click", () => openSettings("yolo"));
get("close-settings").addEventListener("click", () => settings.close());
get("restore-device-model").addEventListener("click", () => {
  modelOverrides.delete(activeRoute);
  thresholds.delete(activeRoute);
  get("yolo-file").value = "";
  detectionThreshold.value = "";
  syncSettings();
  showEmpty();
});
get("yolo-training-link").addEventListener("click", () => { if (!importingModel) settings.close(); });
settings.addEventListener("close", () => {
  get("api-key").value = "";
  get("yolo-file").value = "";
});
settings.addEventListener("cancel", event => { if (importingModel) event.preventDefault(); });
settingsForm.addEventListener("change", syncSettings);
settingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (importingModel) return;
  const choice = settingsForm.elements.engine.value;
  const key = get("api-key").value.trim();
  const workspace = get("workspace-id").value.trim().toLowerCase();
  if (choice === "cloud" && ((!key && !serverHasKey) || (key && !/^[!-~]{1,300}$/.test(key)))) {
    status("请填写有效的阿里云百炼 API Key。", true, get("settings-status"));
    return;
  }
  if (choice === "cloud" && workspace && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(workspace)) {
    status("业务空间 ID 只能使用英文字母、数字和中间的连字符。", true, get("settings-status"));
    return;
  }
  if (choice === "yolo") {
    const file = get("yolo-file").files[0];
    if (!file && activeRoute !== "" && activeRoute !== "training" && !modelFor()) {
      status("请先选择一个训练好的 .onnx 模型。", true, get("settings-status"));
      return;
    }
    if (file) {
      if (!guide.routes[activeRoute]) {
        status("请先打开要替换模型的设备页，再导入模型。", true, get("settings-status"));
        return;
      }
      const route = activeRoute;
      importingModel = true;
      const controls = ["engine-options", "close-settings", "yolo-file", "save-settings", "restore-device-model"].map(get);
      controls.push(detectionThreshold);
      controls.forEach(control => { control.disabled = true; });
      get("yolo-training-link").hidden = true;
      status("正在加载模型并验证输入和输出。", false, get("settings-status"));
      try {
        const source = { file, name: file.name, label: customDevice.value.trim() || guide.routes[route].label };
        const checked = await window.shiweiYolo.open(source);
        await checked.session.release().catch(() => {});
        modelOverrides.set(route, source);
      } catch (error) {
        status(error.message, true, get("settings-status"));
        return;
      } finally {
        importingModel = false;
        controls.forEach(control => { control.disabled = false; });
        get("yolo-training-link").hidden = false;
      }
    }
  }
  explicitEngine = true;
  if (choice === "yolo" && activeRoute) {
    if (detectionThreshold.value) thresholds.set(activeRoute, detectionThreshold.value);
    else thresholds.delete(activeRoute);
  }
  applyEngine(choice);
  apiKey = choice === "cloud" ? key : "";
  workspaceId = choice === "cloud" ? workspace : "";
  refreshSubmit();
  if (engine === "cloud" && currentPhoto) status("设置已保存。点击「开始识别」提交当前照片和问题。");
  else if (engine === "yolo" && currentPhoto) status("已选择自训模型。点击「开始识别」检测当前照片。");
  else if (engine === "demo" && (currentAudio || (currentPhoto && !currentPhoto.sample))) {
    offerPhotoModels("现在使用本地示例。可选一张示例图，或切换实拍识别模型。");
  } else status();
  showEmpty();
  settings.close();
});

async function initialize() {
  if (standalone) {
    guide = JSON.parse(get("embedded-guide").textContent);
    directModel = JSON.parse(get("embedded-model").textContent);
    deviceModels = JSON.parse(get("embedded-device-models")?.textContent || "{}");
    window.shiweiOperations.initialize(JSON.parse(get("embedded-operations").textContent),
      JSON.parse(get("embedded-operation-model").textContent));
    addSamples();
    renderDeviceMenu();
    showRoute();
    return;
  }
  try {
    const [manualResponse, configResponse, deviceResponse, operationsResponse, questionModelResponse] = await Promise.all([
      fetch("manual.json"), fetch("/api/config"), fetch("device-models.json"), fetch("operations.json"), fetch("operation-model.json"),
    ]);
    if (!manualResponse.ok) throw new Error("manual");
    guide = await manualResponse.json();
    if (deviceResponse.ok) deviceModels = await deviceResponse.json();
    window.shiweiOperations.initialize(await operationsResponse.json(), await questionModelResponse.json());
    addSamples();
    renderDeviceMenu();
    showRoute();
    if (configResponse.ok) {
      serverHasKey = (await configResponse.json()).hasKey === true;
      if (serverHasKey) get("api-key").placeholder = "已检测到环境变量中的密钥";
    }
  } catch {
    status("无法读取程序资料，请用「启动识维.cmd」打开完整版。", true, get("home-status"));
  }
}

void initialize();

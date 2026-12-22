"use strict";

window.shiweiOperations = (() => {
  let catalog;
  let models;
  const unsupported = new Map();
  const panelMessages = {
    printer: [
      { topic: "paper", pattern: /LOADPAPER|OUTOFPAPER|NOPAPER|PAPEREMPTY|缺纸|请装纸|装入纸张/ },
      { topic: "jam", pattern: /PAPERJAM|卡纸/ },
      { topic: "offline", pattern: /^(?:PRINTER)?OFFLINE$|打印机脱机|已脱机/ },
    ],
    washer: [
      { topic: "inlet", pattern: /^(?:ERROR|CODE)?4[CE](?:ERROR)?$|^(?:故障|错误|代码)4[CE]$/ },
    ],
    router: [
      { topic: "wan", pattern: /NOINTERNET|INTERNETDISCONNECTED|未连接互联网|网络未连接|无网络连接/ },
    ],
    monitor: [
      { topic: "signal", pattern: /NOSIGNAL|NOINPUTSIGNAL|CHECKSIGNALCABLE|无信号|检查信号线/ },
    ],
  };

  function initialize(operations, trainedModels) {
    catalog = operations;
    models = trainedModels;
    unsupported.clear();
    for (const [route, pattern] of Object.entries(operations.unsupported)) {
      unsupported.set(route, new RegExp(pattern, "i"));
    }
  }

  function normalize(question) {
    return question.normalize("NFKC").toLowerCase()
      .replace(/\d{3,4}\s*[x×乘*]\s*\d{3,4}/g, "分辨率")
      .replace(/四c/g, "4c").replace(/四e/g, "4e")
      .replace(/[^a-z0-9\u3400-\u9fff]/g, "");
  }

  function isPanelQuestion(route, question) {
    if (!panelMessages[route]) return false;
    const text = normalize(question);
    if (unsupported.get("all")?.test(text) || unsupported.get(route)?.test(text)) return false;
    return /(?:这个|这条|上面|图中|图片|照片|面板|屏幕|显示|提示|报错|错误码|故障码|代码).{0,24}(?:什么意思|啥意思|什么问题|什么原因|怎么办|怎么回事|怎么处理|怎么解决|是什么|含义)/.test(text)
      || /^(?:这是什么|什么意思|啥意思|这个报错|这个代码)/.test(text);
  }

  function panelEvidence(route, lines) {
    const rules = panelMessages[route] || [];
    const matches = new Map();
    const normalizeMessage = text => text.normalize("NFKC").toUpperCase().replace(/[^A-Z0-9\u3400-\u9fff]/g, "");
    const close = (first, second) => {
      const a = first.box, b = second.box;
      const height = Math.max(a[3] - a[1], b[3] - b[1]);
      const sameRow = Math.abs(a[1] + a[3] - b[1] - b[3]) <= height * 1.4;
      const horizontalGap = Math.max(0, b[0] - a[2], a[0] - b[2]);
      const verticalGap = Math.max(0, b[1] - a[3], a[1] - b[3]);
      const commonWidth = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
      return (sameRow && horizontalGap <= .10) || (commonWidth > 0 && verticalGap <= height);
    };
    const consider = evidence => {
      const text = evidence.map(line => normalizeMessage(line.text)).join("");
      const confidence = Math.min(...evidence.map(line => line.confidence));
      for (const rule of rules) {
        if (!rule.pattern.test(text)) continue;
        const previous = matches.get(rule.topic);
        if (!previous || confidence > previous.confidence ||
            (confidence === previous.confidence && evidence.length < previous.lines.length)) {
          matches.set(rule.topic, { topic: rule.topic, lines: evidence, confidence });
        }
      }
    };
    for (const [index, line] of lines.entries()) {
      if (!(line.confidence >= .78)) continue;
      consider([line]);
      const next = lines[index + 1];
      if (next?.confidence >= .78 && close(line, next)) consider([line, next]);
    }
    return [...matches.values()];
  }

  function modelPrediction(model, text) {
    const counts = new Map();
    for (let length = 1; length <= 3; length++) {
      for (let start = 0; start + length <= text.length; start++) {
        const gram = text.slice(start, start + length);
        counts.set(gram, (counts.get(gram) || 0) + 1);
      }
    }
    const totals = Array(model.labels.length).fill(0);
    let squaredLength = 0;
    for (const [gram, count] of counts) {
      const row = model.features[gram];
      if (!row) continue;
      const value = (1 + Math.log(count)) * row[0];
      squaredLength += value ** 2;
      for (let index = 0; index < totals.length; index++) {
        totals[index] += value * row[index + 1];
      }
    }
    if (!squaredLength) return [];
    const length = Math.sqrt(squaredLength);
    return model.labels.map((id, index) => ({ id, score: totals[index] / length + model.bias[index] }))
      .sort((first, second) => second.score - first.score);
  }

  function timerChoice(text) {
    const timing = /定时|倒计时|计时|预约|延时|开关机时间|小时|钟头|分钟(?:之|以)?后|\dh后|timer/.test(text);
    if (!timing) return "";
    if (/取消|作废|撤销|清空|清除|去掉|删掉|不想.{0,10}(?:定时|自动关|自动开)|解除/.test(text)) return "timer_cancel";
    if (/定时开关|预约开关/.test(text)) return "timer";
    const action = text.replace(/关闭状态|关机状态|关着|开机状态|开着|运行状态/g, "");
    const off = /关机|关掉|关闭|停机|自己停|自动关|定时关|timeroff/.test(action);
    const on = /开机|打开|开起来|启动|自动开|定时开|timeron/.test(action);
    if (off && !on) return "timer_off";
    if (on && !off) return "timer_on";
    if (!off && !on && /定时|timer/.test(text)) return "timer";
    return "";
  }

  function predict(route, question) {
    if (!catalog?.topics[route]) return { topic: "unknown", suggestions: [] };
    const text = normalize(question);
    if (unsupported.get("all")?.test(text) || unsupported.get(route)?.test(text)) {
      return { topic: "unknown", suggestions: [] };
    }
    const topics = catalog.topics[route];
    const exact = Object.keys(topics).find(id => normalize(topics[id].question) === text);
    if (exact) return { topic: exact, suggestions: [] };
    if (route === "washer" && /(?:^4[ce]$|(?:三星|洗衣|代码|显示|故障).*4[ce])(?![a-z])/.test(text)) {
      return { topic: "inlet", suggestions: [] };
    }
    const ranked = models?.[route] ? modelPrediction(models[route], text) : [];
    const [top, second] = ranked;
    const model = models?.[route];
    const hasMatch = top && top.id !== "unknown" && top.score >= model.minScore && top.score - second.score >= model.minLead;
    const timer = route === "remote" ? timerChoice(text) : "";
    if (timer && (!hasMatch || top.id.startsWith("timer"))) return { topic: timer, suggestions: [] };
    if (hasMatch) return { topic: top.id, suggestions: [] };
    const suggestions = top?.id !== "unknown" && top?.score >= -.5
      ? ranked.filter(item => item.id !== "unknown" && item.score >= top.score - .2).slice(0, 2).map(item => item.id)
      : [];
    return { topic: "unknown", suggestions };
  }

  const digits = "零一二三四五六七八九";

  function durationNumber(value) {
    const arabic = Number(value);
    if (Number.isFinite(arabic)) return arabic;
    if (value === "两") return 2;
    if (!value.includes("十")) return digits.indexOf(value);
    const [ten, one] = value.split("十");
    return 10 * (ten ? digits.indexOf(ten) : 1) + (one ? digits.indexOf(one) : 0);
  }

  function readDelay(question) {
    const text = question.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
    const number = "(\\d{1,3}(?:\\.\\d+)?|[零一二两三四五六七八九十]{1,3})";
    const hours = text.match(new RegExp(number + "(?:个)?(半)?(?:小时|钟头|h)"));
    if (hours) {
      const count = durationNumber(hours[1]);
      const remainder = text.slice(hours.index + hours[0].length);
      const minutes = remainder.match(new RegExp("^" + number + "(?:分钟|min)"));
      const minuteCount = hours[2] || remainder.startsWith("半") ? 30 : minutes ? durationNumber(minutes[1]) : 0;
      const parts = [];
      if (count > 0) parts.push(count + " 小时");
      if (minuteCount > 0) parts.push(minuteCount + " 分钟");
      if (parts.length) return { text: parts.join(" "), minutes: Math.max(0, count) * 60 + Math.max(0, minuteCount) };
    }
    if (/半(?:个)?(?:小时|钟头)/.test(text)) return { text: "30 分钟", minutes: 30 };
    const minutes = text.match(new RegExp(number + "(?:分钟|min)"));
    const count = minutes ? durationNumber(minutes[1]) : 0;
    return { text: count > 0 ? count + " 分钟" : "你需要的时长", minutes: count > 0 ? count : null };
  }

  function list(route, ids = catalog?.quick[route]) {
    return (ids || []).map(id => ({ id, question: catalog.topics[route][id].question }));
  }

  function answer(route, question, selectedTopic) {
    const { topic, suggestions } = selectedTopic ? { topic: selectedTopic, suggestions: [] } : predict(route, question);
    const entry = catalog?.topics[route]?.[topic];
    if (!entry) {
      return {
        status: "operation_unknown",
        title: "暂未找到对应的操作说明",
        description: suggestions.length ? "可以选一个接近的问题，再查看对应步骤。"
          : "请补充具体操作、报错文字或型号。也可以查看本页的常见操作。",
        questions: list(route, suggestions.length ? suggestions : undefined),
      };
    }
    const delay = topic === "timer_on" || topic === "timer_off" ? readDelay(question).text : "";
    const [label, url] = catalog.sources[entry.source];
    return {
      status: "operation",
      topic,
      title: entry.title,
      description: entry.description,
      steps: entry.steps.map(step => step.replace("{delay}", delay)),
      reference: { label, url, note: entry.scope },
      questions: entry.related ? list(route, entry.related) : [],
    };
  }

  return { initialize, answer, list, predict, readDelay, isPanelQuestion, panelEvidence };
})();

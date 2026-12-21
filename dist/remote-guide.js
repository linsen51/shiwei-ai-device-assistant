"use strict";

window.shiweiRemoteGuide = (() => {
  const { center, normalize } = window.shiweiRemotePanel;
  const rg58Manual = "https://www.midea.com.ua/sites/default/files/downloadables-documents/pdf/rg58b-mission-inv-2017.pdf";
  const rg57Manual = "https://www.midea.com/content/dam/midea-aem/us/air-conditioners/portable-air-conditioners/map10s1cwt/MPF10CR81-E%2010K%20BTU%20PAC%20manual.pdf";
  const rm12Manual = "https://manuals.plus/m/bd8c91f1b2407fdc646220663f4165e88e2e67bc4c905d021c087b13ac81dae0";
  const chineseManual = "https://assets.midea.com/ImageStore/170158/instructions/217e31bbe9917b22a898d08e92fc9317.pdf";

  const profiles = {
    rg58: {
      name: "美的 RG58 / MIS 类圆形 SET 面板",
      choice: "中央圆形 SET，下方 ECO、MODE",
      timerKey: "圆盘中央的 SET 键",
      modeKey: "圆盘下方中间的 MODE 键",
      adjustKey: "圆盘上、下方向键（▲ / ▼）",
      timerSource: ["美的 RG58 遥控器说明书 · 定时操作", rg58Manual + "#page=6"],
      controlSource: ["美的 RG58 遥控器说明书 · 按键与模式", rg58Manual + "#page=3"],
    },
    rg57: {
      name: "美的 RG57H 类双定时键面板",
      choice: "右侧 TIMER ON、TIMER OFF，中间圆形 TEMP",
      modeKey: "左侧第二个写着 MODE 的圆形按键",
      adjustKey: "中间圆形 TEMP 键的上、下方向",
      timerSource: ["美的 EasyCool / RG57H 遥控器说明书 · 定时操作", rg57Manual + "#page=25"],
      controlSource: ["美的 EasyCool / RG57H 遥控器说明书 · 按键功能", rg57Manual + "#page=20"],
    },
    rm12: {
      name: "美的 RM12F1 类独立 Timer 面板",
      choice: "底排 Timer，另有 Display、Swing、Soft wind",
      timerKey: "底部按钮排正中带时钟图标的 Timer 键",
      modeKey: "上方左侧带三横线图标的 Mode 键",
      adjustKey: "上方中间的 ▲ / ▼ 长条按键",
      timerSource: ["美的 RM12F1 操作说明 · 第 5.11 节定时", rm12Manual],
      controlSource: ["美的 RM12F1 操作说明 · 第 3、5.2 节按键及温度", rm12Manual],
    },
    chinese: {
      name: "美的中文定时 / 屏显面板",
      choice: "右下 定时 / 屏显，中间有 调整 键",
      timerKey: "中下部右侧「定时 / 屏显」组合键的左半「定时」",
      modeKey: "左侧第二排写着「模式」的按键",
      adjustKey: "中间写着「调整」的上下三角键",
      timerSource: ["美的 MJZT2CF3(BP)-01 使用说明书 · 定时键", chineseManual + "#page=6"],
      controlSource: ["美的 MJZT2CF3(BP)-01 使用说明书 · 按键功能", chineseManual + "#page=5"],
    },
  };
  const choices = Object.entries(profiles).map(([id, profile]) => ({ id, label: profile.choice })).concat([
    { id: "separate", label: "有独立的 TIMER ON 和 TIMER OFF（或定时开、定时关）" },
    { id: "single", label: "只有一个 TIMER / 定时键，布局与以上不同" },
    { id: "other", label: "其他布局 / 暂不确认" },
  ]);

  const exact = (lines, pattern, minimum = .72) => lines.filter(line => line.confidence >= minimum && pattern.test(normalize(line.text)));
  const first = (lines, pattern, minimum) => exact(lines, pattern, minimum).sort((a, b) => b.confidence - a.confidence)[0];
  const x = line => center(line)[0];
  const y = line => center(line)[1];
  const w = line => line.box[2] - line.box[0];
  const h = line => line.box[3] - line.box[1];
  const nearX = (a, b) => Math.abs(x(a) - x(b)) < Math.max(w(a), w(b)) * 1.65;
  const nearRow = (a, b) => Math.abs(y(a) - y(b)) < Math.max(h(a), h(b)) * 1.6;
  const below = (a, b) => y(a) - y(b) > Math.min(h(a), h(b)) * 1.4;
  const compact = values => Array.from(new Set(values.filter(Boolean)));

  function matchProfile(lines) {
    const englishMode = first(lines, /^MODE$/);
    const logo = first(lines, /^MIDEA$/);
    const eco = first(lines, /^ECO$/);
    const timer = first(lines, /^TIMER$/);
    const display = first(lines, /^DISPLAY$/);
    const swing = englishMode && exact(lines, /^SWING$/).find(line => x(line) > x(englishMode));
    const extra = first(lines, /^(SOFTWIND|VANESEL(?:ECT)?|SELFCLEANING)$/);
    if (timer && englishMode && display && swing && extra && below(timer, englishMode) && below(timer, display) &&
        x(timer) > x(englishMode) && x(timer) > x(display) && x(timer) < x(swing)) {
      return { id: "rm12", anchors: compact([timer, englishMode, display, swing, extra, logo]), timer: [timer], mode: [englishMode], temperature: [] };
    }

    const on = pairedTimer(lines, "on"), off = pairedTimer(lines, "off");
    const temp = first(lines, /^TEMP$/), englishFan = first(lines, /^FAN$/);
    const onPosition = on?.lines[0], offPosition = off?.lines[0];
    if (onPosition && offPosition && temp && englishMode && englishFan &&
        /TIMER/i.test(on.name) && /TIMER/i.test(off.name) && below(offPosition, onPosition) &&
        x(onPosition) > x(temp) && x(offPosition) > x(temp) && x(englishMode) < x(temp) &&
        nearRow(onPosition, englishMode) && nearRow(offPosition, englishFan) && nearX(onPosition, offPosition)) {
      return { id: "rg57", anchors: compact([...on.lines, ...off.lines, temp, englishMode, englishFan]),
        timer: [...on.lines, ...off.lines], timer_on: on.lines, timer_off: off.lines, mode: [englishMode], temperature: [temp] };
    }

    if (englishMode) {
      const set = exact(lines, /^SET$/).find(line => below(englishMode, line) && nearX(line, englishMode));
      if (set) {
        const ecoRow = eco && nearRow(eco, englishMode) && x(eco) < x(englishMode);
        const logoBelow = logo && below(logo, englishMode) && nearX(logo, englishMode);
        const otherTimer = exact(lines, /^(TIMER(?:ON|OFF)?|定时(?:开|关)?)$/).some(line => y(line) > y(set));
        if ((ecoRow || logoBelow) && !otherTimer) {
          return { id: "rg58", anchors: compact([set, englishMode, ecoRow && eco, logoBelow && logo]),
            timer: [set], mode: [englishMode], temperature: [] };
        }
      }
    }

    const mode = first(lines, /^模式$/);
    const adjust = first(lines, /^调整$/);
    const fan = first(lines, /^风速$/);
    if (mode && adjust && fan && x(mode) < x(adjust) && below(fan, mode)) {
      const timing = exact(lines, /^(定时|定时屏显)$/).find(line => below(line, adjust) && x(line) > x(adjust));
      const screen = timing && (normalize(timing.text) === "定时屏显" ? timing
        : exact(lines, /^屏显$/).find(line => nearRow(line, timing) && x(line) > x(timing)));
      if (timing && screen) {
        return { id: "chinese", anchors: compact([mode, adjust, fan, timing, screen]),
          timer: compact([timing, adjust]), mode: [mode], temperature: [adjust] };
      }
    }
    return matchModelLabel(lines);
  }

  function matchModelLabel(lines) {
    const candidates = [
      ["rg58", /^(?:MODEL|型号)?RG58(?:B|E1|E3|E4)BGEF?$/],
      ["rg57", /^(?:MODEL|型号)?RG57H[1-5]?B?BGC?EF?(?:U1)?(?:-M)?$/],
      ["rm12", /^(?:MODEL|型号)?RM12F1$/],
    ].flatMap(([id, pattern]) => {
      const mark = lines.find(line => line.confidence >= .83 && pattern.test(normalize(line.text).replace(/[()]/g, "")));
      return mark ? [{ id, mark }] : [];
    });
    if (candidates.length !== 1) return null;
    const { id, mark } = candidates[0];
    return { id, ...controlEvidence(lines, id), anchors: [mark], modelLabel: mark.text };
  }

  function observedControls(lines) {
    const recognized = line => /^(?:SET|MODE|ECO|MIDEA|TIMER(?:-?(?:ON|OFF|CANCEL))?|(?:ON|OFF)TIMER|T-?(?:ON|OFF)|CANCEL|TEMP(?:[+\-])?|ONOFF|DISPLAY|FAN(?:SPEED)?|SWING|SOFTWIND|定时(?:开机?|关机?|屏显|开关)?|(?:开机?|关机?)定时|预约(?:开|关)|(?:取消定时|定时取消)|确定取消|取消|模式|调整|风速|温度|开关|屏显|左右风|上下风)$/.test(normalize(line.text));
    return lines.filter(line => line.confidence >= .72 && recognized(line));
  }

  // Some designs print TIMER and ON/OFF on separate lines of the same key.
  function pairedTimer(lines, direction) {
    const direct = direction === "on" ? /^(TIMER-?ON|ONTIMER|T-?ON|定时开机?|开机?定时|预约开)$/ : /^(TIMER-?OFF|OFFTIMER|T-?OFF|定时关机?|关机?定时|预约关)$/;
    const label = first(lines, direct);
    if (label) return { name: label.text, lines: [label] };
    const word = direction === "on" ? /^ON$/ : /^OFF$/;
    for (const signal of exact(lines, word)) {
      const timing = exact(lines, /^TIMER$/)
        .filter(line => nearX(line, signal) && Math.abs(y(line) - y(signal)) < Math.max(h(line), h(signal)) * 2)
        .sort((a, b) => Math.abs(y(a) - y(signal)) - Math.abs(y(b) - y(signal)))[0];
      if (timing) return { name: "TIMER " + direction.toUpperCase(), lines: [timing, signal] };
    }
    return null;
  }

  function controlEvidence(lines, id) {
    if (id === "rg58") return { timer: compact([first(lines, /^SET$/)]), mode: compact([first(lines, /^MODE$/)]), temperature: [] };
    if (id === "rm12") return { timer: compact([first(lines, /^TIMER$/)]), mode: compact([first(lines, /^MODE$/)]), temperature: [] };
    if (id === "rg57") {
      const on = pairedTimer(lines, "on")?.lines || [], off = pairedTimer(lines, "off")?.lines || [];
      return { timer: on.concat(off), timer_on: on, timer_off: off,
        mode: compact([first(lines, /^MODE$/)]), temperature: compact([first(lines, /^TEMP$/)]) };
    }
    return { timer: compact([first(lines, /^(定时|定时屏显)$/), first(lines, /^调整$/)]),
      mode: compact([first(lines, /^模式$/)]), temperature: compact([first(lines, /^调整$/)]) };
  }

  function setDelay(question, profile, adjust) {
    const delay = window.shiweiOperations.readDelay(question);
    if (delay.minutes === null) return "用" + adjust + "设置所需的延时时长。";
    if ((profile === "rg58" || profile === "rg57") && (delay.minutes > 1440 || delay.minutes < 30 ||
        (delay.minutes <= 600 ? delay.minutes % 30 !== 0 : delay.minutes % 60 !== 0))) {
      return "你要求的时长为 " + delay.text + "。这种面板的延时为 0.5–10 小时按半小时递增、10–24 小时按整小时递增，请用" + adjust + "选一个支持的时长。";
    }
    if (profile === "chinese" && delay.minutes > 1440) {
      return delay.text + " 超出手册的 24 小时上限。请用" + adjust + "设置 24 小时内的延时。";
    }
    if (profile === "rm12" && delay.minutes > 600 && delay.minutes % 60 !== 0) {
      return "这款在超过 10 小时后按整小时调节。" + delay.text + " 需用" + adjust + "改选实际支持的时长。";
    }
    const hours = delay.minutes / 60;
    const display = Number.isInteger(hours * 2) ? hours.toFixed(1) + "h" : "";
    return "用" + adjust + "设为 " + (display ? display + "（" + delay.text + "）" : delay.text + "（按实际屏幕单位核对）") + "。";
  }

  function knownTimer(id, profile, topic, question) {
    if (id === "rg57") {
      if (topic === "timer_cancel") return {
        description: "右侧 TIMER ON 和 TIMER OFF 各有独立设置，可以分别取消。",
        steps: ["查看屏幕当前亮着的定时标记。", "反复短按对应的 TIMER ON 或 TIMER OFF 键，直到显示 0.0h（调过 24 小时会回到零）。",
          "保持遥控器对准空调，约 2 秒后检查相应的定时标志是否消失。"],
      };
      const name = topic === "timer_on" ? "TIMER ON" : topic === "timer_off" ? "TIMER OFF" : "";
      return {
        description: name ? "按右侧独立的「" + name + "」键（" + (topic === "timer_on" ? "上方定时开" : "下方定时关") + "）。反复按同一键调整时间。"
          : "右侧有两枚定时键，上面 TIMER ON 用于开机，下面 TIMER OFF 用于关机。",
        steps: ["遥控器对准空调，按" + (name || "与目标相符的 TIMER ON 或 TIMER OFF") + "，让屏幕显示延时时长和 h。",
          "反复短按刚才的同一个键。" + setDelay(question, id, name || "对应的定时键"),
          "保持遥控器对准空调，等待约 2 秒使设定生效，核对定时标志。"],
      };
    }
    const key = profile.timerKey;
    const adjust = profile.adjustKey;
    const timingStep = setDelay(question, id, adjust);
    const turnOn = topic === "timer_on";
    const turnOff = topic === "timer_off";
    if (id === "rg58") {
      if (topic === "timer_cancel") return {
        description: "先用圆盘中央 SET 重新进入已经开启的那项定时，核对屏幕 ON 或 OFF 标记。",
        steps: ["按 SET，直到要撤销的定时标记闪烁。", "使用圆盘下方向键查看能否调回 0.0h，再等约 3 秒检查该标记。", "如果屏幕无法设为 0 或标记仍然存在，请查看遥控器背面型号。此布局手册的定时页只明确说明了设置过程，取消方法需再核实。"],
      };
      const target = turnOn ? "ON（定时开）" : "OFF（定时关）";
      return {
        description: turnOn || turnOff ? "按圆盘中央「SET」键，切换到 " + target + "，再用圆盘上下方向键设定时间。"
          : "这款圆形 SET 面板通过中央 SET 逐项切换定时功能，可选择屏幕 ON 或 OFF。",
        steps: [turnOn || turnOff ? "对准空调，重复按" + key + "，直到屏幕 " + target + " 闪烁并出现 h。"
          : "对准空调，按中央 SET，直到屏幕出现定时 ON（开机）或 OFF（关机）并闪烁。",
          timingStep,
          "保持遥控器对准空调，等待约 3 秒发送设定，检查相应的 ON 或 OFF 定时标识仍然显示。"],
      };
    }
    const chinese = id === "chinese";
    const onLabel = chinese ? "定时开" : "Timer On";
    const offLabel = chinese ? "定时关" : "Timer off";
    const target = turnOn ? onLabel : offLabel;
    if (topic === "timer_cancel") return {
      description: "使用" + key + "进入相应的定时设置，再把时间调为零。",
      steps: ["进入正在设置的定时项目，核对屏幕上的定时标志。", "使用" + adjust + "将时间值调到 " + (chinese ? "0" : "0.0H") + "。",
        chinese ? "确认空调收到信号，并查看原定时标志是否消失。" : "让遥控器发出更新后的时间信息，再查看定时标志是否消失。"],
    };
    return {
      description: turnOn || turnOff ? "按" + key + "。在空调" + (turnOn ? "关机" : "运行") + "状态下进入「" + target + "」设置。"
        : "这款面板用同一个" + key + "控制定时开关机，根据当前开关机状态进入对应设置。",
      steps: [turnOn || turnOff ? "让空调处于" + (turnOn ? "关机" : "运行") + "状态，遥控器对准空调，按" + key + "。"
        : "要定时开机，在关机状态按此键。要定时关机，在运行状态按此键。",
        (chinese ? "屏幕上的定时图标和时间亮起后，" : "屏幕出现" + (turnOn || turnOff ? target : onLabel + " / " + offLabel) + "提示后，") + timingStep,
        chinese ? "空调收到设置后会发出提示音，核对遥控器上的定时标记。" : "调整完成后让遥控器对准室内机发送信息，核对屏幕上的 Timer On 或 Timer off。"],
    };
  }

  function knownOperation(id, topic, question) {
    const profile = profiles[id];
    if (topic.startsWith("timer")) return knownTimer(id, profile, topic, question);
    if (topic === "mode") return {
      description: "这款面板应使用" + profile.modeKey + "切换工作模式。",
      steps: ["按" + profile.modeKey + "，观察屏幕上的模式文字或图标。",
        "制冷通常显示雪花或 COOL，除湿显示水滴或 DRY。制热功能取决于空调型号。"],
    };
    if (topic === "temperature") {
      const target = question.match(/(\d{2})\s*(?:°\s*[cC]?|℃|度)/)?.[1];
      return { description: "这款面板应使用" + profile.adjustKey + "调节设定温度。",
        steps: ["先选择支持设定温度的运行模式，如制冷或制热。", "按上方三角升高温度，按下方三角降低温度" +
          (target ? "，直到屏幕显示 " + target + "℃ 或达到该机型允许的设定范围。" : "，观察屏幕上的温度值。"),
        "对准空调完成设置；送风模式下温度通常不可调。"] };
    }
    return null;
  }

  function genericTimer(topic, lines, confirmation, question) {
    const on = pairedTimer(lines, "on");
    const off = pairedTimer(lines, "off");
    const paired = (on?.lines || []).concat(off?.lines || []);
    const single = exact(lines, /^(TIMER|定时|定时屏显)$/).find(line => !paired.includes(line));
    const adjust = first(lines, /^(调整|温度|TEMP(?:[+\-])?)$/);
    const cancel = first(lines, /^(CANCEL|TIMERCANCEL|取消定时|定时取消|取消|确定取消)$/);
    const manualPair = confirmation === "separate";
    const manualSingle = confirmation === "single";
    const wanted = topic === "timer_on" ? on : topic === "timer_off" ? off : null;
    const manualName = topic === "timer_on" ? "TIMER ON / 定时开" : topic === "timer_off" ? "TIMER OFF / 定时关" : "TIMER ON 与 TIMER OFF / 定时开与定时关";
    if (topic === "timer_cancel") {
      if (!cancel || (!on && !off && !single && !manualPair && !manualSingle)) return null;
      return { description: "照片中识别到「" + cancel.text + "」文字。请先确认它对应定时取消功能。",
        steps: ["核对当前屏幕上开启的是定时开还是定时关。", "查看定时设置中是否提供「" + cancel.text + "」选项，结合型号说明书操作，确认对应定时标记消失。"],
        highlights: [cancel] };
    }
    const pair = wanted ? [wanted] : topic === "timer" ? compact([on, off]) : [];
    const supported = wanted || (topic === "timer" && pair.length);
    if (!supported && !manualPair && !single && !manualSingle) return null;
    const usePair = manualPair || supported;
    const name = usePair ? (pair.map(item => item.name).join("、") || manualName) : single?.text || "TIMER / 定时";
    const highlights = usePair ? pair.flatMap(item => item.lines) : compact([single]);
    if (adjust) highlights.push(adjust);
    const delay = window.shiweiOperations.readDelay(question).text;
    const action = topic === "timer_on" ? "定时开机" : topic === "timer_off" ? "定时关机" : "定时";
    return {
      description: (manualPair || manualSingle ? "按你确认的键位，" : "照片中识别到候选键位「" + name + "」。") +
        (topic !== "timer" ? "要" + action + "，先核实「" + name + "」所在的实际按键。" : "请核实对应开机或关机的键。"),
      steps: ["在遥控器上核实「" + name + "」印在实际按键上，进入所需的定时项目。",
        (adjust ? "留意照片中的「" + adjust.text + "」控制。" : "查看屏幕提供的时间调整方式。") +
        "若屏幕显示延时，可设置为" + delay + "；若显示具体时刻，请设定预期开机或关机的时刻。",
        "此布局的型号尚待确认。请按对应说明书确认设置方法和屏幕上的定时开关标志。"],
      highlights,
    };
  }

  function genericOperation(topic, lines, confirmation, question) {
    if (topic.startsWith("timer")) return genericTimer(topic, lines, confirmation, question);
    const label = topic === "mode" ? first(lines, /^(MODE|模式)$/) : first(lines, /^(调整|温度|TEMP(?:[+\-])?)$/);
    if (!label) return null;
    return { description: "照片中能读到「" + label.text + "」。请核实这是实际按键上的文字。",
      steps: topic === "mode" ? ["确认后按该键切换模式，观察显示屏。", "选择希望的制冷、除湿、制热或送风模式，以实际机型支持的功能为准。"]
        : ["确认「" + label.text + "」键或它的上下方向，选择支持设定温度的模式。", "查看屏幕上的温度值，按需要逐步调高或调低。"],
      highlights: [label] };
  }

  function resultFor(base, question, inspection, confirmation = "") {
    if (!base.topic) return base;
    const lines = inspection?.lines || [];
    const detected = matchProfile(lines);
    const match = profiles[confirmation] ? { id: confirmation, ...controlEvidence(lines, confirmation), anchors: observedControls(lines) }
      : confirmation ? null : detected;
    const profile = match && profiles[match.id];
    const topic = base.topic;
    const known = profile && knownOperation(match.id, topic, question);
    if (known) {
      const timer = topic.startsWith("timer");
      const [label, url] = timer ? profile.timerSource : profile.controlSource;
      const highlights = timer ? match[topic] || match.timer : match[topic];
      const evidence = compact(match.anchors).filter(line => line.confidence >= .72);
      const basis = confirmation ? "依据你选定的面板布局。" : match.modelLabel
        ? "依据照片中读取到的型号文字匹配。" : "依据照片中的按键文字及相对位置匹配。";
      return { ...base, ...known, label: confirmation ? "已确认面板 · 离线操作" : match.modelLabel ? "型号匹配 · 离线操作" : "照片面板匹配 · 离线操作",
        panelName: profile.name, panelChoices: choices, panelConfirmed: Boolean(confirmation),
        clues: evidence.length ? ["照片读到：" + [...new Set(evidence.map(line => line.text))].join("、")] : [],
        image: inspection?.image, highlights, anchors: evidence.filter(line => normalize(line.text) !== "MIDEA"),
        showPanelImage: !confirmation && !match.modelLabel,
        reference: { label, url: topic === "timer_cancel" && match.id === "rg57" ? rg57Manual + "#page=26" : url,
          note: basis + "请用背面铭牌核对具体型号与此手册适用范围。" } };
    }
    const generic = genericOperation(topic, lines, confirmation, question);
    const observed = observedControls(lines);
    const clues = observed.length ? ["读到候选文字：" + [...new Set(observed.map(line => line.text))].slice(0, 8).join("、")] : [];
    if (generic) {
      return { ...base, ...generic, label: "已找到候选按键 · 型号待确认", panelName: "遥控器布局待核实", clues,
        panelChoices: choices, panelConfirmed: Boolean(confirmation), image: inspection?.image, anchors: observed,
        reference: { note: "依据照片中的按键文字或你确认的键位。完整型号说明仍需核对。" } };
    }
    return { ...base, status: "need_photo", label: "请核对遥控器面板", title: "暂时无法确定这个问题对应的按键",
      description: inspection?.failed ? "本机按键识别暂时失败。你可以确认面板布局或重新上传照片。"
        : "当前照片无法可靠匹配操作所需的面板布局。请拍清完整按键区域，或者直接选择和实物相符的布局。",
      panelName: "遥控器布局待核实", clues, panelChoices: choices, panelConfirmed: Boolean(confirmation),
      steps: ["拍清正面所有按钮及屏幕，尽量让遥控器占满照片。", "如果面板与下列布局都不相符，可补拍背面的型号标记，核对该型号的说明书。"],
      reference: { note: "等待按键布局或型号信息。" } };
  }

  async function inspect(data, signal) {
    return window.shiweiRemotePanel.inspect(data, signal, lines => Boolean(matchProfile(lines)));
  }

  return { inspect, resultFor };
})();

(() => {
  const get = (id) => document.getElementById(id);
  const panel = get("printer-guide");
  const question = get("printer-guide-step");
  const details = get("printer-guide-detail");
  const record = get("printer-guide-record");
  const summary = get("printer-guide-summary");
  const buttons = [get("printer-guide-first"), get("printer-guide-second")];
  const states = {
    start: {
      title: "进纸托盘里现在有纸吗？",
      detail: "确认打印机屏幕显示 Load Paper，再查看进纸托盘。",
      options: [["托盘里有纸", "present"], ["托盘是空的", "empty"]],
    },
    present: {
      title: "重新摆放纸张，再试一次",
      detail: "用平整的纸重新装入进纸托盘，把导纸板移到纸张边缘，再按面板提示继续。",
      options: [["已经恢复", "done"], ["仍提示装纸", "unresolved"]],
      checked: "已检查纸张与导纸板，重新摆放后试打。",
    },
    empty: {
      title: "装纸后试打一页",
      detail: "将该型号支持的纸张放入托盘，按面板提示继续，再试打一页。",
      options: [["已经恢复", "done"], ["仍提示装纸", "unresolved"]],
      checked: "已装纸并试打一页。",
    },
    done: {
      title: "已恢复打印",
      detail: "已根据你的反馈完成这次排查。",
      options: [["重新排查", "start"]],
    },
    unresolved: {
      title: "仍提示装纸",
      detail: "请按实际型号核对官方排查指南。求助时可以附上已试过的步骤。",
      options: [["重新排查", "start"]],
    },
  };
  let state = "start";
  let path = "";
  let model = "";
  let launch = null;

  function render() {
    const current = states[state];
    question.textContent = current.title;
    details.textContent = current.detail;
    record.hidden = state !== "unresolved";
    summary.value = record.hidden ? "" : [
      "设备：惠普打印机",
      "型号：" + (model || "待确认"),
      "面板提示：Load Paper",
      "已检查：" + states[path].checked,
      "结果：仍提示装纸。",
    ].join("\n");
    get("printer-guide-copy-status").textContent = "";
    buttons.forEach((button, index) => {
      button.hidden = !current.options[index];
      button.textContent = current.options[index]?.[0] || "";
    });
  }

  buttons.forEach((button, index) => {
    button.addEventListener("click", () => {
      const next = states[state].options[index]?.[1];
      if (!next) return;
      if (state === "start") path = next;
      if (next === "start") path = "";
      state = next;
      render();
      buttons[0].focus();
    });
  });

  for (const id of ["printer-guide-start", "printer-guide-result"]) {
    const button = get(id);
    button.addEventListener("click", () => {
      launch = button;
      state = "start";
      path = "";
      model = button.dataset.model || "";
      render();
      panel.hidden = false;
      get("empty-result").hidden = true;
      get("printer-guide-title").focus();
    });
  }
  get("close-printer-guide").addEventListener("click", () => {
    panel.hidden = true;
    get("empty-result").hidden = !get("answer").hidden;
    launch?.focus();
  });
  get("printer-guide-copy").addEventListener("click", async () => {
    const status = get("printer-guide-copy-status");
    try {
      await navigator.clipboard.writeText(summary.value);
      status.textContent = "已复制求助记录。";
    } catch {
      summary.focus();
      summary.select();
      status.textContent = "已选中求助记录，可按 Ctrl+C 复制。";
    }
  });
})();

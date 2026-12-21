"use strict";

window.shiweiOnnx = (() => {
  let runtimePromise;

  function base64Bytes(value) {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(value);
    const raw = atob(value);
    const bytes = new Uint8Array(raw.length);
    for (let index = 0; index < raw.length; index++) {
      bytes[index] = raw.charCodeAt(index);
    }
    return bytes;
  }

  function loadScript(url) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = url;
      script.onload = resolve;
      script.onerror = () => {
        script.remove();
        reject(new Error("无法加载模型运行组件。请使用完整的识维文件。"));
      };
      document.head.append(script);
    });
  }

  async function startRuntime() {
    const embedded = document.getElementById("ort-wasm");
    const directory = new URL("./ort/", location.href).href;
    if (!window.ort && embedded) {
      const script = document.createElement("script");
      const code = document.getElementById("ort-browser");
      script.text = code.textContent;
      document.head.append(script);
      code.remove();
    } else if (!window.ort) {
      await loadScript(directory + "ort.wasm.min.js");
    }
    const runtime = window.ort;
    runtime.env.wasm.numThreads = 1;
    runtime.env.wasm.initTimeout = 15000;
    if (embedded) {
      runtime.env.wasm.wasmBinary = base64Bytes(embedded.textContent.trim());
      embedded.remove();
      const module = document.getElementById("ort-wasm-module");
      const bytes = base64Bytes(module.textContent.trim());
      runtime.env.wasm.wasmPaths = { mjs: URL.createObjectURL(new Blob([bytes], { type: "text/javascript" })) };
      module.remove();
    } else {
      runtime.env.wasm.wasmPaths = directory;
    }
    return runtime;
  }

  function runtime() {
    runtimePromise ??= startRuntime().catch(error => { runtimePromise = null; throw error; });
    return runtimePromise;
  }

  async function readBundledModel(id, path) {
    const embedded = document.getElementById(id);
    let compressed;
    if (embedded) {
      compressed = new Blob([base64Bytes(embedded.textContent.trim())]).stream();
    } else {
      const response = await fetch(path);
      if (!response.ok || !response.body) throw new Error("无法读取模型文件。");
      compressed = response.body;
    }
    return new Response(compressed.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  }

  return { runtime, readBundledModel };
})();

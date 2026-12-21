"use strict";

window.shiweiSpeech = (() => {
  const sampleRate = 16000;
  const frameLength = 400;
  const frameShift = 160;
  const fftSize = 512;
  const melBins = 80;
  const logFloor = Math.log(2 ** -23);
  let recognizer;

  const acousticWindow = Float64Array.from({ length: frameLength }, (_, index) =>
    (.5 - .5 * Math.cos(2 * Math.PI * index / (frameLength - 1))) ** .85);
  const cosines = Float64Array.from({ length: fftSize / 2 }, (_, index) => Math.cos(2 * Math.PI * index / fftSize));
  const sines = Float64Array.from({ length: fftSize / 2 }, (_, index) => -Math.sin(2 * Math.PI * index / fftSize));
  const bitReversal = Array.from({ length: fftSize }, (_, index) => {
    let reversed = 0;
    for (let bits = fftSize; bits > 1; bits >>= 1) {
      reversed = 2 * reversed + (index & 1);
      index >>= 1;
    }
    return reversed;
  });

  const mel = hz => 1127 * Math.log1p(hz / 700);
  const lowMel = mel(20);
  const melStep = (mel(sampleRate / 2 - 400) - lowMel) / (melBins + 1);
  const filters = Array.from({ length: melBins }, (_, index) => {
    const center = lowMel + (index + 1) * melStep;
    const bins = [];
    for (let bin = 0; bin < fftSize / 2; bin++) {
      const weight = 1 - Math.abs(mel(bin * sampleRate / fftSize) - center) / melStep;
      if (weight > 0) bins.push([bin, weight]);
    }
    return bins;
  });

  function applyFft(real, imaginary) {
    for (let width = 2; width <= fftSize; width *= 2) {
      const half = width / 2;
      const step = fftSize / width;
      for (let start = 0; start < fftSize; start += width) {
        for (let index = 0; index < half; index++) {
          const left = start + index;
          const right = left + half;
          const twiddle = index * step;
          const realPart = real[right] * cosines[twiddle] - imaginary[right] * sines[twiddle];
          const imaginaryPart = real[right] * sines[twiddle] + imaginary[right] * cosines[twiddle];
          real[right] = real[left] - realPart;
          imaginary[right] = imaginary[left] - imaginaryPart;
          real[left] += realPart;
          imaginary[left] += imaginaryPart;
        }
      }
    }
  }

  // The published model expects Kaldi-style log-mel features on normalized 16 kHz audio.
  function logMel(pcm) {
    const count = Math.floor((pcm.length + frameShift / 2) / frameShift);
    const features = new Float32Array(count * melBins);
    const frame = new Float64Array(frameLength);
    const real = new Float64Array(fftSize);
    const imaginary = new Float64Array(fftSize);
    const power = new Float64Array(fftSize / 2);
    for (let row = 0; row < count; row++) {
      const start = row * frameShift + (frameShift - frameLength) / 2;
      let mean = 0;
      for (let index = 0; index < frameLength; index++) {
        const position = start + index;
        const reflected = position < 0 ? -position - 1
          : position >= pcm.length ? 2 * pcm.length - position - 1 : position;
        frame[index] = pcm[reflected];
        mean += frame[index];
      }
      mean /= frameLength;
      real.fill(0);
      imaginary.fill(0);
      let previous = frame[0] - mean;
      for (let index = 0; index < frameLength; index++) {
        const current = frame[index] - mean;
        real[bitReversal[index]] = (current - .97 * previous) * acousticWindow[index];
        previous = current;
      }
      applyFft(real, imaginary);
      for (let bin = 0; bin < power.length; bin++) {
        power[bin] = real[bin] ** 2 + imaginary[bin] ** 2;
      }
      for (let bin = 0; bin < melBins; bin++) {
        let energy = 0;
        for (const [frequency, weight] of filters[bin]) {
          energy += power[frequency] * weight;
        }
        features[row * melBins + bin] = Math.max(logFloor, Math.log(energy));
      }
    }
    return features;
  }

  async function openRecognizer() {
    const embedded = document.getElementById("embedded-speech-config");
    const config = embedded ? JSON.parse(embedded.textContent) : await fetch("speech-model/config.json").then(response => {
      if (!response.ok) throw new Error("Speech model config unavailable");
      return response.json();
    });
    const { runtime, readBundledModel } = window.shiweiOnnx;
    const [ort, bytes] = await Promise.all([
      runtime(),
      readBundledModel("bundled-speech-model", "speech-model/model.onnx.gz"),
    ]);
    const session = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
    return { config, ort, session };
  }

  function decodeTokens(ids, pieces) {
    const bytes = [];
    for (const id of ids) {
      for (const value of pieces[id]) {
        if (value !== -1) bytes.push(value);
        else if (bytes.at(-1) > 32 && bytes.at(-1) < 127) bytes.push(32);
      }
    }
    return new TextDecoder().decode(Uint8Array.from(bytes)).replace(/\uFFFD/g, "").trim();
  }

  async function recognize(samples, isCurrent = () => true) {
    if (!samples.some(value => Math.abs(value) > .00005)) return "";
    recognizer ??= openRecognizer().catch(error => { recognizer = null; throw error; });
    const { config, ort, session } = await recognizer;
    if (!isCurrent()) return "";

    const { chunkLength, chunkShift, feature, output, states, pieces, blank } = config;
    const tail = Math.max(40, chunkLength) * frameShift;
    const padded = new Float32Array(samples.length + tail);
    padded.set(samples);
    const features = logMel(padded);
    const stateFeeds = {};
    for (const state of states) {
      const elements = state.shape.reduce((size, dimension) => size * dimension, 1);
      const zeros = state.type === "int64" ? new BigInt64Array(elements) : new Float32Array(elements);
      stateFeeds[state.input] = new ort.Tensor(state.type, zeros, state.shape);
    }

    const ids = [];
    let previous = blank;
    for (let frame = 0; frame + chunkLength <= features.length / melBins; frame += chunkShift) {
      if (!isCurrent()) return "";
      const portion = features.subarray(frame * melBins, (frame + chunkLength) * melBins);
      const feeds = { ...stateFeeds, [feature]: new ort.Tensor("float32", portion, [1, chunkLength, melBins]) };
      const values = await session.run(feeds);
      states.forEach(state => { stateFeeds[state.input] = values[state.output]; });
      const logits = values[output];
      const classes = logits.dims[2];
      for (let row = 0; row < logits.dims[1]; row++) {
        const start = row * classes;
        let best = 0;
        for (let index = 1; index < classes; index++) {
          if (logits.data[start + index] > logits.data[start + best]) best = index;
        }
        if (best !== blank && best !== previous) ids.push(best);
        previous = best;
      }
      if (frame % (chunkShift * 8) === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
    return decodeTokens(ids, pieces);
  }

  return { recognize };
})();

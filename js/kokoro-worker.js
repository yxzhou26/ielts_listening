const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const CDN_URLS = [
  'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.min.js',
  'https://esm.sh/kokoro-js@1.2.1'
];

let KokoroTTSClass = null;
let ttsInstance = null;
let loadedDtype = '';
let loadedDevice = '';
let fallbackReason = '';
let loadingPromise = null;

async function ensureKokoroModule() {
  if (KokoroTTSClass) return KokoroTTSClass;
  let lastErr = null;
  for (let i = 0; i < CDN_URLS.length; i++) {
    try {
      const mod = await import(CDN_URLS[i]);
      if (mod && mod.KokoroTTS) {
        KokoroTTSClass = mod.KokoroTTS;
        return KokoroTTSClass;
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('无法加载 kokoro-js CDN 模块');
}

async function hasWebGpuAdapter() {
  try {
    if (typeof navigator === 'undefined' || !navigator.gpu || typeof navigator.gpu.requestAdapter !== 'function') {
      return false;
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return Boolean(adapter);
  } catch (e) {
    return false;
  }
}

function prepareKokoroInputText(raw) {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  t = t.replace(/^[^\w]+|[^\w.!?]+$/g, '').trim();
  if (!t || !/[A-Za-z0-9]/.test(t)) return '';
  if (!/[.!?]$/.test(t)) t += '.';
  return t;
}

function validateAudioSamples(samples, sampleRate, text) {
  const sr = Number(sampleRate) || 24000;
  if (!samples || !samples.length) {
    return { ok: false, reason: 'EMPTY_AUDIO', rms: 0, durMs: 0 };
  }
  const durMs = (samples.length / sr) * 1000;
  if (samples.length < Math.floor(sr * 0.08)) {
    return { ok: false, reason: 'TOO_SHORT', rms: 0, durMs: durMs };
  }
  const cleanLen = String(text || '').replace(/[^A-Za-z0-9]/g, '').length || 4;
  const maxDurMs = Math.max(4000, cleanLen * 320 + 2500);
  if (durMs > maxDurMs) {
    return { ok: false, reason: 'RUNAWAY_DURATION', rms: 0, durMs: durMs };
  }

  let nonFinite = 0;
  let sumSq = 0;
  let clipped = 0;
  let zcrCount = 0;
  let prevSign = samples[0] >= 0 ? 1 : -1;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!Number.isFinite(s)) {
      nonFinite++;
      continue;
    }
    sumSq += s * s;
    if (Math.abs(s) >= 0.99) clipped++;
    const sign = s >= 0 ? 1 : -1;
    if (i > 0 && sign !== prevSign) zcrCount++;
    prevSign = sign;
  }

  if (nonFinite > 0) {
    return { ok: false, reason: 'NAN_OR_INF', rms: 0, durMs: durMs };
  }
  const rms = Math.sqrt(sumSq / samples.length);
  const clipRatio = clipped / samples.length;
  const zcr = zcrCount / samples.length;

  if (rms < 0.003) {
    return { ok: false, reason: 'SILENCE', rms: rms, durMs: durMs };
  }
  if (clipRatio > 0.18) {
    return { ok: false, reason: 'HEAVY_CLIPPING', rms: rms, durMs: durMs };
  }
  if (zcr > 0.38) {
    return { ok: false, reason: 'STATIC_NOISE', rms: rms, durMs: durMs };
  }
  return { ok: true, reason: '', rms: rms, durMs: durMs };
}

async function selfTestWebGpu(tts) {
  try {
    const testOut = await tts.generate('Hello.', { voice: 'bf_emma' });
    const samples = (testOut && (testOut.audio || testOut.data)) || null;
    const sr = (testOut && (testOut.sampling_rate || testOut.sampleRate)) || 24000;
    const check = validateAudioSamples(samples, sr, 'Hello.');
    if (!check.ok || check.durMs > 2500) {
      return { ok: false, reason: check.ok ? 'SELFTEST_TOO_LONG' : check.reason };
    }
    return { ok: true, reason: '' };
  } catch (err) {
    return { ok: false, reason: (err && err.message) || 'SELFTEST_ERR' };
  }
}

async function loadModel(requestedDtype, requestedDevice, workerIndex) {
  const reqDtype = requestedDtype || 'auto';
  const reqDevice = requestedDevice || 'auto';

  if (ttsInstance && (reqDevice === 'auto' || loadedDevice === reqDevice)) {
    return { tts: ttsInstance, device: loadedDevice, dtype: loadedDtype, fallbackReason: fallbackReason };
  }
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async function () {
    const KokoroTTS = await ensureKokoroModule();
    fallbackReason = '';
    const progress_callback = function (info) {
      try {
        self.postMessage({
          type: 'progress',
          workerIndex: workerIndex || 0,
          status: (info && info.status) || '',
          file: (info && info.file) || '',
          progress: (info && typeof info.progress === 'number') ? info.progress : null,
          loaded: (info && info.loaded) || 0,
          total: (info && info.total) || 0
        });
      } catch (e) {}
    };

    const tryWebGpu = reqDevice === 'webgpu' || (reqDevice === 'auto' && await hasWebGpuAdapter());
    if (tryWebGpu) {
      // Per kokoro-js guidance, WebGPU runs fastest and most reliably in fp32 (vs q8)
      const gpuDtype = (reqDtype && reqDtype !== 'auto' && reqDtype !== 'q8') ? reqDtype : 'fp32';
      try {
        self.postMessage({ type: 'progress', workerIndex: workerIndex || 0, status: 'init_webgpu', file: '', progress: 0 });
        const gpuTts = await KokoroTTS.from_pretrained(MODEL_ID, {
          dtype: gpuDtype,
          device: 'webgpu',
          progress_callback: progress_callback
        });
        const st = await selfTestWebGpu(gpuTts);
        if (st.ok) {
          ttsInstance = gpuTts;
          loadedDevice = 'webgpu';
          loadedDtype = gpuDtype;
          return { tts: ttsInstance, device: loadedDevice, dtype: loadedDtype, fallbackReason: '' };
        }
        fallbackReason = 'WebGPU自检异常(' + st.reason + ')已切换WASM';
        if (reqDevice === 'webgpu') {
          throw new Error('WebGPU 波形自检异常: ' + st.reason);
        }
      } catch (gpuErr) {
        if (reqDevice === 'webgpu') {
          throw new Error('WebGPU 初始化失败: ' + ((gpuErr && gpuErr.message) || '未知错误'));
        }
        if (!fallbackReason) {
          fallbackReason = 'WebGPU不可用已自动切换WASM';
        }
      }
    }

    const wasmDtype = (reqDtype && reqDtype !== 'auto' && reqDtype !== 'fp32') ? reqDtype : 'q8';
    self.postMessage({ type: 'progress', workerIndex: workerIndex || 0, status: 'init_wasm', file: '', progress: 0 });
    ttsInstance = await KokoroTTS.from_pretrained(MODEL_ID, {
      dtype: wasmDtype,
      device: 'wasm',
      progress_callback: progress_callback
    });
    loadedDevice = 'wasm';
    loadedDtype = wasmDtype;
    return { tts: ttsInstance, device: loadedDevice, dtype: loadedDtype, fallbackReason: fallbackReason };
  })();

  try {
    return await loadingPromise;
  } finally {
    loadingPromise = null;
  }
}

function float32ToInt16Bytes(float32) {
  const len = float32 ? float32.length : 0;
  const bytes = new Uint8Array(len * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < len; i++) {
    let s = float32[i];
    if (!Number.isFinite(s)) s = 0;
    else if (s > 1) s = 1;
    else if (s < -1) s = -1;
    const val = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
    view.setInt16(i * 2, val, true);
  }
  return bytes;
}

self.onmessage = async function (event) {
  const data = event.data || {};
  const id = data.id;
  const workerIndex = data.workerIndex || 0;
  try {
    if (data.type === 'init') {
      const info = await loadModel(data.dtype, data.device, workerIndex);
      self.postMessage({
        type: 'ready',
        id: id,
        workerIndex: workerIndex,
        device: info.device,
        dtype: info.dtype,
        fallbackReason: info.fallbackReason || ''
      });
      return;
    }

    if (data.type === 'generate') {
      const promptText = prepareKokoroInputText(data.text);
      if (!promptText) {
        throw new Error('EMPTY_KOKORO_TEXT');
      }
      let info = await loadModel(data.dtype, data.device, workerIndex);
      let out = await info.tts.generate(promptText, {
        voice: data.voice || 'bf_emma'
      });
      let samples = (out && (out.audio || out.data)) || new Float32Array(0);
      let sampleRate = (out && (out.sampling_rate || out.sampleRate)) || 24000;
      let check = validateAudioSamples(samples, sampleRate, promptText);

      // If WebGPU outputs gibberish/noise/clipping on any word, fail over cleanly to WASM (q8) and retry once
      if (!check.ok && info.device === 'webgpu') {
        ttsInstance = null;
        loadedDevice = '';
        loadedDtype = '';
        fallbackReason = 'WebGPU波形异常(' + check.reason + ')已自动切换WASM';
        info = await loadModel('q8', 'wasm', workerIndex);
        out = await info.tts.generate(promptText, {
          voice: data.voice || 'bf_emma'
        });
        samples = (out && (out.audio || out.data)) || new Float32Array(0);
        sampleRate = (out && (out.sampling_rate || out.sampleRate)) || 24000;
        check = validateAudioSamples(samples, sampleRate, promptText);
      }

      if (!check.ok) {
        throw new Error('INVALID_KOKORO_AUDIO:' + check.reason);
      }

      const pcm = float32ToInt16Bytes(samples);
      self.postMessage({
        type: 'audio',
        id: id,
        workerIndex: workerIndex,
        pcmBuffer: pcm.buffer,
        sampleRate: sampleRate,
        device: info.device,
        dtype: info.dtype,
        fallbackReason: info.fallbackReason || fallbackReason || ''
      }, [pcm.buffer]);
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      id: id,
      workerIndex: workerIndex,
      message: (err && err.message) || String(err || 'Kokoro 推理失败')
    });
  }
};

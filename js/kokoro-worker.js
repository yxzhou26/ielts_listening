const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const CDN_URLS = [
  'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.min.js',
  'https://esm.sh/kokoro-js@1.2.1'
];

let KokoroTTSClass = null;
let ttsInstance = null;
let loadedDtype = '';
let loadedDevice = '';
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
    const adapter = await navigator.gpu.requestAdapter();
    return Boolean(adapter);
  } catch (e) {
    return false;
  }
}

async function loadModel(requestedDtype, requestedDevice) {
  const reqDtype = requestedDtype || 'q8';
  const reqDevice = requestedDevice || 'auto';

  if (ttsInstance && (reqDevice === 'auto' || loadedDevice === reqDevice)) {
    return { tts: ttsInstance, device: loadedDevice, dtype: loadedDtype };
  }
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async function () {
    const KokoroTTS = await ensureKokoroModule();
    const progress_callback = function (info) {
      try {
        self.postMessage({
          type: 'progress',
          status: (info && info.status) || '',
          file: (info && info.file) || '',
          progress: (info && typeof info.progress === 'number') ? info.progress : null,
          loaded: (info && info.loaded) || 0,
          total: (info && info.total) || 0
        });
      } catch (e) {}
    };

    let targetDevice = reqDevice;
    let targetDtype = reqDtype;
    if (reqDevice === 'auto') {
      const gpuOk = await hasWebGpuAdapter();
      if (gpuOk) {
        try {
          self.postMessage({ type: 'progress', status: 'init_webgpu', file: '', progress: 0 });
          ttsInstance = await KokoroTTS.from_pretrained(MODEL_ID, {
            dtype: targetDtype,
            device: 'webgpu',
            progress_callback: progress_callback
          });
          loadedDevice = 'webgpu';
          loadedDtype = targetDtype;
          return { tts: ttsInstance, device: loadedDevice, dtype: loadedDtype };
        } catch (gpuErr) {
          targetDevice = 'wasm';
          targetDtype = 'q8';
        }
      } else {
        targetDevice = 'wasm';
        targetDtype = 'q8';
      }
    }

    self.postMessage({ type: 'progress', status: 'init_wasm', file: '', progress: 0 });
    ttsInstance = await KokoroTTS.from_pretrained(MODEL_ID, {
      dtype: targetDtype,
      device: targetDevice,
      progress_callback: progress_callback
    });
    loadedDevice = targetDevice;
    loadedDtype = targetDtype;
    return { tts: ttsInstance, device: loadedDevice, dtype: loadedDtype };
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
    if (s > 1) s = 1;
    else if (s < -1) s = -1;
    const val = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
    view.setInt16(i * 2, val, true);
  }
  return bytes;
}

self.onmessage = async function (event) {
  const data = event.data || {};
  const id = data.id;
  try {
    if (data.type === 'init') {
      const info = await loadModel(data.dtype, data.device);
      self.postMessage({
        type: 'ready',
        id: id,
        device: info.device,
        dtype: info.dtype
      });
      return;
    }

    if (data.type === 'generate') {
      const info = await loadModel(data.dtype, data.device);
      const out = await info.tts.generate(String(data.text || ''), {
        voice: data.voice || 'bf_emma'
      });
      const samples = (out && (out.audio || out.data)) || new Float32Array(0);
      const sampleRate = (out && (out.sampling_rate || out.sampleRate)) || 24000;
      const pcm = float32ToInt16Bytes(samples);
      self.postMessage({
        type: 'audio',
        id: id,
        pcmBuffer: pcm.buffer,
        sampleRate: sampleRate,
        device: info.device
      }, [pcm.buffer]);
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      id: id,
      message: (err && err.message) || String(err || 'Kokoro 推理失败')
    });
  }
};

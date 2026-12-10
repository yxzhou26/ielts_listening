# 接入 Aisoui 中转 · 调用 Gemini 3.8 TTS

> 平台：<https://aisoui.com/dashboard>（控制台）· 文档：<https://aisoui.com/docs> · 完整 Markdown：<https://aisoui.com/llms-full.txt>

## 1. 三条关键事实

| 项 | 值 |
| --- | --- |
| 控制台 | <https://aisoui.com/dashboard> → **API 密钥** → 创建，格式 `sk-live-…`（只展示一次） |
| Base URL | `https://api.aisoui.com/v1`（OpenAI 兼容），Gemini 原生是 `https://api.aisoui.com/v1beta` |
| 鉴权 | `Authorization: Bearer sk-live-…`。**只认 Bearer**，`x-goog-api-key` 会 401 |

配音**不走** `:generateContent`，而是独立的 `POST /v1/audio/speech`。

| 模型 ID | 说明 | 价格（每 1K Token） |
| --- | --- | --- |
| `gemini-3.8-flash-tts` | 默认推荐，旁白/有声书/双人对话 | 输入 ¥0.004 / 输出 ¥0.071 |
| `gemini-3.8-flash-lite-tts` | 更快更省，批量单人朗读 | 输入 ¥0.004 / 输出 ¥0.071 |

音频输出约 **25 Token / 秒**，按实际 `promptTokens` / `completionTokens` 计费；余额不足 HTTP 402，上游失败不扣费。

## 2. 最小可跑调用

```bash
curl -s -X POST "https://api.aisoui.com/v1/audio/speech" \
  -H "Authorization: Bearer sk-live-xxx" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gemini-3.8-flash-tts",
    "text": "a great variety of",
    "voice": "Kore",
    "style": "British accent, clear IELTS pronunciation, moderate pace."
  }'
```

成功返回 JSON（不是二进制流）：

```json
{
  "audio": [{ "data": "<WAV Base64>", "mimeType": "audio/wav" }],
  "modelId": "gemini-3.8-flash-tts",
  "transcript": "a great variety of",
  "cost": 0.000123,
  "promptTokens": 12,
  "completionTokens": 40
}
```

取 `audio[0].data` 解 Base64 即为 WAV，可直接 `new Blob([bytes], {type: 'audio/wav'})` 播放。

Python / Node（浏览器）示例：

```js
const res = await fetch('https://api.aisoui.com/v1/audio/speech', {
  method: 'POST',
  headers: { 'Authorization': 'Bearer sk-live-xxx', 'Content-Type': 'application/json' },
  body: JSON.stringify({ model: 'gemini-3.8-flash-tts', text: 'a great variety of', voice: 'Kore' })
});
const { audio } = await res.json();
const bytes = Uint8Array.from(atob(audio[0].data), (c) => c.charCodeAt(0));
```

## 3. 参数与上限

| 参数 | 说明 |
| --- | --- |
| `model` | `gemini-3.8-flash-tts` / `gemini-3.8-flash-lite-tts` |
| `text` | 单人朗读，**≤ 4000 字** |
| `voice` | 预置音色名；认不出时用 `Kore` |
| `style` | 风格指令，**≤ 120 字**（口音、语速、情绪都放这里） |
| `mode` | 传 `dialogue` + `lines`（≤ 8 句）可一次合成双人对话 |

常用音色：`Kore`（沉稳）、`Puck`（活泼）、`Charon`（解说）、`Zephyr`（明亮）、`Leda`（年轻）、`Aoede`（轻快）、`Fenrir`（兴奋）、`Orus`（坚定）、`Gacrux`（成熟）、`Sulafat`（温暖）。

自定义音色：`POST /v1/audio/voices/design`（`name` 1–40 字、`prompt` 8–500 字，每人最多 8 个），返回 `c:数字` 形式的 `voice`；`GET /v1/audio/voices` 查列表，`DELETE /v1/audio/voices/{id}` 删除。

## 4. 与「Google 直连」的差异（迁移对照）

| | Aisoui 中转 | Google AI Studio 直连 |
| --- | --- | --- |
| 地址 | `POST https://api.aisoui.com/v1/audio/speech` | `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` |
| 鉴权头 | `Authorization: Bearer sk-live-…` | `x-goog-api-key: AIza…` |
| 请求体 | `{ model, text, voice, style }` | `{ contents, generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } } } }` |
| 口音/风格 | 放 `style`，正文保持纯净 | 拼进 prompt（`Say naturally in a British accent: …`） |
| 返回 | `audio[0].data`（WAV Base64） | `candidates[0].content.parts[].inlineData.data`（PCM/WAV） |
| 计费 | 按 Token 扣余额，失败不扣费 | 官方每日免费额度 / 付费档 |
| 浏览器 CORS | 已开启（预检 200，回显 Origin） | 已开启 |

**最容易踩的坑**：把 Aisoui 的请求发成 `:generateContent`，或继续用 `x-goog-api-key` —— 前者 404，后者 401。

## 5. 本项目里的切换方法

1. 打开站内 **🎙️ 音源配置** 弹窗。
2. 「接口线路」选 **🌐 Aisoui 中转**（默认），粘贴 `sk-live-…`；或选 **🔗 Google AI Studio 直连** 粘贴 `AIza…`。老配置没有线路字段时，按 Key 前缀（`sk-` / `AIza`）自动推断。
3. 选口音、音色、模型（Aisoui 只有 `gemini-3.8-flash-tts` 与 `gemini-3.8-flash-lite-tts` 两档，其他模型会自动隐藏）。
4. 点「🔊 试听吞音短语」验证链路，再「保存并启用」→「一键初始化短语音源」。

实现位于 `js/audio.js`：`callAisouiSpeechApi()`（线路客户端）、`buildTtsRequest()`（把「口音 prompt」与「正文 + style」两种形态统一）、`parseWavPcm()`（按 `fmt`/`data` 块取 PCM 与采样率，批量合成后按静音切分）。缓存 Key 仍为 `model|voice|accent|text`，两条线路共用同一份音频缓存。

## 6. 排错

| 现象 | 原因 / 处理 |
| --- | --- |
| 400 `API key not valid. Please pass a valid API key.` | 这句是 **Google** 的报错。两种可能：① 页面还在跑旧版脚本（缓存），请求仍旧发往 Google；② 「接口线路」选成了 Google 直连，却粘了 Aisoui 的 `sk-live-…`。强刷页面（Ctrl/Cmd+Shift+R）并确线路选「Aisoui 中转」；新版脚本遇到 Key/线路不匹配会在本地直接拦下并说明原因。 |
| 401 `API Key 无效或已吊销` | 没带 `Bearer`、Key 复制错、或用了 `x-goog-api-key` |
| 403 | Key 权限不够（只读 Key 不能调配音），创建时选「标准」或「完全访问」 |
| 402 `insufficient_balance` | 余额不足（最低充值 ¥50，1:1 到账），换 Key 或充值 |
| 404 `model not found` | 用了显示名或 Google 专属模型，Aisoui 只认平台 ID |
| 400 参数错误 | 正文超 4000 字，或 `style` 超 120 字 |
| 429 / 503 `请求过于频繁` | 上游限频或过载。已内置自动重试：指数退避（3s→120s 封顶）+ 抖动，整条线不会退出；连续 12 次失败才临时切词典兜底，并每 60s（逐次翻倍、上限 5min）探测上游恢复后自动切回 |
| 浏览器报 CORS | 预检已开放；若被代理/CDN 改写，检查是否自建了中间层 |

## 7. 「刷新后音源进度归零」怎么查

音源全部存在浏览器 `IndexedDB`（库 `ielts_fsrs_ai_audio_db`，表 `clips`），键形如 `dict|uk|word`（单词 MP3）、`<model>|<voice>|<accent>|<text>`（短语 WAV）。初始化时先 `getAllKeys()` 读一遍，命中就跳过，所以**只要键还在就不会重下**。

刷新后线路2 显示 `0/2897`，说明这些键没读出来，通常是下面几种之一：

1. **写入根本没落盘**（配额不足 / 隐私模式 / 用 `file://` 直接打开页面）。旧版会把写失败静默吞掉，界面上照样显示“已缓存 N/N”，刷新才发现是空的。
2. **数据被清理**（退出时自动清站点数据、清理软件、浏览器存储压力驱逐）。`navigator.storage.persist()` 没被授予时属于 best-effort 存储，可能被回收。
3. **换了 origin 或浏览器**（`github.io` 与自定义域名、Chrome 与 Edge、不同电脑）——IndexedDB 按 origin 隔离。

自检一行（DevTools Console）：

```js
(async () => { const d = await AudioEngine.getStorageHealth(); console.table(d); console.log(AudioEngine.describeStorageError(d.errorName || 'OPEN_FAILED')); })();
```

`dbOpen` / `clipCount` / `usageBytes` / `quotaBytes` / `persisted` / `errorName` 会直接说明原因。站内「🎙️ 音源配置」底部的缓存信息行现在也会用红字报出同样的结论。

稳妥做法：把「☁️ 同步云端语音」打开，音频分片走你自己的私有 Gist，换设备或被清理后能自动拉回。

## 8. 播放与「重新生成」的边界

**重听（F2 / 点音频区 / 🔈）永远不会重新合成。** 播放顺序固定为：

1. 当前线路的正式音频缓存（`<model>|<voice>|<accent>|<text>`）
2. 词典/有道兜底音频缓存（`fallback|uk|<text>`）
3. 已保存的有道直链
4. 以上都没有，才按需合成一次（首次听没有音频时不可避免）

也就是说，只要 Any 一个缓存存在，重听就是 0 网络、0 Token。兜底音频的提示会写「需要可点『重新生成语音』升级」。

**重新生成**（听写卡片右上角 / 解析区「🔄 重生成」）是显式动作，且**不会先删旧音频**：

- 合成成功才覆盖同键缓存，并清掉 `fallback|` 记录与有道 URL；
- 合成失败（403/402/503…）时，原来那条音频原样保留，重听照常可用。

调用方式（浏览器 Console 亦可）：

```js
await AudioEngine.regenerateAudio('a great variety of', 'aistudio'); // 短语 → 当前线路 TTS
await AudioEngine.regenerateAudio('bananas', 'aistudio');             // 单词 → 免费词典/有道
await AudioEngine.regenerateAudio('hostel', 'kokoro');                // Kokoro 本地
```

注意：短语重新生成会真实消耗 Token；单词走词典/有道不花钱。

### 为什么会出现「每次点初始化都从 0 重新下载」

初始化开头会做一次**真实的写-读-删往返探测**（不是查 count，那个在写入全失败时也会返回正常）。探测失败时，横幅副标题会直接变红显示原因，例如：

- `QuotaExceededError` → 本地存储配额用尽（先「清空音频缓存」或缩小初始化范围）
- `SecurityError` → 页面用 `file://` 打开或处于受限模式，请改用 `https://` 地址
- `OPEN_FAILED` / `VersionError` → 数据库打不开，清一次站点数据后重试
- `READ_BACK_EMPTY` → 写入返回成功但读不回来，通常是浏览器在限制该站点的存储

探测通过（没有红字）却仍然从 0 开始，请把横幅上的数字告诉维护者：那说明是键匹配问题，不是存储问题。

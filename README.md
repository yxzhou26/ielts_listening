# Thoughts Memo × 雅思听力语料库 FSRS 冲刺训练站

基于 **Thoughts Memo（叶峻峣）** 间隔重复与记忆科学思想打造的雅思听力语料库听写网站，专为 **2027.1.10 考期冲刺听阅双 8** 设计，支持 **GitHub Pages 零成本托管** 与 **GitHub Gist 云端进度同步**。

## 核心记忆机制

1. **DSR 动态记忆引擎 (`js/fsrs.js`)**
   - 每个单词维护 `D`（难度 1–10）、`S`（记忆稳定度，单位：天）、`R`（当前可提取率）。
   - 支持配置 **目标记忆保留率**（冲刺期默认 `92%`），并实时预测 **1.10 考场当天的回忆提取率**。
2. **反应速度 = 提取强度 & 交叉学习（Interleaving）**
   - 听音后自动计时：无重播且极速拼对推荐 `秒杀 (Easy)`，重听多次或停顿较长降级为 `吃力 (Hard)`，避免考场因拼写犹豫漏掉下一题。
   - **跨章节交叉出题**：自动打散并交叉抽取不同章节的新词与到期复习词（`interleaveByGroup` / `buildInterleavedQueue`），避免按顺序背产生位置记忆。
   - **完整反馈**：无论是答对还是答错，都会展示**英文拼写 + 读音（`/IPA/` 与 `🔊 听读音`）+ 中文翻译**，强化音-形-义连接。
3. **先筛后背（Quick Sieve）**
   - `Alt+S` 一键归档已经形成肌肉反射的简单词，将 32 天注意力聚焦到第 5 章吞音连读、第 3 章特别名词与易错词。
4. **水蛭词（Leech）与最小信息助记**
   - 拼错后提供逐字符 Diff 纠错 + 错误类型诊断（单复数漏错 / 双写字母 / 吞音短语），强制盲打纠错一遍并 5 词后回炉重测；支持为顽固词写 1 句助记笔记。
5. **GitHub Gist 免费云端同步 (`js/sync.js`)**
   - 只需输入仅含 `gist` 权限的 GitHub Token，进度自动同步到个人私有 Secret Gist，支持卡片级时间戳智能合并，换电脑/手机/平板自动找回进度。
6. **Gemini 3.8 真人级音源 · 双线路 (`js/audio.js`)**
   - **两条线路二选一**：**Aisoui 中转**（`sk-live-…`，`POST https://api.aisoui.com/v1/audio/speech`，国内直连、按 Token 计费、失败不扣费）或 **Google AI Studio 直连**（`AIza…`，`x-goog-api-key` 调 `:generateContent`，走官方每日额度）。设置面板里选线路即可，Key 形态变化时自动推断。详见 [接入说明](docs/aisoui-tts.md)。
   - **省额度智能分流**：仅 **≥ 2 个词的短语**（全库 2,311 条）使用 Gemini 3.8 TTS (`gemini-3.8-flash-tts` / `gemini-3.8-flash-lite-tts`) 合成自然连读；单个单词（2,897 词）自动走免费词典真人 MP3（或本地英音）并缓存在浏览器 `IndexedDB`，重复复习 0 额度消耗。
   - 支持 **「一键初始化短语/单词音源」**（批量合成 + 智能静音切分 + 断点续传 + 频率限制自动倒计时恢复），并支持打包导出/导入 `.icpack` 离线音源包。
   - **云端自动同步语音**：连接 GitHub Gist 后，生成的语音会自动经 16kHz IMA-ADPCM 压缩分片上传到你的私有 Secret Gist（API Key 仍只存本机），换电脑/手机/iPad 登录同一个 Token 自动拉取恢复，无需重复生成。

## 一键部署到 GitHub Pages（3 步）

1. 在 GitHub 上新建一个仓库（例如 `ielts-fsrs-dictation`），将本目录推送到 `main` 分支：
   ```bash
   git remote add origin https://github.com/<你的用户名>/ielts-fsrs-dictation.git
   git push -u origin main
   ```
2. 打开仓库 **Settings → Pages**：
   - Source 选择 **Deploy from a branch**
   - Branch 选择 **main**、目录选择 **/ (root)**，点击 **Save**。
3. 等待约 1 分钟，访问 `https://<你的用户名>.github.io/ielts-fsrs-dictation/` 即可在电脑、iPad、手机上同步刷词。

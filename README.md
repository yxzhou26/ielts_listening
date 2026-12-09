# Thoughts Memo × 雅思听力语料库 FSRS 冲刺训练站

基于 **Thoughts Memo（叶峻峣）** 间隔重复与记忆科学思想打造的雅思听力语料库听写网站，专为 **2027.1.10 考期冲刺听阅双 8** 设计，支持 **GitHub Pages 零成本托管** 与 **GitHub Gist 云端进度同步**。

## 核心记忆机制

1. **DSR 动态记忆引擎 (`js/fsrs.js`)**
   - 每个单词维护 `D`（难度 1–10）、`S`（记忆稳定度，单位：天）、`R`（当前可提取率）。
   - 支持配置 **目标记忆保留率**（冲刺期默认 `92%`），并实时预测 **1.10 考场当天的回忆提取率**。
2. **反应速度 = 提取强度**
   - 听音后自动计时：无重播且极速拼对推荐 `秒杀 (Easy)`，重听多次或停顿较长降级为 `吃力 (Hard)`，避免考场因拼写犹豫漏掉下一题。
3. **先筛后背（Quick Sieve）**
   - `Alt+S` 一键归档已经形成肌肉反射的简单词，将 32 天注意力聚焦到第 5 章吞音连读、第 3 章特别名词与易错词。
4. **水蛭词（Leech）与最小信息助记**
   - 拼错后提供逐字符 Diff 纠错 + 错误类型诊断（单复数漏错 / 双写字母 / 吞音短语），强制盲打纠错一遍并 5 词后回炉重测；支持为顽固词写 1 句助记笔记。
5. **GitHub Gist 免费云端同步 (`js/sync.js`)**
   - 只需输入仅含 `gist` 权限的 GitHub Token，进度自动同步到个人私有 Secret Gist，支持卡片级时间戳智能合并，换电脑/手机/平板自动找回进度。
6. **Google AI Studio 真人级音源 (`js/audio.js`)**
   - 可在右上配置免费 Google AI Studio API Key，调用 Gemini TTS (`gemini-2.5-flash-preview-tts` / `pro`) 生成自然英音、澳音或美音（尤其适合第 5 章吞音连读训练）；生成的音频自动缓存在浏览器 `IndexedDB` 并预加载下一题，重复复习 0 额度消耗。
   - 支持 **「一键初始化全库音源」**（批量合成 + 智能静音切分 + 断点续传 + 频率限制自动倒计时恢复），并支持打包导出/导入 `.icpack` 离线音源包。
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

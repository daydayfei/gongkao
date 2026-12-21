# 公考通 · 本地抓取伴侣（抖音 / B站）

用于配合前端 `radar.html` 页面实现：
1. **单条链接一键提取**：自动抓取抖音 / B站视频元信息、字幕或通过本地 ASR 转出完整口播逐字稿；
2. **博主主页追更**：一键检查订阅博主最新发布的视频。

## 快速启动（Windows）
1. 双击运行 `start.bat`（自动安装 `fastapi`、`uvicorn`、`yt-dlp` 并监听 `http://127.0.0.1:8787`）。
2. 如需对**没有外挂字幕的抖音口播视频**自动语音转文字，建议安装阿里开源 `FunASR (SenseVoiceSmall)`：
   ```bash
   pip install funasr modelscope torch torchaudio
   ```
   （若无独立显卡也可 CPU 运行；也兼容 `pip install faster-whisper`。）
3. 回到 `radar.html` 点击左侧「检测连接」，绿灯亮起即可直接粘贴链接提取。

> 伴侣服务仅在抓取新视频时需要开启；提取后的速览、文稿、原平台跳转链接与蒸馏 Skill 会自动随 `userData` 同步到 Cloudflare KV，出门用手机也能直接看和向博主提问。

<div align="center">
  <img src="icons/logo.png" alt="公考通 Logo" width="76" height="76" />
  <h1>公考通 · 行测 / 公安 / 申论一体化智能备考工作台 (PWA)</h1>
  <p>
    专为 <strong>国考、浙江省考（含 C 卷与公安专业科目）、福建省考及多省联考</strong> 打造的
    <strong>纯前端、零构建（Zero-Build）、本地优先（Local-First）</strong> 备考系统
  </p>
</div>

---

## 界面预览

### 1. 首页大厅 · 36 省全展开真题/模考/专题与自由调尺寸分栏
支持全国 36 考区真题、501 套粉笔国考模考与博主视频精讲合集，统一地区圆标与卷别标签；左右分栏及卡片均支持自由拖拽调宽调高（`@container` 自动重排），底部按粉笔官方二级模块轻量索引秒筛组卷。

![首页大厅与多省真题模考库](docs/screenshots/home-roadmap.png)

### 2. 学情诊断图表大屏 · 纯 SVG 雷达、14 天趋势与二级考点热力图
1400px 宽屏可视化大屏，离线秒开呈现 6 格核心 KPI、六维一级模块能力雷达图、近 14 天双轴刷题趋势、一级模块掌握度与速度诊断、S/A/B/C 四级难度分析、二级子模块热力矩阵与耗时黑洞排行。

![学情诊断图表大屏](docs/screenshots/review-dashboard.png)

### 3. 独立沉浸刷题页 · 粉笔全站正确率/易错项统计条与视频精讲
解析区顶部直观展示全站正确率（按难易分色）、易错项、S/A/B/C 难度与粉笔考点标签，支持一键呼出 B 站时间戳视频精讲弹窗、透明 Canvas 手写草稿纸与 AI 问名师抽屉。

![沉浸刷题页与全站统计条](docs/screenshots/practice-stats.png)

### 4. 题库与机构管理后台 · 左菜单栏 + 展开胶囊筛选 + 高密度网格
重构为左固定菜单栏（视图切换 + 学科/类型快捷树）、右顶首页同款展开胶囊筛选（地区 / 年份 / 来源状态）与右下自适应多列试卷网格，支持四档视图缩放、单题补丁与一键恢复隐藏试卷。

![题库管理左菜单与高密度网格](docs/screenshots/manage-explorer.png)

### 5. 数量关系 25 秒建模快练 · 专治考场读题慢与建框架难
独立专注模式：限时读题不陷入死算，支持「第一反应方法」直觉点选、按 `D` 随时呼出透明手写草稿纸、按 `Space` 揭晓题型标签与考场更优解（KaTeX 公式排版），并按 `1 / 2 / 3` 秒评自动沉淀卡壳题池。

![数量 25 秒建模快练](docs/screenshots/quant-drill.png)

### 6. 个人中心 · 26 周活跃热力图与多省考试倒计时气泡
博客风双栏档案布局，自动聚合每日刷题/听课/笔记热力图，内置全国主要公考时间表（支持过期自动顺延与自定义），同时提供全量备份与 Cloudflare KV 云同步控制。

![个人中心热力图与考试倒计时](docs/screenshots/profile-heatmap.png)

---

## 核心页面与功能架构（7 页职责分离）

全站共用 `js/store.js` 数据底座与 `js/ui-common.js` 公共组件层，打通「**广场追更与本地网盘课看课 → 随堂讲义 / GPU 极速转写 / 博主知识蒸馏 → 多维筛选 / 整卷 / 25s 数量建模 / 纸质极速录卡 → 透明草稿纸与 AI 名师并排讲题 → 错题打包诊断与分屏复盘 → 热力图与全景阶段规划**」完整闭环：

| 页面 | 定位 | 核心能力 |
| --- | --- | --- |
| **[index.html](index.html)** | 首页大厅 | 首行三科切换（行测 / 公安 / 申论）、全周期多月备考日历与拖拽阶段规划、「广场」续学条、36 省份全展开真题/模考/专题三栏（统一地区圆标 + 清晰卷别标签 + 专题合集分组）、**左右分栏与卡片自由拖拽调宽高（`@container` 自动重排）**、对齐粉笔官方二级模块的轻量索引秒筛组卷、分类刷题历史 |
| **[practice.html](practice.html)** | 独立沉浸刷题页 | 6 种模式（背题 / 刷题 / 模考 / 极速录卡 / 错题 / 数量 25s 建模快练）、**粉笔式全站统计条（正确率/易错项/难度/考点）**与博主视频精讲弹窗、桌面端资料左右分屏、透明手写草稿纸（Canvas）、右侧可调宽「问名师」AI 抽屉、双版本打印导出 |
| **[study.html](study.html)** | 学习中心 | 基于 File System Access API 挂载本机文件夹工作区；支持 `.srt`/`.vtt`/`.txt` 字幕、PDF（`pdf.js` 懒加载 + `Tesseract.js` 本地 OCR）与 PPTX 解析；两级名师 Skill 提炼自动同步至刷题 AI 抽屉；内置常识/公安/申论公共素材库 |
| **[radar.html](radar.html)** | 广场（追更与体系课） | 双模式工作台：**在线追更**（抖音视频/长图文专栏、B 站高清视频、2026+《求是》期刊无损抓取、多博主聚合与知识蒸馏池）+ **本地体系课**（一键扫描本地网盘课程目录生成交互思维导图与目录清单、断点续播、右侧原生 HTML 随堂讲义与可点击选项、联动专题题库）；左右分屏影院剧场支持倍速播放、实时流式转写与点击文稿句子跳转进度 |
| **[review.html](review.html)** | 学情诊断大屏 | **1400px 宽屏纯 SVG 学情图表大屏**（6 格核心 KPI、六维模块能力雷达图、近 14 天双轴趋势图、一级模块掌握度与速度矩阵、S/A/B/C 四级难度对比、二级子模块四色热力矩阵、做题速度分段直方图与耗时黑洞 Top 8、高频失分考点与智能提分建议）+ 外部 AI 诊断报告分屏原题对照 |
| **[manage.html](manage.html)** | 题库与机构后台 | **左固定菜单栏（视图切换 + 学科/类型快捷树）+ 右顶首页同款展开胶囊筛选（地区/年份/来源状态）+ 右下高密度自适应试卷网格**、四档视图缩放、单题轻量补丁（`questionPatches`）、AI 剪贴板直贴制卷与一键恢复隐藏试卷 |
| **[profile.html](profile.html)** | 个人中心 | 博客风双栏档案、26 周每日活跃热力图、全国多省考试倒计时气泡、个人资产聚合、Cloudflare KV 云同步与「仅本地模式」、全量 JSON 备份恢复、自定义 AI Prompt 模板与本地 BYO-API 独立开关配置 |

---

## 核心特性亮点

### 1. 标准化分片题库与轻量筛选索引（`data/`）
- **全量题库与粉笔数据融合**：收录 **1,683 套**试卷（全站行测 **112,572 题** + 公安 **2,495 题** + 申论 **2,448 题**），涵盖 2016–2027 年**国考 + 全国 36 个考区行测真题（470 套全量回填）**、**501 套粉笔国考模考大赛（63,060 题）**、**26 套公安专业科目（含国考 8 套 + 多省联考 12 套 + 浙江 2 套 + 模拟 4 套）**与 **608 套全国申论真题**；其中 **42,688 道行测真题（86.2%）**、全部 501 套模考与 20 套公安真题均已补齐粉笔**全站正确率、易错项、S/A/B/C 难度分级与官方考点**。
- **粉笔公式 100% 本地 KaTeX 化**：已将 492 套模考卷中的 **54,192 处**（20,540 张唯一公式 PNG）粉笔外链公式全部通过本地 CUDA GPU（`MFR-1.5` ONNX）+ 纯 CPU 中文分式切分（`RapidOCR`）+ 多模态看图精校转为原生 `$LaTeX$`，全库 KaTeX 渲染 **0 报错、0 外链残留**。
- **花生十三数量关系考场速解库（2,750 条）**：实现 **501 套国考模考数量关系 100% 全覆盖**（2,450 唯一题 / 5,540 题）并扩展至 2027/2026 最新真题（新增 300 唯一题，注入 827 道真题），入库自动注入【考场速解】与【考场提示】。
- **B 站博主精讲零冗余联动**：已将「拥抱昔日温度」2024–2027 年全部 **45 期**国考模考精讲（资料分析 39 期 + 数量关系 6 期）的时间戳映射抽离至 `data/video_links_bank.json`，无损挂载至 117 份官方高清粉笔模考卷，刷题时一键弹窗直达对应秒数。
- **轻量筛选索引**：首页筛选区通过列式压缩的 `filter_index.json`（行测 55,653 题 / 公安 2,495 题 / 申论 2,448 题）即时统计与过滤，仅在真正进入刷题时按需水合（`hydrateQuestionsFromIndex`）对应分片 JSON，首屏秒开不卡顿。

> 📄 完整阶段性建设成果、数据规模与技术栈清单见 **[docs/PROJECT_SUMMARY.md](docs/PROJECT_SUMMARY.md)**。

### 2. 实战级刷题与专项提速工具
- **数量 25 秒建模快练**：剥离繁琐计算，专练前 25 秒“看题干 → 定题型 → 选方法 → 建骨架”的条件反射，自动沉淀卡壳题池。
- **透明手写草稿纸**：刷题页一键（或按 `D`）呼出全屏透明 Canvas 画板，支持多色画笔、橡皮、撤销与高分屏手写/触控适配。
- **纸质极速录卡**：适配打印纸质刷题后键盘盲打录答案（`A-D` / `1-4` / 小键盘 `Numpad1-4`，每列 5 题紧凑排布），批量判分并一键打包错题喂给 AI。
- **单卡局部重绘**：130 题整卷作答、收藏、记笔记仅局部更新当前题卡，零闪烁、不重置阅读位置。

### 3. 「广场」与本地 GPU 抓取转写伴侣（`companion/`）
- **在线追更与期刊聚合**：支持抖音视频/长图文专栏（Playwright Edge 复用本机登录态无风控拉取）、B 站高清流式代理播放（720P/1080P Range 流）以及 2026 年起《求是》杂志全期目录与 0.2 秒无损全文阅读。
- **本地网盘体系课与思维导图**：扫描本地课程文件夹自动按章节生成交互式思维导图与目录清单，支持网页直连本地 MP4 断点续播、倍速播放；剧场右侧直接渲染章节配套讲义与可点击 A/B/C/D 选项，无需手机/iPad 另下 PDF，并可一键联动专题刷题。
- **本机 GPU 极速语音转写**：内置 FastAPI 本地伴侣服务（`companion/server.py`），集成 `sherpa-onnx` **SenseVoiceSmall ONNX（CUDA GPU 加速）** 与并发预下载队列（3 线程后台预拉音视频 + 流式 SSE 进度推送 + 句级时间戳回跳），并支持 Windows 自定义协议（`gkt-companion://`）网页一键启动/重启及局域网多设备（平板/手机）直连。

### 4. 本地优先存储、安全隐私与 Modern Web 现代前端优化
- **无限容量分层存储**：
  - `IndexedDB`（`gongkaotong_papers_db` + `gongkaotong_radar_idb`）与本机伴侣硬盘库（`companion/data/radar_db.json`）双层持久化，彻底突破浏览器 `localStorage` 5MB 上限，支持上千条文稿与全套体系课无压力本地留存。
  - `localStorage`：仅保存轻量学习状态（Schema v2 自动迁移）、单题增量补丁、阶段规划、广场极简续学摘要与每日活跃记录。
  - **本机文件系统（File System Access API）**：学习中心的课程 PDF、字幕、PPTX 与中间解析产物全部直接读写在本地目录中。
- **API Key 与隐私绝对隔离**：个人中心配置的 `gongkaotong_local_ai_config`（支持独立启用开关）及 `gongkaotong_local_radar_cookies` **仅存本机浏览器**，严禁写入 `userData`，绝不上传至 Cloudflare KV 或全量备份；本地模型、浏览器登录态与个人硬盘库默认写入 `.gitignore`。
- **Modern Web 体验与安全加固**：全站启用 Speculation Rules 导航预加载、跨文档 `@view-transition` 平滑转场、长列表 `content-visibility: auto` 视口外跳过渲染、`text-wrap: balance/pretty` 中文排版与标准细滚动条；外部 KaTeX CDN 全部补齐 SHA-384 SRI 完整性校验，题干/解析经原生 `DOMParser` 白名单（`GKTStore.sanitizeSafeHtml`）净化防 XSS；`worker.js` 云同步接口具备 2MB 体积校验与同源 CORS 收敛。

---

## 目录结构

```text
gongkao/
├── index.html                  # 首页大厅（三科切换、全景备考日历、广场续学、真题/模考/专题、多维筛选）
├── practice.html               # 独立沉浸刷题页（含透明草稿纸、问名师抽屉、25s 建模快练）
├── study.html                  # 学习中心（本地文件夹工作区 + 名师两级 Skill + 公共素材库）
├── radar.html                  # 广场（在线追更抖音/B站/《求是》 + 本地网盘体系课导图与随堂讲义）
├── review.html                 # 诊断复盘中心（实时学情 + AI 报告分屏对照）
├── manage.html                 # 题库、试卷与机构管理后台（资源管理器视图）
├── profile.html                # 个人中心（26 周热力图、考试日历、备份与本地 AI 开关配置）
├── companion/                  # 本地抓取与 GPU 转写伴侣（FastAPI + SenseVoice ONNX + Playwright + 局域网直连）
│   ├── server.py               # 伴侣后端（流式转写、并发预下载、B站高清代理、求是抓取、本地课扫描与硬盘库）
│   ├── start.bat               # Windows 一键依赖检查与启动脚本
│   ├── register_protocol.bat   # 注册 gkt-companion:// 协议，支持网页一键启动伴侣
│   └── requirements.txt        # Python 依赖清单
├── css/
│   ├── desktop.css             # 桌面端刷题工作台与全局基础样式
│   ├── mobile.css              # 移动端适配与单页滑屏样式
│   └── unified-v2.css          # 全站统一顶栏、首页大厅、广场与影院剧场、全景日历、Modern Web 样式
├── js/
│   ├── ui-common.js            # 公共 UI 底座（统一顶栏、Speculation Rules 预加载、Toast、KaTeX、AI JSON 清洗）
│   ├── store.js                # 公共数据层（Schema v2、IDB 试卷库、云同步、XSS 净化、本地 AI 开关）
│   ├── local-fs.js             # File System Access API 本地目录读写封装
│   ├── app.js                  # 刷题核心状态机、单卡局部重绘与透明草稿纸
│   ├── hub.js                  # 首页大厅、全景备考日历、广场续学条、省份徽章与轻量筛选组卷
│   ├── radar.js                # 广场核心（IDB+硬盘双存储、影院剧场、交互导图与随堂讲义、批量转写与蒸馏台）
│   ├── quant-drill.js          # 数量关系 25 秒建模快练引擎
│   ├── answer-sheet.js         # 纸质极速录卡模块
│   ├── ai-tutor.js             # 刷题页右侧可调宽「问名师 / AI 助教抽屉」
│   ├── print-export.js         # 双版本打印与导出模块
│   ├── study.js                # 学习中心、PDF/OCR/PPTX 解析与两级 Skill 工作台
│   ├── manage.js               # 题库后台（左菜单栏 + 胶囊筛选 + 高密度网格 + 单题补丁）
│   ├── review-dashboard.js     # 学情诊断图表大屏（纯 SVG 雷达/趋势/热力图与速度诊断引擎）
│   └── profile.js              # 个人中心、26 周热力图、考试日历与 BYO-API 配置
├── data/                       # 分片题库（真题池 + 501 套粉笔模考 + 26 套公安 + 申论）、轻量筛选索引、视频映射库与分类字典
├── scripts/                    # 粉笔模考/真题/公安 0 翻页采集与融合管线、公式转 KaTeX 流水线、二级分类对齐与索引脚本
├── tools/pdf_ocr_studio/       # 扫描版 PDF 批量 GPU OCR 识别工作台
├── docs/                       # 项目总结文档（PROJECT_SUMMARY.md）与界面展示截图
├── images/                     # 静态配图资产
├── icons/                      # PWA 图标与 Brand Logo
├── worker.js                   # Cloudflare Workers 后端（/api/progress KV 云同步）
├── wrangler.json               # Cloudflare Workers & KV 部署配置
├── manifest.json               # PWA 应用清单
└── sw.js                       # Service Worker 离线缓存脚本
```

---

## 本地运行与部署

### 本地预览
项目无需任何构建步骤，在根目录启动任意静态服务器即可（推荐使用 Chrome / Edge 桌面端以体验学习中心本地文件夹工作区）：

```bash
python -m http.server 8080
```

随后访问 `http://localhost:8080`（如需局域网平板/手机同步看课与刷题，可使用 `python -m http.server 8080 --bind 0.0.0.0`）。

### 启动本地抓取与 GPU 转写伴侣（可选，用于「广场」模块）
如需使用抖音/B 站高清播放、《求是》全文抓取、本机 GPU 语音转写或本地网盘体系课直连播放，进入 `companion/` 目录双击运行 `start.bat`（或先运行一次 `register_protocol.bat` 后即可直接在网页内一键启动）：

```bash
cd companion
python server.py
```

伴侣默认监听 `0.0.0.0:8787`，详见 [companion/README.md](companion/README.md)。

### Cloudflare Workers 部署
推送至 `main` 分支即可触发 Cloudflare Workers 自动部署（需在 Cloudflare 控制台绑定 `wrangler.json` 中的 KV 命名空间）：

```bash
git push origin main
```

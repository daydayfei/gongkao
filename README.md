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

### 1. 首页大厅 · 全周期备考全景日历与多省真题库
支持从备考起点铺展至考试日的多月全景日历，鼠标拖拽或点击即可跨月规划阶段目标；下方以省份徽章直观呈现 10 年真题、模拟卷与名师专题，并支持轻量索引秒筛组卷。

![首页大厅与备考全景日历](docs/screenshots/home-roadmap.png)

### 2. 数量关系 25 秒建模快练 · 专治考场读题慢与建框架难
独立专注模式：限时读题不陷入死算，支持「第一反应方法」直觉点选、按 `D` 随时呼出透明手写草稿纸、按 `Space` 揭晓题型标签与考场更优解（KaTeX 公式排版），并按 `1 / 2 / 3` 秒评自动沉淀卡壳题池。

![数量 25 秒建模快练](docs/screenshots/quant-drill.png)

### 3. 题库与机构管理后台 · 资源管理器式多维视图
支持按类型/学科/地区/年份分组折叠、多维排序以及 `大 / 中 / 小 / 列表` 四档视图缩放；内置轻量单题补丁、AI 剪贴板直贴制卷与申论多模型答案维护。

![题库管理资源管理器视图](docs/screenshots/manage-explorer.png)

### 4. 个人中心 · 26 周活跃热力图与多省考试倒计时气泡
博客风双栏档案布局，自动聚合每日刷题/听课/笔记热力图，内置全国主要公考时间表（支持过期自动顺延与自定义），同时提供全量备份与 Cloudflare KV 云同步控制。

![个人中心热力图与考试倒计时](docs/screenshots/profile-heatmap.png)

---

## 核心页面与功能架构（6 页职责分离）

全站共用 `js/store.js` 数据底座与 `js/ui-common.js` 公共组件层，打通「**听课提炼名师 Skill → 多维筛选 / 整卷 / 25s 数量建模 / 纸质极速录卡 → 透明草稿纸与 AI 名师并排讲题 → 错题打包诊断与分屏复盘 → 热力图与全景阶段规划**」完整闭环：

| 页面 | 定位 | 核心能力 |
| --- | --- | --- |
| **[index.html](index.html)** | 首页大厅 | 三科切换（行测 / 公安 / 申论）、全周期多月备考日历与拖拽阶段规划、省份徽章真题/模考/专题三栏、仿粉笔比例微模考（30/60 题）、多维筛选轻量索引组卷、分类刷题历史 |
| **[practice.html](practice.html)** | 独立沉浸刷题页 | 6 种模式（背题 / 刷题 / 模考 / 极速录卡 / 错题 / 数量 25s 建模快练）、桌面端资料/情境左右分屏、透明手写草稿纸（Canvas）、右侧可调宽「问名师」AI 抽屉（按模块自动匹配首选老师）、双版本打印导出 |
| **[study.html](study.html)** | 学习中心 | 基于 File System Access API 挂载本机文件夹工作区；支持 `.srt`/`.vtt`/`.txt` 字幕、PDF（`pdf.js` 懒加载 + `Tesseract.js` 本地 OCR）与 PPTX 解析；两级名师 Skill 提炼自动同步至刷题 AI 抽屉；内置常识/公安/申论公共素材库 |
| **[review.html](review.html)** | 诊断复盘中心 | 全站实时学情与错题总览、导入多份外部 AI 生成的 Markdown 诊断报告、自动将正文 `[[paperId:题号]]` 转为右侧分屏原题对照（支持配图与 KaTeX 公式） |
| **[manage.html](manage.html)** | 题库与机构后台 | 资源管理器式分组/排序/四档视图缩放、内置分片卷与自导入卷统一维护、单题轻量增量补丁（`questionPatches`）、AI 剪贴板直贴制卷与 JSON 容错清洗、申论多模型答案维护 |
| **[profile.html](profile.html)** | 个人中心 | 博客风双栏档案、26 周每日活跃热力图、全国多省考试倒计时气泡、个人资产聚合、Cloudflare KV 云同步与「仅本地模式」、全量 JSON 备份恢复、自定义 AI Prompt 模板与本地 BYO-API 配置 |

---

## 核心特性亮点

### 1. 标准化分片题库与轻量筛选索引（`data/`）
- **10 年高频真题覆盖**：收录 2017–2027 年**国考（副省 / 地市 / 行政执法）、浙江省考（A / B / C 卷）、福建省考**行测真题（跨卷同题按年度去重复用），以及公安专业科目真题/模拟卷与浙江申论真题；全部数量关系题配备「常规解 + 考场更优解」与 KaTeX 数学公式渲染。
- **轻量筛选索引**：首页筛选区通过极轻量的 `filter_index.json` 即时统计与过滤，仅在真正进入刷题时按需水合（`hydrateQuestionsFromIndex`）对应分片 JSON，首屏秒开不卡顿。

### 2. 实战级刷题与专项提速工具
- **数量 25 秒建模快练**：剥离繁琐计算，专练前 25 秒“看题干 → 定题型 → 选方法 → 建骨架”的条件反射，自动沉淀卡壳题池。
- **透明手写草稿纸**：刷题页一键（或按 `D`）呼出全屏透明 Canvas 画板，支持多色画笔、橡皮、撤销与高分屏手写/触控适配。
- **纸质极速录卡**：适配打印纸质刷题后键盘盲打录答案（`A-D` / `1-4` / 小键盘 `Numpad1-4`，每列 5 题紧凑排布），批量判分并一键打包错题喂给 AI。
- **单卡局部重绘**：130 题整卷作答、收藏、记笔记仅局部更新当前题卡，零闪烁、不重置阅读位置。

### 3. 本地优先存储与安全隐私设计
- **分层存储**：
  - `IndexedDB`（`gongkaotong_papers_db`）：保存自导入自定义试卷完整实体（突破 `localStorage` 5MB 限制），支持 `BroadcastChannel` 跨标签页同步。
  - `localStorage`：保存轻量学习状态（Schema v2 自动迁移）、单题增量补丁、阶段规划与每日活跃记录。
  - **本机文件系统（File System Access API）**：学习中心的课程 PDF、字幕、PPTX 与中间解析产物全部直接读写在本地目录中。
- **API Key 绝对隔离**：个人中心配置的 `gongkaotong_local_ai_config`（Base URL / API Key / Model）**仅存本机浏览器**，严禁写入 `userData`，绝不随云同步上传至 Cloudflare KV，也不包含在全量备份 JSON 中。
- **安全加固**：外部题干与解析经原生 `DOMParser` 白名单（`GKTStore.sanitizeSafeHtml`）净化防 XSS；`worker.js` 云同步接口具备 2MB 体积校验、JSON 合法性校验与同源 CORS 收敛。

---

## 目录结构

```text
gongkao/
├── index.html                  # 首页大厅（全景备考日历、真题/模考/专题、多维筛选）
├── practice.html               # 独立沉浸刷题页（含透明草稿纸、问名师抽屉、25s 建模快练）
├── study.html                  # 学习中心（本地文件夹工作区 + 名师两级 Skill + 公共素材库）
├── review.html                 # 诊断复盘中心（实时学情 + AI 报告分屏对照）
├── manage.html                 # 题库、试卷与机构管理后台（资源管理器视图）
├── profile.html                # 个人中心（26 周热力图、考试日历、备份与本地 AI 配置）
├── css/
│   ├── desktop.css             # 桌面端刷题工作台与全局基础样式
│   ├── mobile.css              # 移动端适配与单页滑屏样式
│   └── unified-v2.css          # 全站统一顶栏、首页大厅、全景日历、建模快练等 v2 样式
├── js/
│   ├── ui-common.js            # 公共 UI 底座（统一顶栏、转义、剪贴板、Toast、AI JSON 清洗）
│   ├── store.js                # 公共数据层（Schema v2、IDB 试卷库、云同步、XSS 净化、本地 AI）
│   ├── local-fs.js             # File System Access API 本地目录读写封装
│   ├── app.js                  # 刷题核心状态机、单卡局部重绘与透明草稿纸
│   ├── hub.js                  # 首页大厅、全景备考日历、省份徽章与轻量筛选组卷
│   ├── quant-drill.js          # 数量关系 25 秒建模快练引擎
│   ├── answer-sheet.js         # 纸质极速录卡模块
│   ├── ai-tutor.js             # 刷题页右侧可调宽「问名师 / AI 助教抽屉」
│   ├── print-export.js         # 双版本打印与导出模块
│   ├── study.js                # 学习中心、PDF/OCR/PPTX 解析与两级 Skill 工作台
│   ├── manage.js               # 题库后台、资源管理器视图、单题补丁与 AI 直贴制卷
│   └── profile.js              # 个人中心、26 周热力图、考试日历与 BYO-API 配置
├── data/                       # 分片题库、轻量筛选索引、考试日历、分类字典与素材库
├── docs/screenshots/           # 项目界面展示截图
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

随后访问 `http://localhost:8080`。

### Cloudflare Workers 部署
推送至 `main` 分支即可触发 Cloudflare Workers 自动部署（需在 Cloudflare 控制台绑定 `wrangler.json` 中的 KV 命名空间）：

```bash
git push origin main
```

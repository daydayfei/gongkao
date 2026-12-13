# 公考通 · 行测 / 公安 / 申论三科一体化智能备考系统 (PWA)

专为 **国家公务员考试、浙江省考（含 C 卷与公安专业科目）及社会招警考试** 打造的 **纯前端、零构建（Zero-Build）、本地优先（Local-First）** 一体化备考工作台。

全站采用 **5 页职责分离架构**，共用 `js/store.js` 数据底座与 `js/ui-common.js` 公共组件层，打通「**听课提炼名师 Skill → 多维筛选/整卷/纸质极速录卡刷题 → AI 助教按名师套路讲题 → 错题打包诊断与分屏复盘 → 每日热力图与全量数据主权**」完整备考闭环。

---

## 核心页面与功能架构

| 页面 | 定位 | 核心能力 |
| --- | --- | --- |
| **[index.html](index.html)** | 首页大厅与沉浸式刷题 | 三科切换（行测 / 公安 / 申论）、真题/模考/专题分栏、多维精准筛选组卷、5 种刷题模式（背题 / 刷题 / 模考 / 极速录卡 / 错题）与极速抽卡、桌面端资料/情境左右分屏（可拖拽比例）、右侧「问名师 / AI 助教抽屉」、双版本打印导出 |
| **[study.html](study.html)** | 学习中心 | 基于浏览器 File System Access API 挂载本机文件夹工作区；支持字幕（`.srt`/`.vtt`/`.txt`）、PDF（`pdf.js` 懒加载 + `Tesseract.js` 本地 OCR）与 PPTX 解析；支持两级名师 Skill 提炼（章节 Skill → 总 Skill 自动同步至刷题 AI 抽屉）；内置常识/公安/申论公共素材背诵库 |
| **[review.html](review.html)** | 诊断复盘中心 | 全站实时学情与错题总览、导入多份外部 AI 生成的 Markdown 诊断报告、自动将正文 `[[paperId:题号]]` 转为右侧分屏原题对照卡片 |
| **[manage.html](manage.html)** | 题库与机构管理后台 | 统一管理内置分片卷与自导入试卷（支持轻量单题增量补丁 `questionPatches`）、AI 快速制卷剪贴板直贴导入（内置 JSON 容错清洗）、申论多模型答案维护（区分官方/AI 模型/个人版）、机构与名师档案管理 |
| **[profile.html](profile.html)** | 个人中心 | 博客风双栏档案布局、16 周每日刷题/听课/笔记活跃热力图、考试目标倒计时、个人资产聚合（错题/收藏/笔记/报告/历史）、Cloudflare KV 云同步控制与「仅本地模式」、全量 JSON 备份恢复、自定义 AI Prompt 模板与本地 BYO-API 配置 |

---

## 核心特性亮点

### 1. 标准化分片题库底座（`data/`）
- **元数据驱动**：由 `data/catalog.json`（全库索引）、`data/taxonomy.json`（三科一级/二级模块字典与别名映射）、`data/teachers.json`（内置机构/名师档案）统一驱动，切换试卷或筛选时按需 `fetch()` 分片 JSON 并缓存于内存。
- **覆盖三科**：
  - **行测**：浙江省考 C 卷历年真题、国考行政执法卷、政治理论专项（含小黑 5 套 500 题、时政 33 题）、数量/言语/判断/资料/常识分片题库。
  - **公安**：2025/2026 浙江省考公安真题、2027 公安专业模拟卷与时政专题 70 题，覆盖 4 大一级模块。
  - **申论**：浙江历年申论真题与 SOP / 案例 / 金句素材库，支持多版本答案切换。

### 2. 高效刷题与纸质录卡闭环
- **极速录卡模式**：适配打印纸质刷题后快速盲打录答案（支持 `A-D` / `1-4` / 小键盘 `Numpad1-4`，单选自动跳题、多选空格/回车确认），批量提交自动判分、归入错题本并支持一键打包错题喂给 AI。
- **单卡局部重绘**：整卷 100+ 题作答、收藏、写复盘笔记、保存速解技巧仅局部更新当前题卡与答题卡状态，不重建整页 DOM 与图片节点。
- **粉笔式桌面分屏 + 移动端手势**：桌面端资料分析与公安情境题默认左右独立滚动分屏并支持拖拽调宽；移动端保留单题滑屏、上拉答题卡与防误触体验。

### 3. 本地优先存储与安全隐私设计
- **分层存储**：
  - `IndexedDB`（`gongkaotong_papers_db`）：存储自导入自定义试卷完整实体（突破 `localStorage` 5MB 配额限制），支持从旧版 `localStorage` 静默无损迁移与 `BroadcastChannel` 跨标签页同步。
  - `localStorage`：存储轻量学习状态（Schema v2 自动迁移）、单题增量补丁与每日活跃记录。
  - **本机文件系统（File System Access API）**：学习中心的原始课程 PDF、字幕、PPTX 与中间解析产物全部直接读写在用户选定的本地硬盘目录中。
- **API Key 绝对隔离**：个人中心配置的 `gongkaotong_local_ai_config`（Base URL / API Key / Model）**仅存本机浏览器**，严禁写入 `userData`，绝不随云同步上传至 Cloudflare KV，也不包含在全量备份导出的 JSON 中。
- **安全加固**：外部题干与解析经原生 `DOMParser` 白名单（`GKTStore.sanitizeSafeHtml`）净化防 XSS；`worker.js` 云同步接口具备 2MB 体积上限校验、JSON 合法性校验与同源 CORS 收敛。

---

## 目录结构

```text
gongkao/
├── index.html                  # 首页大厅 + 沉浸式刷题页
├── study.html                  # 学习中心（本地文件夹工作区 + 名师 Skill + 公共素材库）
├── review.html                 # 诊断复盘中心（实时学情 + AI 报告分屏对照）
├── manage.html                 # 题库、试卷与机构管理后台
├── profile.html                # 个人中心（热力图、目标、备份、云同步与本地 AI 配置）
├── css/
│   ├── desktop.css             # 桌面端刷题工作台与全局基础样式
│   ├── mobile.css              # 移动端适配与单页滑屏样式
│   └── unified-v2.css          # 全站统一顶栏、首页大厅、Toast 与 v2 公共组件样式
├── js/
│   ├── ui-common.js            # 公共 UI 底座（统一顶栏、转义、剪贴板、Toast、AI JSON 清洗）
│   ├── store.js                # 公共数据层（Schema v2、IDB 试卷库、云同步、XSS 净化、本地 AI 请求）
│   ├── local-fs.js             # File System Access API 本地目录读写封装
│   ├── app.js                  # 刷题核心状态机、单卡局部重绘与交互引擎
│   ├── hub.js                  # 首页大厅、多维筛选组卷与个人资产聚合
│   ├── answer-sheet.js         # 极速录卡模块
│   ├── ai-tutor.js             # 刷题页右侧「问名师 / AI 助教抽屉」
│   ├── print-export.js         # 双版本打印与导出模块
│   ├── study.js                # 学习中心、PDF/OCR/PPTX 解析与两级 Skill 工作台
│   ├── manage.js               # 题库后台、单题增量补丁与 AI 直贴制卷
│   └── profile.js              # 个人中心、16 周热力图、备份恢复与 BYO-API 配置
├── data/                       # 标准化分片题库、分类字典、名师档案与知识素材库
├── images/                     # 按学科与试卷分目录存储的静态配图资产
├── icons/                      # PWA 图标资源
├── papers/                     # 原始试卷文档与 JSON 归档
├── scripts/                    # 一次性数据迁移与校验脚本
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

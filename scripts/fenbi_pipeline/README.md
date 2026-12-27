# 粉笔模考·资料分析 半自动高速抽取流水线

面向「拥抱昔日温度-资料分析」等 iPad 录屏讲题视频，把最耗时的下载、GPU 语音转写、无红笔抓帧、左栏图表自动裁剪纯白化、Schema 校验与全站入库封装为标准 3 步流水线。

## 3 步标准用法

### 第 1 步：批量下载 H.264 高清视频 + GPU 逐字稿
```powershell
# 方式 A：从广场数据库自动发现最近 5 期未入库新季数
python scripts/fenbi_pipeline/stage1_fetch_asr.py --auto-discover 5 --out-dir work_fenbi

# 方式 B：手动指定季数与 BVID
python scripts/fenbi_pipeline/stage1_fetch_asr.py --targets 21:BV1xxxxxx 19:BV1yyyyyy --out-dir work_fenbi
```

### 第 2 步：字幕时间轴精准抓帧 + 自动图表裁剪纯白化
```powershell
python scripts/fenbi_pipeline/stage2_smart_frames.py --work-dir work_fenbi --seasons 21 19
```
输出目录：
- `work_fenbi/s{季}/smart_frames/`：按字幕讲到第 111–130 题的秒数自动抓取的无红笔纯净帧
- `work_fenbi/s{季}/auto_crops/`：自动识别左栏统计表/柱状图/折线图并纯白化（`#FFFFFF`）后的候选图
- `work_fenbi/s{季}/manifest.json`：各题起始时间戳锚点与候选图索引

### 第 3 步：校验试卷 JSON、漂白验收并一键入库 + 广场回填
生成 `data/xingce/fenbi_2027_mock{季}_da.json` 并将验收后的图表放入 `images/xingce/fenbi_2027_{季}/` 后：
```powershell
# 1) 仅校验（20 题 Schema、KaTeX 配对、所有图片存在且背景亮度 p95 >= 245）
python scripts/fenbi_pipeline/stage3_build_register.py --seasons 21 19 --verify-only

# 2) 一键幂等注册 catalog.json + filter_index.json + 回填广场 radar_db.json
python scripts/fenbi_pipeline/stage3_build_register.py --seasons 21 19 --work-dir work_fenbi
```

### 附：单独漂白任意目录的题目配图
```powershell
python scripts/fenbi_pipeline/whiten.py images/xingce/fenbi_2027_33
```

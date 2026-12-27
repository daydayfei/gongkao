# 粉笔国考模拟题两步自动化抓取与入库管线

## 工作流程

### 第一步：抓取并保存原始 JSON（`step1_capture_mocks.py`）
启动本机 Microsoft Edge（持久化登录目录 `.edge_profile/`，首次扫码登录一次，后续永久免登），进入粉笔「国考模拟题」目录，逐套点进试卷（未交卷自动点击「交卷 → 确认交卷」进入解析页，已交卷直达解析页），从当前网页 DOM 完整解析出题干、选项、材料图表、公式图、答案、正确率、易错项、官方解析、粉笔原考点并保存到 `raw_json/fenbi_mock_<paperId>.json`。

```powershell
# 默认：抓取第 1 页最新 15 套（2027 终极 + 第 40~43 季全三类），已抓过的自动断点跳过
python scripts/fenbi_mock_pipeline/step1_capture_mocks.py

# 按需扩展：例如抓第 2~4 页，只抓「行政执法」类
python scripts/fenbi_mock_pipeline/step1_capture_mocks.py --pages 2-4 --level 行政执法 --limit 30

# 仅抓某一套已打开的解析页 URL
python scripts/fenbi_mock_pipeline/step1_capture_mocks.py --url "https://spa.fenbi.com/ti/exam/solution/1_1_43ji02l?routecs=xingce&examcatid=1000191"
```

> 安全说明：脚本绝不绕过任何验证码或登录校验；如中途弹出滑块/安全验证，会自动暂停并在终端提示你在 Edge 窗口里手动完成后按回车继续。

### 第二步：解析清洗并入库（`step2_parse_import.py`）
批量读取 `raw_json/*.json`，自动完成：
- 6 大模块规范化 + 复用 [classify_taxonomy_tags.py](../classify_taxonomy_tags.py) 对齐 [taxonomy.json](../../data/taxonomy.json) 二级分类与考点标签；
- 按全站正确率自动标定难度（`S / A / B / C`）；
- 输出分片试卷至 `data/xingce/mocks/*.json`，增量更新 `data/catalog.json`，并自动重建 `data/xingce/filter_index.json`。

```powershell
python scripts/fenbi_mock_pipeline/step2_parse_import.py
```

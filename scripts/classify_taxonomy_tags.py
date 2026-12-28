#!/usr/bin/env python3
"""
Standardize subModule & knowledge tags across ALL built-in Xingce question files:
- data/xingce/zhenti/*.json (32 year pools, ~4854 unique Qs)
- data/xingce/{politics_zj,changshi_zj,verbal,logic,quant,data_analysis,guokao_2027}.json
Strictly conforms subModule to data/taxonomy.json, strips noisy paper-name tags
(e.g. '2027国考行政执法', '2027浙江'), and populates clean exam-point tags.
"""
import glob
import json
import os
import re
from collections import Counter

ROOT = r"e:\Projects\gongkao-main\gongkao"
TAX_PATH = os.path.join(ROOT, "data", "taxonomy.json")

with open(TAX_PATH, "r", encoding="utf-8") as f:
    TAX = json.load(f)

XC_DOM = next(d for d in TAX["domains"] if d["id"] == "xingce")
VALID_SUBS = {m["name"]: set(s["name"] for s in m.get("subModules", [])) for m in XC_DOM["modules"]}
ALIAS_MAP = {}
for m in XC_DOM["modules"]:
    amap = {}
    for s in m.get("subModules", []):
        amap[s["name"]] = s["name"]
        for al in s.get("aliases", []):
            amap[al] = s["name"]
    ALIAS_MAP[m["name"]] = amap

NOISY_TAG_RE = re.compile(r"^(?:20\d{2}\s*(?:国考|省考|联考|行政执法|副省|地市|北京|天津|河北|山西|内蒙古|辽宁|吉林|黑龙江|上海|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|广西|海南|重庆|四川|贵州|云南|西藏|陕西|甘肃|青海|宁夏|新疆|深圳|广州).*|(?:浙江|国考|福建|北京|上海|江苏|广东|山东|四川)行测.*)$")


TAG_CANON_MAP = {
    "和差倍比问题": "和差倍比",
    "经济利润问题": "经济利润",
    "工程": "工程问题",
    "行程": "行程问题",
    "平面几何": "几何公式类-平面图形",
    "立体几何": "几何公式类-立体图形",
    "容斥问题": "容斥原理",
    "最值与构造": "最值问题",
    "周期日期": "周期问题",
    "基础排列组合": "排列组合",
    "给情况求概率": "概率问题",
    "给概率求概率": "概率问题",
    "现期与基期": "基期与现期",
    "简单计算与比较": "简单计算",
    "综合判断": "综合分析",
    "细节理解": "细节判断",
    "细节判断题": "细节判断",
    "语句排序题": "语句排序",
    "接语选择题": "接语选择",
    "标题填入题": "标题填入",
    "实词成语辨析": "逻辑填空",
    "词语填空": "逻辑填空",
    "牛吃草": "牛吃草问题",
}

# 资料分析材料形态标签不属于考点（避免挤占高频考点标签位）
SKIP_MATERIAL_TAGS = {"综合资料", "文字资料", "统计表", "统计图"}


def clean_existing_tags(tags):
    out = []
    for t in (tags or []):
        s = str(t or "").strip()
        if not s or NOISY_TAG_RE.match(s) or s in SKIP_MATERIAL_TAGS:
            continue
        s = TAG_CANON_MAP.get(s, s)
        if s not in out:
            out.append(s)
    return out


def infer_sub_from_keypoints(module, keypoints):
    """优先依据粉笔官方 keypoints 反向精准映射标准二级模块"""
    amap = ALIAS_MAP.get(module) or {}
    for kp in (keypoints or []):
        k = str(kp or "").strip()
        if not k or k in SKIP_MATERIAL_TAGS:
            continue
        if k in amap:
            return amap[k]
        for alias, canon in amap.items():
            if len(alias) >= 2 and alias in k:
                return canon
    return ""


def classify_politics(stem, analysis):
    txt = stem + "\n" + analysis
    if re.search(r"马克思|唯物|辩证|矛盾|量变|质变|实践|真理|生产力|生产关系|经济基础|上层建筑|哲学|剩余价值|资本论", txt):
        return "马克思主义", ["马克思主义哲学"]
    if re.search(r"党史|党的历史|党章|党纪|从严治党|党建|党性|党内法规|民主集中制|遵义会议|延安|井冈山|古田|红军|长征", txt):
        return "党史党建", ["党史党建"]
    if re.search(r"二十大|二十届|全会|习近平|新思想|中国式现代化|高质量发展|新质生产力|两个确立|五位一体|四个全面|共同富裕|美丽中国|双碳", txt):
        return "新思想", ["新思想"]
    if re.search(r"202[4567]年|会议|文件|规划|纲要|条例|宣言|会晤|全球安全倡议|外交|联合国|政府工作报告", txt):
        return "时事政治", ["时事政治"]
    return "新思想", ["新思想"]


def classify_changshi(stem, analysis):
    txt = stem + "\n" + analysis
    tags = []
    # 1. 法律常识
    if re.search(r"《[^》]*(?:法|法典|条例|规定|办法|诉讼)》|宪法|民法典|刑法|行政处罚|行政许可|行政复议|行政诉讼|著作权|专利|商标|劳动合同|犯罪|违法|管辖|仲裁|法定", txt):
        sub = "法律常识"
        if re.search(r"宪法|人大|政协|国家机构", txt): tags.append("宪法与国家机构")
        elif re.search(r"民法|合同|物权|婚姻|继承|侵权", txt): tags.append("民法")
        elif re.search(r"刑法|犯罪|刑罚|有期徒刑", txt): tags.append("刑法")
        elif re.search(r"行政|处罚|许可|复议|诉讼|监管", txt): tags.append("行政法")
        else: tags.append("法律常识")
        return sub, tags[:2]
    # 2. 经济管理
    if re.search(r"GDP|CPI|PPI|通货膨胀|通货紧缩|货币政策|财政政策|利率|汇率|关税|顺差|逆差|贸易|股票|债券|基金|社保|医保|公积金|养老保险|市场失灵|机会成本|边际|基尼系数|恩格尔|民营经济|长期护理保险", txt):
        sub = "经济管理"
        if re.search(r"货币|财政|利率|汇率|通胀|GDP|顺差|贸易", txt): tags.append("宏观经济")
        elif re.search(r"医保|社保|公积金|养老|护理保险|保障", txt): tags.append("社会保障")
        else: tags.append("经济常识")
        return sub, tags[:2]
    # 3. 地理国情
    if re.search(r"赤道|经度|纬度|节气|气候|季风|洋流|高原|盆地|平原|山脉|河流|湖泊|地震|火山|板块|土壤|植被|太阳|月球|行星|恒星|日食|月食|潮汐|省情|国家公园|湿地|盐度", txt):
        sub = "地理国情"
        if re.search(r"太阳|月球|行星|恒星|日食|月食|天文|火箭|空间站|航天", txt): tags.append("天文地理")
        elif re.search(r"气候|季风|洋流|板块|土壤|地形|高原|盆地", txt): tags.append("自然地理")
        else: tags.append("地理国情")
        return sub, tags[:2]
    # 4. 人文历史
    if re.search(r"朝代|先秦|秦|汉|唐|宋|元|明|清|民国|近代|古籍|诗经|楚辞|唐诗|宋词|典故|成语|书法|绘画|乐器|戏曲|非遗|建筑|园林|石窟|故宫|文物|孔子|孟子|老子|庄子|孙中山|红军|抗战|历史|丝绸之路|科举|美食|民俗", txt):
        sub = "人文历史"
        if re.search(r"诗|词|典故|古籍|文学|成语|乐器|戏曲|书法", txt): tags.append("文学与艺术")
        elif re.search(r"革命|近代|民国|抗战|解放|党史|孙中山|红军", txt): tags.append("近现代史")
        else: tags.append("历史人文")
        return sub, tags[:2]
    # 5. 科技与生活
    if re.search(r"物理|化学|生物|医学|细胞|基因|病毒|细菌|蛋白质|维生素|营养|光学|力学|电学|磁|浮力|牛顿|压强|温度|能源|电池|核聚变|半导体|芯片|人工智能|量子|碳纤维|火箭|卫星|催化剂|合金|纤维|吸附|灭火|急救", txt):
        sub = "科技与生活"
        if re.search(r"细胞|基因|病毒|蛋白|营养|医学|人体|眼睛|植物|动物|农业", txt): tags.append("生物医学")
        elif re.search(r"物理|化学|力|电|光|热|压强|浮力|元素|酸碱|氧化|吸附", txt): tags.append("物理化学")
        else: tags.append("前沿科技")
        return sub, tags[:2]
    return "科技与生活", ["综合常识"]


def classify_verbal(stem, options, has_material):
    tags = []
    if has_material:
        tags.append("篇章阅读")
    opt_texts = [str(o.get("text", "")).strip() for o in (options or [])]
    avg_opt_len = sum(len(t) for t in opt_texts) / max(1, len(opt_texts))

    if re.search(r"重新排列|语序正确|排序正确", stem):
        tags.append("语句排序")
        return "语句排序", tags[:2]

    if re.search(r"(?:依次)?填入[画划]横线部分|填入文中[画划]横线", stem):
        if avg_opt_len <= 11 and not any("，" in t or "。" in t for t in opt_texts):
            tags.append("逻辑填空")
            return "逻辑填空", tags[:2]
        else:
            tags.append("语句填空")
            return "语句填空与接语", tags[:2]

    if re.search(r"接下来最(?:可能|不可能)|下文最可能", stem):
        tags.append("接语选择")
        return "语句填空与接语", tags[:2]

    if re.search(r"最适合放在文中哪个位置|填入文中[①②③④]", stem):
        tags.append("语句填空")
        return "语句填空与接语", tags[:2]

    if re.search(r"意在说明|主要说明|主要介绍|主要强调|主要讲述|核心思想|主旨|概括|重在说明|想要表达|最恰当的标题|文章标题|论文标题|中心意思|主要解释|从哪个角度", stem):
        if re.search(r"标题", stem):
            tags.append("标题填入")
        else:
            tags.append("中心理解")
        return "中心理解", tags[:2]

    if re.search(r"相符|不相符|说法正确|说法错误|不符合这段文字|可以推出|没有提及|未提及|文中提到|印证|理解正确|理解错误|不能直接解释|归纳为", stem):
        tags.append("细节判断")
        return "细节判断", tags[:2]

    tags.append("中心理解")
    return "中心理解", tags[:2]


def classify_logic(stem, options, stem_images, analysis):
    txt = stem + "\n" + analysis
    tags = []
    # 1. 定义判断
    if re.search(r"根据上述定义|属于上述定义|符合上述定义|不符合上述定义", stem):
        tags.append("定义判断")
        return "定义判断", tags
    # 2. 图形推理
    if stem_images or re.search(r"填入问号处|呈现一定的规律性|六个图形分为两类|外表面展开图|多面体|三视图|左视图|主视图|俯视图|截面|拼合而成|纸盒|折成", stem):
        if re.search(r"正方体|纸盒|展开图|多面体|立体|三视图|左视图|主视图|俯视图|截面|魔方|拼合", txt):
            if re.search(r"正方体|纸盒|展开图", txt): tags.append("六面体")
            elif re.search(r"视图", txt): tags.append("三视图")
            elif re.search(r"截面", txt): tags.append("立体截面")
            elif re.search(r"多面体|拼合", txt): tags.append("立体拼合")
            else: tags.append("空间重构")
            return "空间图推", tags[:2]
        else:
            if re.search(r"对称", analysis): tags.append("对称性")
            elif re.search(r"笔画|一笔画", analysis): tags.append("笔画数")
            elif re.search(r"面|封闭空间", analysis): tags.append("面数量")
            elif re.search(r"平移|旋转|翻转", analysis): tags.append("位置规律")
            elif re.search(r"叠加|求同|求异|遍历", analysis): tags.append("样式规律")
            else: tags.append("平面图推")
            return "平面图推", tags[:2]
    # 3. 类比推理
    if re.search(r"对于\s*[（(]\s*[）)]\s*相当于|[:：].*[:：]", stem) and len(stem) <= 65:
        tags.append("类比推理")
        return "类比推理", tags
    if len(stem) <= 35 and ("：" in stem or ":" in stem):
        tags.append("类比推理")
        return "类比推理", tags
    # 4. 逻辑判断
    if re.search(r"削弱|质疑|反驳|驳斥", stem):
        tags.append("论证削弱")
    elif re.search(r"支持|加强|赞同", stem):
        tags.append("论证加强")
    elif re.search(r"前提|假设", stem):
        tags.append("前提假设")
    elif re.search(r"解释", stem):
        tags.append("原因解释")
    elif re.search(r"逻辑漏洞|论证方式|推理方式|评价", stem):
        tags.append("平行与评价")
    elif re.search(r"猜测|真话|假话|全对|对一半|只有一人|说真话", txt):
        tags.append("真假推理")
    elif re.search(r"如果.*那么|只有.*才|除非.*否则|只要.*就|不能推出", txt):
        tags.append("翻译推理")
    elif re.search(r"值班|排名|名次|安排|岗位|景点|座位|配对|依次", txt):
        tags.append("组合排列")
    else:
        tags.append("日常结论")
    return "逻辑判断", tags[:2]


def classify_quant(stem, options, analysis):
    txt = stem + "\n" + analysis
    tags = []
    # 1. 数字推理
    if re.search(r"填入括号|缺失的数字|^\s*[\d\-/]+[\s,，、]+[\d\-/]+[\s,，、]+[\d\-/]+", stem):
        return "数字推理", ["数字推理"]
    # 2. 工程问题
    if re.search(r"工程队|施工|完工|合作.*天|单独完成|效率|工作量|加工.*零件|生产.*任务|修一条|挖一条", stem):
        return "工程问题", ["工程问题"]
    # 3. 行程问题
    if re.search(r"速度|匀速|加速|追上|相遇|相向|同向|出发|往返|航行|顺水|逆水|公里/小时|千米/小时|米/秒|跑道|环形|火车过桥|钟表|时针|分针", stem):
        if re.search(r"钟表|时针|分针", stem):
            tags.append("钟表问题")
        elif re.search(r"追上|相遇|相向|同向", stem):
            tags.append("相遇追及")
        else:
            tags.append("行程问题")
        return "行程问题", tags[:2]
    # 4. 经济利润
    if re.search(r"定价|售价|成本|利润|打[一二三四五六七八九十\d]+折|降价|涨价|促销|折扣|盈利|亏损|销售额|补贴|报酬|合同额|单价", stem):
        return "经济利润", ["经济利润"]
    # 5. 概率问题 vs 排列组合（按粉笔拆分为独立二级模块）
    if re.search(r"概率|随机抽取.*(?:同|不同|都|至少|恰)|投掷|骰子|比赛.*获胜", stem):
        return "概率问题", ["概率问题"]
    if re.search(r"多少种.*(?:可能|方法|方案|选法|排法|组合)|随机选择|选派|排列|至少.*相邻|不相邻", stem):
        return "排列组合", ["排列组合"]
    # 6. 几何问题
    if re.search(r"三角形|正方形|长方形|矩形|圆形|圆柱|圆锥|球体|正方体|长方体|梯形|菱形|面积|体积|周长|边长|半径|直径|对角线|直角|中点|棱长|表面积|正上方", stem):
        if re.search(r"圆柱|圆锥|正方体|长方体|球体|体积|表面积|棱长", stem):
            tags.append("几何公式类-立体图形")
        else:
            tags.append("几何公式类-平面图形")
        return "几何问题", tags
    # 7. 最值问题
    if re.search(r"至少.*(?:才能保证|需要|多少)|至多|最大(?:值|利润|面积|可能)|最小(?:值|可能)|最多.*多少|最少.*多少|排名第", stem):
        if re.search(r"才能保证", stem): tags.append("最不利构造")
        elif re.search(r"最大利润|统筹|最优", txt): tags.append("统筹优化")
        else: tags.append("最值问题")
        return "最值问题", tags
    # 8. 容斥原理
    if re.search(r"既.*又|都参加|都不|容斥|三集合|两集合", txt):
        return "容斥原理", ["容斥原理"]
    # 9. 年龄与周期
    if re.search(r"年龄|岁|哪一年.*岁", stem):
        return "年龄与周期", ["年龄问题"]
    if re.search(r"星期|周[一二三四五六日]|闰年|平年|每隔.*天|每\d+天|几月几日|8月.*哪天|周期", stem):
        return "年龄与周期", ["周期问题"]
    # 10. 数列与杂题（等差/等比/溶液/植树/方阵/牛吃草）
    if re.search(r"牛吃草|抽水机|检票口|同时放水|草场.*匀速生长", txt):
        return "数列与杂题", ["牛吃草问题"]
    if re.search(r"浓度|溶液|饱和|蒸发|加水|盐水|酒精|氯化钾", stem):
        return "数列与杂题", ["溶液问题"]
    if re.search(r"等差|等比|数列|植树|方阵", txt):
        return "数列与杂题", ["数列问题"]
    # 11. 默认归入和差倍比
    return "和差倍比", ["和差倍比"]


def classify_data_analysis(stem, analysis):
    txt = stem + "\n" + analysis
    if re.search(r"能够从上述资料中推出|不能从上述资料中推出|下列说法正确|下列说法错误|以下说法正确|以下说法错误|无法从上述资料中推出|能够推出的是", stem):
        return "综合分析", ["综合分析"]
    if re.search(r"占.*比重|比重.*(?:上升|下降|高|低|变化)|饼图|占比关系", stem):
        if re.search(r"比上年|上升|下降|百分点", stem):
            return "比重问题", ["两期比重"]
        return "比重问题", ["现期比重"]
    if re.search(r"平均每|场均|月均|日均|均价|人均|是多少倍|的多少倍|约为.*倍", stem):
        if "倍" in stem:
            return "平均数与倍数", ["倍数计算"]
        return "平均数与倍数", ["平均数"]
    if re.search(r"同比增[长加]了?多少|环比增量|同比增量|增量最大|增量最小|增加了\s*[（(]|减少了\s*[（(]|增量约|比.*增加了.*(?:亿|万|个|人|吨)", stem):
        return "增长量", ["一般增长量"]
    if re.search(r"增速最快|增速最慢|增长率|同比增速|环比增速|增速比|增幅|下降了.*%|增长了.*%|同比（\s*）", stem):
        if re.search(r"间隔|两年|比20\d{2}年", txt):
            return "增长率", ["间隔增长率"]
        return "增长率", ["一般增长率"]
    if re.search(r"基期|上年同期|20(?:1\d|2[0-5])年.*(?:出口额|收入|产量|总量|花费|装机量|人数)", stem) and re.search(r"基期|÷\s*\(1[+-]", analysis):
        return "基期与现期", ["基期量"]
    if re.search(r"从小到大|从大到小|最高的是|最低的是|最大的是|最小的是|差值最小|差值最大|有几个|变化趋势|柱状图|折线图|之和|总和|比.*高|比.*低", stem):
        return "简单计算", ["简单计算"]
    return "基期与现期", ["基期与现期"]


def process_question(q):
    mod = q.get("module", "")
    stem = str(q.get("stem", "") or "")
    analysis = str(q.get("analysis", "") or "")
    options = q.get("options") or []
    stem_images = q.get("stemImages") or []
    has_mat = bool(q.get("material") or q.get("materialId"))

    # 1. 优先用粉笔官方 keypoints（以及已有 tags）映射到标准粉笔二级模块
    raw_kps = q.get("keypoints") or []
    old_tags = clean_existing_tags(q.get("tags"))
    kp_sub = infer_sub_from_keypoints(mod, list(raw_kps) + list(q.get("tags") or []))

    # 2. 兼容已有 subModule 别名归一化
    cur_sub = str(q.get("subModule", "") or "").strip()
    if cur_sub and mod in ALIAS_MAP and cur_sub in ALIAS_MAP[mod]:
        cur_sub = ALIAS_MAP[mod][cur_sub]
    elif cur_sub and cur_sub not in VALID_SUBS.get(mod, set()):
        cur_sub = ""

    new_sub = kp_sub or cur_sub
    new_tags = []

    if mod == "政治理论":
        s, t = classify_politics(stem, analysis)
        new_sub = kp_sub or cur_sub or s
        new_tags = t
    elif mod == "常识判断":
        s, t = classify_changshi(stem, analysis)
        new_sub = kp_sub or cur_sub or s
        new_tags = t
    elif mod == "言语理解与表达":
        s, t = classify_verbal(stem, options, has_mat)
        new_sub = kp_sub or (cur_sub if cur_sub in VALID_SUBS["言语理解与表达"] else "") or s
        new_tags = t
    elif mod == "判断推理":
        s, t = classify_logic(stem, options, stem_images, analysis)
        new_sub = kp_sub or cur_sub or s
        new_tags = t
    elif mod == "数量关系":
        s, t = classify_quant(stem, options, analysis)
        new_sub = kp_sub or cur_sub or s
        new_tags = t
    elif mod == "资料分析":
        s, t = classify_data_analysis(stem, analysis)
        new_sub = kp_sub or cur_sub or s
        new_tags = t

    # 优先保留粉笔官方规范化考点标签，去重合并
    merged_tags = clean_existing_tags(raw_kps)
    for tg in old_tags + new_tags:
        if tg and tg not in merged_tags:
            merged_tags.append(tg)
    q["subModule"] = new_sub
    q["tags"] = merged_tags[:3]
    return mod, new_sub


def safe_write_json(fp, data, pretty=False):
    import time
    tmp = fp + ".tmp"
    for attempt in range(5):
        try:
            with open(tmp, "w", encoding="utf-8") as f:
                if pretty:
                    json.dump(data, f, ensure_ascii=False, indent=2)
                else:
                    json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
            os.replace(tmp, fp)
            return
        except OSError:
            if attempt == 4:
                raise
            time.sleep(0.15 * (attempt + 1))


def main():
    stats = Counter()
    total = 0

    # 1. 7 份核心单卷
    single_files = [
        "politics_zj.json", "changshi_zj.json", "verbal.json",
        "logic.json", "quant.json", "data_analysis.json", "guokao_2027.json"
    ]
    for fn in single_files:
        fp = os.path.join(ROOT, "data", "xingce", fn)
        if not os.path.exists(fp):
            continue
        with open(fp, "r", encoding="utf-8") as f:
            d = json.load(f)
        for q in d.get("questions", []):
            mod, sub = process_question(q)
            stats[(mod, sub)] += 1
            total += 1
        safe_write_json(fp, d, pretty=True)

    # 2. 真题年度池 data/xingce/zhenti/*.json
    pool_files = sorted(glob.glob(os.path.join(ROOT, "data", "xingce", "zhenti", "*.json")))
    curated_re = re.compile(r"^(?:gk|zj|fj)_(?:201[7-9]|202[0-7])\.json$")
    for fp in pool_files:
        bn = os.path.basename(fp)
        with open(fp, "r", encoding="utf-8") as f:
            d = json.load(f)
        for q in d.get("questionsById", {}).values():
            mod, sub = process_question(q)
            stats[(mod, sub)] += 1
            total += 1
        safe_write_json(fp, d, pretty=bool(curated_re.match(bn)))

    # 3. 粉笔模考卷 data/xingce/mocks/*.json（同步对齐新二级模块并去重标签）
    mock_files = sorted(glob.glob(os.path.join(ROOT, "data", "xingce", "mocks", "*.json")))
    for fp in mock_files:
        with open(fp, "r", encoding="utf-8") as f:
            d = json.load(f)
        for q in d.get("questions", []):
            mod, sub = process_question(q)
            stats[(mod, sub)] += 1
            total += 1
        safe_write_json(fp, d, pretty=False)

    print(f"Aligned {total} Xingce questions across {len(single_files) + len(pool_files) + len(mock_files)} files.\n")
    by_mod = {}
    for (mod, sub), cnt in sorted(stats.items()):
        by_mod.setdefault(mod, []).append((sub or "(无二级/其他)", cnt))
    for mod, pairs in by_mod.items():
        print(f"【{mod}】({sum(c for _, c in pairs)} 题):")
        print("  " + " | ".join(f"{s}: {c}" for s, c in pairs))


if __name__ == "__main__":
    main()

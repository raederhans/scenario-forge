# 地块的地理分区与数据年份

## 跨省、州的上级分区

美国、加拿大、日本、巴西保留原有的默认层级。快速填色可以显式选用下列更大范围，领土工具按当前归属筛选。大区只登记下属分组，用剧本切分、合并后的成员展开。缺失下属分组时禁用不完整的大区。

| 范围 | 口径 | 说明 |
| --- | --- | --- |
| 美国 | [人口普查局分区表，第 2 页](https://www2.census.gov/geo/pdfs/maps-data/maps/reference/us_regdiv.pdf#page=2) | 50 州及哥伦比亚特区分属 9 个分区、4 个大区。哥伦比亚特区属于南大西洋分区。 |
| 加拿大 | [加拿大统计局 SGC 2021](https://www.statcan.gc.ca/en/subjects/standard/sgc/2021/introduction) | 10 省和 3 个地区按省区代码首位划为 6 组。 |
| 日本 | [日本学生支援机构地方分组](https://www.studyinjapan.go.jp/en/why/47prefectures/) | 47 都道府县分为 8 组。三重县属近畿，山梨县属中部，冲绳与九州同组。 |
| 巴西 | [巴西地理统计局地理框架](https://www.ibge.gov.br/apps/quadrogeografico/pdf/qg_2023_010_GrandReg.pdf#page=2) | 26 州和联邦区分属 5 个地理大区，联邦区在中西部。 |

阿尔及利亚、埃及、突尼斯、不丹、伊拉克和约旦另见[分区补充表](parcel-additional-regions.zh-CN.md)。

## 地理和统计分组

快速填色和领土面板采用下列六套有明确年份的地理、调查或规划分区。年份说明分区依据，剧本年份和地图省界可以不同。分区只决定可同时选择的地块，不指定所有权、控制权或历史管辖。剧本自带分区、禁用规则和既有的原地块操作优先。选择带年份的层级可以查看更大范围，快速填色仍按剧本的开局归属截取，领土面板按当前归属截取。

## 依据与地块版本

| 国家 | 基础地块 / 组 | 分区依据 | 地块与别名核对 |
| --- | ---: | --- | --- |
| 越南 | 63 / 6 | [国会第 81/2023/QH15 号决议第 3 条，PDF 第 7 页](https://datafiles.chinhphu.vn/cpp/files/vbpq/2023/01/81-qh.signed.pdf#page=7) | 采用决议列出的 63 省市。广宁省归红河三角洲。保留旧省界与承天顺化省名称。 |
| 阿富汗 | 34 / 8 | [2016–17 年生活状况调查贫困报告表 1](https://documents1.worldbank.org/curated/en/451111535402851523/pdf/AUS0000426-REVISED-ALCS-Poverty-Chapter-upload-v2.pdf#page=4) | 采用调查统计区。表中的 Panjsher、Daykundi 和 Orozgan 分别对应潘杰希尔、代孔迪和乌鲁兹甘。 |
| 韩国 | 17 / 7 | [韩国银行 2024 年地区经济报告，第 I 节](https://www.bok.or.kr/portal/bbs/P0002507/view.do?menuNo=200069&nttId=10088793)和[韩国统计机关忠清圈人口表，PDF 第 10 页](https://sri.kostat.go.kr/boardDownload.es?bid=5189&list_no=442571&seq=1#page=10) | 世宗 KOR-5129 归忠清圈。大邱庆北圈包含大邱和庆尚北道。江原、济州各自成区。 |
| 老挝 | 17 / 3 | [老挝统计局 2023 年鉴表 73，PDF 第 110 页](https://nipn.lsb.gov.la/wp-content/uploads/2025/02/Final_Yearbook_2023.pdf#page=110) | 万象市 LAO-3283 与万象省 LAO-3284 同属中部。底图未单列[赛松本省](https://kpl.gov.la/En/detail.aspx?id=19947)，其[原属万象省和川圹省的区域](https://international.ipums.org/international-action/variables/GEO1_LA)也都在中部。 |
| 蒙古 | 22 / 7 | [2024 年第 64 号决议](https://legalinfo.mn/mn/detail?lawId=17140840374051&show=)和[国会通过决议时公布的七区成员表](https://www.parliament.mn/nn/62544/) | 乌兰巴托 MNG-3331 单列，卫星城沿用所在一级地块。北部和戈壁各自成区。 |
| 柬埔寨 | 24 / 4 | [2013 年农业普查最终报告第 2 章，PDF 第 23 页](https://nis.gov.kh/nis/CAC2013/Final_Report_En.pdf#page=23) | 旧磅湛 KHM-1784 包含后来分出的特本克蒙，普查将两省都列入平原区。拜林和奥多棉吉按普查归洞里萨湖区。 |

## 如何复核

[成员表](../map_builder/quick_fill_regional_series.py)按国家前缀和数字后缀记录 Natural Earth 的 `adm1_code`。例如越南的 460 和 4600 分别对应海阳省和海防市。生成时将成员表与项目的基础政治地块逐一核对，拒绝缺项、重号及废弃编号。对剧本二次切分，运行时沿用清单中明确记录的父子关系。越南和韩国的额外填隙面没有对应的行政编号，不按邻接关系归组。

Natural Earth 的名称字段存在几处误标。越南按省码和[独立一级边界](https://www.geoboundaries.org/api/current/gbOpen/VNM/ADM1/)复核，VNM-451 对应Bắc Kạn（VN-53），VNM-461 对应兴安省（Hưng Yên，VN-66），VNM-497 对应同奈省（Đồng Nai，VN-39）。阿富汗按[独立一级边界](https://www.geoboundaries.org/api/current/gbOpen/AFG/ADM1/)复核，AFG-1753 对应代孔迪，AFG-1752 对应乌鲁兹甘，AFG-1769 对应潘杰希尔，AFG-1772 对应帕尔旺。复核只用于确认分区成员，保留存档使用的地块编号和原边界。

运行 `python tools/build_quick_fill_hierarchy.py --check` 检查已生成的层级，运行 `node tools/audit_quick_fill.mjs` 复核各剧本的实际可选范围。两项检查都使用仓库内的固定数据。

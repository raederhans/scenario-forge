# 地块分区补充表

这六套分区覆盖 147 个基础地块，提供 32 组地理选择。选择范围还会受剧本归属和工具规则限制，详见[分区使用说明](parcel-regions.zh-CN.md)。每个名称里的年份标明调查或研究依据，无法用来推断历史归属。

## 版次与来源

| 国家 | 地块 / 分组 | 分区依据 | 地图中的名称与边界 |
| --- | ---: | --- | --- |
| 阿尔及利亚 | 48 / 9 | [2019 年 MICS 报告，PDF 第 759 页](https://www.unicef.org/algeria/media/1441/file/Enqu%C3%AAte%20par%20Grappes%20%C3%A0%20Indicateurs%20Multiples%20%28MICS6%29%202019.pdf#page=759)列出的法定规划区 | 使用报告所列的 48 省边界。保留南部三个规划区，地图的 Tamanghasset 对应 Tamanrasset。 |
| 埃及 | 26 / 4 | [2000 年人口与健康调查，PDF 第 24 页地图和图例](https://dhsprogram.com/pubs/pdf/fr117/fr117.pdf#page=24) | 图例将卢克索市列入基纳省。地图上卢克索市中心位于 Qina（EGY-1551），与图例中的 Qena 对应。 |
| 突尼斯 | 23 / 7 | [国家统计局 2021 年地区核算方法 A.1.2](https://www.ins.tn/sites/default/files/2021-06/Les%20comptes%20r%C3%A9gionaux%20Tunisiens%20%28note%20methodologique%29.pdf#page=3) | 统计表列 24 省，地图没有单独的 Ariana 面。阿里亚纳市中心落在 Manubah（TUN-102）内，两地均属大突尼斯。此组只纳入地图已有的三个地块。 |
| 不丹 | 20 / 4 | [国家统计局基于 2025 年劳动力调查的迁移研究，表 1](https://nsb.gov.bt/wp-content/uploads/2026/09/Internal-Migration.pdf#page=9) | 旧名 Geylegphug、Chirang、Samchi 分别对应 Sarpang、Tsirang、Samtse。Tongsa 对应 Trongsa，Shemgang 对应 Zhemgang。 |
| 伊拉克 | 18 / 5 | [世界银行 2017 年国别研究，正文第 18 页注 3](https://documents.worldbank.org/curated/en/542811487277729890/pdf/IRAQ-SCD-FINAL-cleared-02132017.pdf#page=26) | 按研究中的 18 省分区。At-Ta'mim 对应 Kirkuk，Arbil 对应 Erbil。巴格达单列，未与周边六省合并。 |
| 约旦 | 12 / 3 | [2007 年人口与家庭健康调查，第 1 章](https://dhsprogram.com/pubs/pdf/fr209/fr209.pdf#page=22) | Jarash 与 Ajlun 对应调查里的 Jarash 和 Ajloun。南区的 Tafilah 在调查中写作 Tafielah。 |

## 成员核对

下表顺序与 [分区成员编号](../map_builder/quick_fill_regional_series.py)一致。代码逐组存放 Natural Earth 行政区编号的数字后缀，在构建时合成完整地块 ID。名称仅供查阅，不参与模糊匹配。

| 国家 | 分组与基础地块数 |
| --- | --- |
| 阿尔及利亚 | 北部中区 10、东北部 8、西北部 7、中部高原 3、东部高原 6、西部高原 5、西南部 3、东南部 4、极南部 2 |
| 埃及 | 城市省 4、下埃及 9、上埃及 8、边境省 5 |
| 突尼斯 | 大突尼斯 3、东北部 3、西北部 4、中东部 4、中西部 3、东南部 3、西南部 3 |
| 不丹 | 东部 6、中东部 4、中西部 5、西部 5 |
| 伊拉克 | 库尔德斯坦 3、北部 3、巴格达 1、中部 6、南部 5 |
| 约旦 | 北部 4、中部 4、南部 4 |

运行 `python -m unittest tests.test_additional_regional_series` 核对分区成员、旧地名和来自新边界版本的未知地块。若基础地块换号、缺失或重复，构建会要求复核成员表。重建后用 `python tools/build_quick_fill_hierarchy.py --check` 和 `node tools/audit_quick_fill.mjs` 分别核对资产同步和剧本可选范围。

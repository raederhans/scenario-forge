# 历史剧本国别叙事补充

本批国别档案新增 70 条原创中英双语开局背景和 54 条开局人物小传，集中补足中国地方势力、日本占领政权及 1962 年架空剧本中的区域性政权。背景以地图上的城市、交通和地理环境为入口，介绍开局时点的政治、军事、经济与民众处境。

| 剧本 | 新增背景 | 新增开局小传 | 重点 |
| --- | ---: | ---: | --- |
| 1936 年 1 月 1 日 | 24 | 24 | 四川、云南、两广、华北、陕甘宁青、新疆及蒙古 |
| 1939 年 8 月 14 日 | 21 | 21 | 战时交通与动员、占领区行政、地方力量与抗日根据地 |
| TNO 1962 年 1 月 1 日 | 25 | 9 | 华北、晋陕、东南亚、东欧殖民行政、西伯利亚诸势力 |

以开局地块的归属代码去重，再与生成的人物库中 `stories` 的代码取交集，本批生成后的国别叙事覆盖率由 48/323、44/328、79/226 分别提高至 70/323、63/328、104/226。这里的政权实体包括按地区单独建档的军政机构、殖民地和无统一政府地区。已有的游戏本地化来源章节及 TNO 长篇人物传记保留。

## 资料层次

- 地图范围、开局首脑、政治关系与地名以仓库内各剧本的 `countries.json`、`owners.by_feature.json`、`city_overrides.json` 和 `country_profiles/v1/<剧本>.json` 为准，尤其注意不同剧本中相同代码对应的不同政权。川军防区、抗日根据地及殖民辖区的地图边界为场景表达，不表示当时存在边界清晰的连续行政控制。
- 原版真实历史以 [地方政治档案](../data/scenario-rules/hoi4_dossier/) 和 [人物资料](../data/scenario-rules/hoi4_people/) 为底稿，并结合下列历史资料核对。当年尚未发生的政权合并、战役结局与政治安排不提前写入开局背景。
- TNO 属于架空历史。依据本项目的 [东亚归属规则](../data/scenario-rules/tno_1962.east_asia_ownership.manual.json)、[国家档案配置](../data/scenario-rules/tno_1962.country_profiles.json)、[俄区统一规则](../data/scenario-rules/tno_1962.unification.json) 和游戏人物库中已有的背景资料。以真实地理环境补充地图阅读说明，新增人物经历中明确标注 1962 年职位为本剧本设定。例如华北 NCP、晋陕 SHX 的宗主关系采用本项目的场景规则。奥莫隆、诺里尔斯克归属代码表示无统一政府的地区。

## 主要参考资料

### 四川、云南与广东

- 四川军队整编、1935 年统一省政的财政及军事背景。加州大学公共学术库所收研究 [Under the Gun: Nationalist Military Service and Society in China, 1937–1945](https://escholarship.org/content/qt2j08g4sk/qt2j08g4sk.pdf)，以及川康地方军政与领土边界研究 [The Dispute between Sichuan and Xikang over the Tibetan Kingdom of Trokyap](https://www.degruyterbrill.com/document/doi/10.1515/9789048544905-015/html)。
- 个旧锡产业、滇越铁路与龙云政府推动经济自主的关系。McGrath，[Subverting the French Stranglehold](https://www.ohioacademyofhistory.org/wp-content/uploads/2017/05/McGrath.pdf)。
- 广东陈济棠时期省内治理与政治关系研究。香港大学学术库 [The Experience of Chen Jitang in Guangdong, 1929–1936](https://hub.hku.hk/bitstream/10722/48598/1/65833.pdf)。
- 1939 年中国西南国际运输线的背景。新加坡国家图书馆 [Overseas Chinese Contribution in the 2nd Sino-Japanese War](https://biblioasia.nlb.gov.sg/chapters-of-asia/chapters-on-asia-2014-storm-in-shuang-lin-monastery-overseas-chinese-contribution-in-the-2nd-sino-japanese-war/)，以及 [国立西南联大旧址资料](https://www.xinhuanet.com/english/2020-01/22/c_138726875.htm)。

### 华北、华中与华南的占领政权

- 美国国务院历史档案 FRUS 收录的 [1935 年华北政局](https://history.state.gov/historicaldocuments/frus1935v03/d474)、[1935 年冀察政务委员会筹建](https://history.state.gov/historicaldocuments/frus1935v03/d445)、[1936 年冀东走私与海关收入](https://history.state.gov/historicaldocuments/frus1936v04/d131)。
- [1938 年维新政府成立](https://history.state.gov/historicaldocuments/frus1938v03/d138)、[1939 年 7 月华北外汇与进出口管制](https://history.state.gov/historicaldocuments/frus1939v03/d408)、[1939 年北平联银券与金融机构报告](https://history.state.gov/historicaldocuments/frus1939v03/d350)、[1939 年长江航运管制](https://history.state.gov/historicaldocuments/frus1939v03/d766)和[1939 年海南岛登陆报告](https://history.state.gov/historicaldocuments/frus1939v03/d95)。
- 王荫泰的真实生涯参考法国 ENPChina 项目的 [Biographical Dictionary of Occupied China](https://bdoc.enpchina.eu/bios/wang-yintai/)。

### 西北运输与国际政权

- 1930 年代新疆与苏联的贸易、交通及财政关系。Central Asian Affairs [Soviet Aid to Xinjiang](https://backoffice.biblio.ugent.be/download/7043477/7043478)，以及学术论文 [Energy, Labor, and Soviet Aid: China's Northwest Highway, 1937–1941](https://journals.sagepub.com/doi/full/10.1177/00977004231203897)。
- 卡德纳斯的土地及石油政策。Oxford Research Encyclopedia [Lázaro Cárdenas and Cardenismo](https://academic.oup.com/edited-volume/61800/chapter-abstract/546343966)，墨西哥政府 [Lázaro Cárdenas y la Expropiación Petrolera](https://www.sitios.segob.gob.mx/es/FomentoCivico/Lazaro_Cardenas_y_la_Expropiacion_Petrolera)。
- 罗马尼亚的经济与外交。国际联盟条约集中的 [1939 年 3 月 23 日德国与罗马尼亚经济协定](https://treaties.un.org/doc/Publication/UNTS/LON/Volume%20199/v199.pdf#page=82)及[英国议会 1939 年 3 月 27 日讨论记录](https://hansard.parliament.uk/commons/1939-03-27/debates/a96c675f-f884-4cc5-b8fe-85607e24495e/EuropeanSituation)。

### TNO 人物的现实历史背景

这些资料用于核定真实生涯中的职位以及殖民统治历史。剧本中 1962 年任命延续和政治归属采用场景设定。

- 德国东部殖民行政机构和专员职务。[奥尔登堡大学 Ostland 研究词条](https://ome-lexikon.uni-oldenburg.de/en/regions/reich-commissariat-ostland)、[Generalbezirk Estland](https://encyclopaedia-gsr.eu/lemma/generalbezirk-estland-en-1-0/)及[库尔特·冯·戈特贝格传记](https://www.deutsche-biographie.de/gnd12435047X.html#dbocontent)。
- 意大利在利比亚的殖民行政与安杰洛·皮乔利的教育及宣传职务。[Italian Fascism, Messianic Eschatology and the Representation of Libya](https://www.tandfonline.com/doi/full/10.1080/14690764.2010.499667)。
- 日本殖民官员田中武雄与长谷川清的职务分别参考东京大学亚洲研究图书馆 [The Tanaka Takeo Photo Collection](https://u-parl.lib.u-tokyo.ac.jp/english/tanaka-takeo)和[长谷川清总督相关档案](https://aa.archives.gov.tw/ELK/SearchDetailed?SystemID=MDAwNTkxMDYwMw%3D%3D)。

## 维护

双语入口在 [country_stories](../data/scenario-rules/country_stories/) 中。生成器以国家代码为键，用编辑段落补充开局简介，并保留可读的原有故事章节。生成流程见 [国家档案维护说明](country-dossier.zh-CN.md)。

## 档案地图地点

各剧本国别故事的顶层 `places` 为开局介绍补充地图入口。70 条本批新增背景全部有两个地点。连同既有介绍，1936 年有 33 组，1939 年有 30 组，TNO 1962 年有 31 组，现代世界有 6 组，共 100 组、200 个定位点。四个剧本的简介所列主要势力均有对应入口。[1919 年简报](rcw-1919-briefings.zh-CN.md)单独维护。

- 优先取仓库的 [城市位置](../data/world_cities.geojson)、各剧本 `city_overrides.json` 中的名称与地点提示，并采用各剧本 `runtime_topology.topo.json` 和 `owners.by_feature.json` 检查位置。涉及香港的两条记录采用项目内香港岛的城市点，以贴合实际地块。县域或旗地入口（如阜平县境、涉县境内、苏尼特右旗）使用项目对应地块内部的代表点，其名称明确表示区域，避免被误认为精确的历史驻地。
- 个别不在项目城市点集中的地名补充公共地理来源。百灵庙见 [Getty TGN](https://www.getty.edu/vow/TGNFullDisplay?english=Y&find=&nation=&place=&subjectid=1067543)，理塘县城见 [Mapcarta · Litang](https://mapcarta.com/Litang)，于田绿洲见 [Keriya Town](https://en.wikipedia.org/wiki/Keriya_Town)，雁门关见 [Mapcarta · Yanmen Pass](https://mapcarta.com/15919936)。
- 哈拉哈河定位点使用 1939 年夏季冲突地带约东经 118.59°、北纬 47.73° 的位置。[争夺区示意坐标](https://en.wikipedia.org/wiki/Battles_of_Khalkhin_Gol) 与美国陆军历史研究中的 [1939 年 8 月战区地图](https://www.govinfo.gov/content/pkg/GOVPUB-D110-PURL-LPS58664/pdf/GOVPUB-D110-PURL-LPS58664.pdf#page=75) 互参。1936 年档案只使用该地的东部边境地理意义，1939 年 8 月 14 日档案描述正在发生的冲突。
- 定位点可属于其他 tag，例如 1936 年蒙古地方自治政务委员会在正文中的百灵庙位于剧本邻近旗地，1939 年山西档案链接失守的太原。四川防区、跨政权运输路线、争议地区和 TNO 架空殖民环境仅作读图说明，不据此认定当时的精确统治边界。当前城市坐标用于定位历史地名，不能代表当时城市范围或人口。

# 历史城市短笺

城市档案中的短笺根据开局剧本和稳定城市编号读取。每条有中文和英文各一段，重点说明在该时点城市与周围政权、交通、地理及正在发生的历史之间的联系。

| 开局 | 日期 | 已收录 | 主要地区 |
| --- | --- | ---: | --- |
| 原版 1936 | 1936 年 1 月 1 日 | 16 | 中欧、中国 |
| 原版 1939 | 1939 年 8 月 14 日 | 16 | 中欧、抗战时期中国 |
| TNO | 1962 年 1 月 1 日 | 17 | 亚特兰托帕、欧亚占领区、广东国、俄国势力和太平洋 |
| 俄国内战 | 1919 年 10 月 15 日 | 20 | 莫斯科以南、彼得格勒、乌拉尔、西伯利亚和远东 |
| 现代世界 | 2026 年 1 月 1 日 | 11 | 日本太平洋及濑户内交通走廊 |

## 数据依据

城市位置和编号取自 [世界城市资料](../data/world_cities.geojson)。各剧本的 `manifest.json` 确定开局日期，`city_overrides.json` 确定当时显示的名称、宿主地块与隐藏状态，`owners.by_feature.json` 和 `countries.json` 提供本图开局的归属。俄国内战中的方面军及地区军政实体按本图的开局范围描述。

- [1936 年剧本](../data/scenarios/hoi4_1936/)
- [1939 年剧本](../data/scenarios/hoi4_1939/)
- [TNO 1962 年剧本](../data/scenarios/tno_1962/)
- [1919 年俄国内战剧本](../data/scenarios/rcw_1919/)
- [现代世界剧本](../data/scenarios/modern_world/)

## 史实参考

下列来源用于核对书签日期之前已经发生的事件。地图归属以项目剧本数据为准，对具体开局的归属推断在短笺内使用「本图」「剧本」「开局」等表述。

### 中欧，1936 年及 1939 年

- 柏林的纳粹统治和 1935 年犹太人公民权利被剥夺。美国大屠杀纪念馆 [《纽伦堡法》](https://encyclopedia.ushmm.org/content/en/article/nuremberg-laws) 与 [《纳粹统治和国防军时间线》](https://encyclopedia.ushmm.org/content/en/article/timeline-of-the-german-military-and-the-nazi-regime)。
- 奥地利 1934 年的政治危机、1938 年吞并，以及 1939 年捷克地区被占领的背景。美国大屠杀纪念馆 [《纳粹领土扩张与德奥合并》](https://encyclopedia.ushmm.org/content/en/article/nazi-territorial-aggression-the-anschluss)。
- 但泽自由市和东普鲁士交通通道是 1939 年波德争议的一部分。美国大屠杀纪念馆 [《但泽》](https://encyclopedia.ushmm.org/content/en/article/danzig) 与 [《德国战前扩张》](https://encyclopedia.ushmm.org/content/en/article/german-prewar-expansion)。

### 中国，1936 年及 1939 年

- 南京的国民政府与抗战期间临时政治中心迁移。美国国务院历史学家办公室 [中美外交关系概览](https://history.state.gov/countries/china/summary) 及 1937 年 11 月关于[中国政府迁重庆的照会](https://history.state.gov/historicaldocuments/frus1937v03/d768)。
- 南京 1937 年 12 月陷落及随后发生的暴行。耶鲁大学神学院图书馆 [南京大屠杀档案项目](https://divinity-adhoc.library.yale.edu/Nanking/about.html)。
- 冀察政务委员会与平奉铁路的关系。美国外交文件 [1935 年 12 月 27 日驻北平电报](https://history.state.gov/historicaldocuments/frus1935v03/d470)。地方军政势力的表述同时采用项目的 [1936 年国别叙事](../data/scenario-rules/country_stories/hoi4_1936.json) 及 [1939 年国别叙事](../data/scenario-rules/country_stories/hoi4_1939.json)。
- 1935 年 3 月苏联将中东铁路权益转让给满洲国。美国外交文件 [驻日大使 1935 年 4 月报告](https://history.state.gov/historicaldocuments/frus1935v03/d92)。
- 上海与天津的占领区和租界分别维持的管辖安排。美国外交文件 [1938 年 9 月政治顾问备忘录](https://history.state.gov/historicaldocuments/frus1938v03/d293)。
- 1938 年武汉、广州失守及物资运输受阻。美国外交文件 [1938 年 11 月驻日通信](https://history.state.gov/historicaldocuments/frus1931-41v01/d459) 与 [1939 年局势评估](https://history.state.gov/historicaldocuments/frus1939v03/d130)，以及中华民国国防部 [武汉会战](https://www.mnd.gov.tw/en/informationservices/publication/69585)。
- 1939 年重庆已经遭受日军空袭。美国外交文件 [1939 年 7 月空袭报告](https://history.state.gov/historicaldocuments/frus1931-41v01/d480) 记录了市区及长江两岸遭轰炸的情况。

### 俄国内战，1919 年

- 形成志愿军、东西方白军、北方与远东干涉的总体脉络。国际第一次世界大战百科全书 [Russian Civil War](https://encyclopedia.1914-1918-online.net/article/russian-civil-war/)。
- 尤登尼奇筹备并发动对彼得格勒的秋季攻势。国际第一次世界大战百科全书 [Yudenich, Nikolái Nikolayevich](https://encyclopedia.1914-1918-online.net/article/yudenich-nikolai-nikolayevich-1-1/)。
- 南俄战线推进至奥廖尔及高尔察克 1918 年在鄂木斯克掌权。布鲁塞尔自由大学 [研究论文](https://dipot.ulb.ac.be/dspace/bitstream/2013/142696/3/CEBPostprint017.pdf#page=9)。
- 乌拉尔方向在 1919 年夏季的反攻及叶卡捷琳堡争夺。美国政府出版物库 [红军战事时间线](https://www.govinfo.gov/content/pkg/GOVPUB-D301-PURL-gpo55537/pdf/GOVPUB-D301-PURL-gpo55537.pdf#page=135) 与 David Footman 的 [Civil War in Russia](https://files.libcom.org/files/Civil%20War%20in%20Russia%20-%20David%20Footman.pdf#page=30)。
- 阿尔汉格尔斯克秋季撤军。美国外交文件 [1919 年 6 月有关英军撤离的通信](https://history.state.gov/historicaldocuments/frus1919Russia/d721) 及约翰斯·霍普金斯大学 [北俄货币机构研究](https://sites.krieger.jhu.edu/iae/files/2017/04/Krus-Schuler_Currency_Board_Financial_Statements_2014.12.21.pdf#page=187)。
- 1919 年西伯利亚铁路、中东铁路和远东干涉军之间的联系。美国外交文件 [1919 年关于两条铁路运行的报告](https://history.state.gov/historicaldocuments/frus1919Russia/d416)，以及 [1918 年关于哈尔滨和谢苗诺夫部队的电报](https://history.state.gov/historicaldocuments/frus1918Russiav02/d59)。
- 新尼古拉耶夫斯克、察里津、彼得格勒等时期名称和本图方面军驻区由 [剧本城市覆盖和归属资料](../data/scenarios/rcw_1919/) 确认。

### TNO 1962

TNO 部分描述架空的 1962 年开局。政权名称和城市关系来自 [国别叙事](../data/scenario-rules/country_stories/tno_1962.json)、[国家资料](../data/country_profiles/v1/tno_1962.json) 与 [剧本数据](../data/scenarios/tno_1962/)。新威尼斯、拉韦纳潟湖及退海后的水系是项目关于北亚得里亚海的 [地理推演](tno_1962_layers.zh-CN.md)，其依据是 [专题地理图层](../data/scenarios/tno_1962/atlantropa_geography.geojson)。

### 现代日本交通走廊

- 东海道与山阳新干线的既有路线和主要站点。JR 东海 [运营区域](https://global.jr-central.co.jp/en/company/about/area.html) 与 [东海道地区](https://global.jr-central.co.jp/en/info/invitation/index.html)，JR 西日本 [山阳新干线主要站点](https://www.westjr.co.jp/travel-information/en/tickets-passes/oneway/sanyo-shinkansen/) 与 [山阳、九州新干线](https://www.westjr.co.jp/global/en/shinkansen/sanyo-kyushu-shinkansen/)。
- 东京湾、伊势湾与大阪湾的主要港口位置和交通地位。日本国土交通省 [日本主要湾区港口资料](https://www.mlit.go.jp/kowan/english/general/1_5.html)。
- 冈山至四国的公铁两用跨海通道。本州四国联络高速公路 [濑户大桥介绍](https://www.jb-honshi.co.jp/english/customer_index/guide/route-guide/use_d.html)，以及 JR 四国 [Marine Liner 冈山至高松线路](https://www.jr-shikoku.co.jp/01_trainbus/vehicle-info/marine.html)。
- 关门海峡的公路隧道经过 [日本观光厅工程介绍](https://www.mlit.go.jp/tagengo-db/en/R5-00684.html) 核对。福冈机场、博多车站与港区的空间关系参考福冈市 [博多港资料](https://www.city.fukuoka.lg.jp/kowan/hakata-port/english/documents/55017b10e02580.48064116.pdf)。
- 地形与路线的空间关系通过项目的 [日本铁路图层](../data/transport_layers/japan_rail/manifest.json)、[公路图层](../data/transport_layers/japan_road/manifest.json)、[港口图层](../data/transport_layers/japan_port/manifest.json)、[机场图层](../data/transport_layers/japan_airport/manifest.json) 及基础地形核对。铁路数据采用国土交通省 2024 年 N02，公路采用同年的 N06 与 OSM，港口采用 C02。有关港口的短笺只描述位置和交通联系，未将该批数据的统计年份当作开局时点。

## 补充与核验

增加短笺时先在世界城市资料中核对稳定城市编号和坐标，随后确认该城市在目标剧本的覆盖状态、宿主地块和开局归属。同名城市不能共用编号，不同书签可以为同一城市编号分别填写不同短笺。

短笺保存在 [city_notes.js](../js/ui/city_notes.js)，通过 [数据与阅读行为测试](../tests/city_notes.test.mjs) 检查编号是否对应真实城市、是否可见且具有目标剧本归属，以及双语内容和同城不同书签的读取行为。

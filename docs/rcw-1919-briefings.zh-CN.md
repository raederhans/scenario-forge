# 1919 俄国内战开局小档案

本资料对应剧本开局 **1919 年 10 月 15 日**。共 64 个有地块归属的地图实体，167 个可定位地点，正文和标题均有简体中文与英语版本。内容用于读图，具体历史叙事可能与行政地块的近似边界存在差异。

## 内容与地图的对应关系

- [小档案正文](../data/country_profiles/v1/rcw_1919.briefings.json) 按 `countries.<tag>` 索引。每条含 `kind`、`heading`、`body` 和一至三个 `places`。地点使用 WGS84 经纬度，可跨国家或战区定位。争夺中的城市、邻接地区、交通节点及早期基地是讲解地点，不能据此判断当日实际占领方。
- 地图实体集合取自 [开局归属](../data/scenarios/rcw_1919/owners.by_feature.json) 中实际出现的 64 个 tag。实体类型、剧本内关系和活动区域参考 [势力定义](../data/scenario-rules/rcw_1919.factions.json)、[归属规则](../data/scenario-rules/rcw_1919.ownership.json) 和 [国家表](../data/scenarios/rcw_1919/countries.json)。诸如方面军、地区部队、游击活动区和铁路附属区均依剧本分类说明，未将它们描述成另立的主权国家。
- 每篇首选地点采用 [剧本城市定位提示](../data/scenarios/rcw_1919/capital_hints.json) 的经纬度，补充地点来自项目的 [城市地理数据](../data/world_cities.geojson)。例如阿拉什自治的首选位置在斋桑，正文另指向历史政治中心所在的塞米巴拉金斯克一带。加特契纳、基辅、里加等位置的开局着色也不能替代对战斗日期的史料判断。
- 所有 167 个坐标已用 [剧本政治地块拓扑](../data/scenarios/rcw_1919/runtime_topology.topo.json) 检查，全部落在有归属的地块内。64 个首选地点均与各自的剧本 tag 匹配。补充地点可以在其他势力的地块内。
- 纪年采用公历。局势介绍以开局为界，必要时回顾 1917 至 1919 年的此前事件，不将后续作战结果或政权更替写成已经发生的事件。地名优先采用当时的名称，必要时补现名以便定位。

## 史料索引

以下是各地区小档案采用的历史参考，正文为独立撰写。行政地块的精确归属、地点名称与坐标仍遵循上述项目数据。

### 苏维埃政府、南俄白军与伏尔加方向

| 对应条目 | 参考资料及使用口径 |
| --- | --- |
| SOV、VOLR、DON、CAUA、RSOF | Alexandre Sumpf，[Russian Civil War](https://encyclopedia.1914-1918-online.net/article/russian-civil-war/)，1914-1918 Online，关于邓尼金攻势与苏维埃内战总体局势。 |
| SOV、RWF、YDNC | [Defense of Petrograd, 1919](https://encspb.ru/object/2804022894?dv=2853969641&lc=en)，圣彼得堡百科。用于核对 10 月 15 日苏维埃中央政治局坚守彼得格勒的决定。 |
| RSOF | 《俄罗斯大百科全书》[南方面军 1919 年反攻](https://history.ru/encyclopedia/kontrnastuplenie-yuzhnogo-fronta-1919-goda)。核对 10 月 11 日反攻开始、10 月 15 日集中力量于南方的决定。 |
| RSEF | 《俄罗斯大百科全书》[东南方面军](https://old.bigenc.ru/military_science/text/4918548)。核对 1919 年 10 月组建、指挥官绍林及 10 月 14 日第 11 集团军的划入。 |
| VOLR、DON、CAUA | [J. N. Kennedy, The Anti-Bolshevik Movement in South Russia, 1917–1920](https://www.pygmywars.com/rcw/history/eyewitnesses/kennedy.pdf)。与总体内战史互参，辨识迈-马耶夫斯基、西多林与弗兰格尔指挥的主要进军方向。 |
| DON、KUB | Canadian Institute of Ukrainian Studies，[Don region](https://www.encyclopediaofukraine.com/display.asp?linkpath=pages%5CD%5CO%5CDonregion.htm) 和 [Kuban](https://www.encyclopediaofukraine.com/display.asp?linkpath=pages%5CK%5CU%5CKuban.htm)，关于哥萨克地方政府及与白军的关系。 |
| BSEA、TERC、NCEM、GEO、AZR | 史学期刊关于[北高加索山民运动与白军在 1918—1919 年的关系](https://journals.rcsi.science/2542-212X/article/view/291330)及[北高加索革命和内战时期政治精英研究](https://journals.rcsi.science/2542-212X/article/view/291357)。用于说明山地地方力量、白军及周边民族政府之间的政治矛盾。 |
| NCEM | American University of Beirut 学术仓储[北高加索政治运动研究，第 25 页附近](https://scholarworks.aub.edu.lb/server/api/core/bitstreams/9aad862a-ff9b-4699-bf5c-4e9c89d080d0/content#page=25)。补核乌尊·哈吉、韦杰诺和反邓尼金活动。 |
| KIEV、NOVR、VOLR | [Chaos in Ukraine: Defining the Context of Anti-Jewish Violence](https://doi.org/10.1515/9781618119070-003) 和 [基辅战区白军指挥官德拉戈米罗夫 1919 年函件的档案研究](https://slavicworld.ru/index.php/jsw/en/article/view/18)。关于邓尼金进入乌克兰与地区部队的性质。后者为晚于开局的组织史材料，不将其所记战果纳入开局介绍。 |

### 西伯利亚、俄罗斯北部与远东

| 对应条目 | 参考资料及使用口径 |
| --- | --- |
| RUS、REF、KONE、KTWO、KTHR、ORN | Andrey Ganin，[The Advance and Defeat of Kolchak](https://ganin-hist.ru/articles_files/KolchakRGWR.pdf)，研究原文后部关于白军战线及 10 月 10 日编组、10 月 14 日托博尔河攻势。 |
| REF | 《俄罗斯大百科全书》[1919 年东方面军反攻](https://old.bigenc.ru/military_science/text/2093584)，核对此前春夏阶段的战事。 |
| RSIX、MILL | Vladislav Goldin，[The Russian Revolution and Civil War in the North](https://doi.org/10.1515/9781644690659-006)，关于北部干涉军行动、撤离及后续本地军事对峙。另参考[俄罗斯历史档案查找指南·第 6 独立集团军](https://statistika.archives.ru/terms/19/6371/upravlenie-6-otdelnoy-armii)和[Какурин、Вацетис《Гражданская война. 1918–1921》北方战线章节](https://militera.lib.ru/h/kakurin_vatsetis/08.html)。 |
| ZBAI、USSU、VLA、AMRW、CERR | U.S. National Archives，[Guarding the Railroad, Taming the Cossacks](https://www.archives.gov/publications/prologue/2002/winter/us-army-in-russia)，关于谢苗诺夫和卡尔梅科夫、外国干涉以及铁路保护力量。 |
| AMRW、VLA、NEA、CERR | [White water, Red tide: Sino-Russian conflict on the Amur 1917–20](https://doi.org/10.1111/1468-2281.12166)，关于阿穆尔河边境各方势力。 |
| RALT、RMIN、RTAS | 《[1918—1922 年游击运动](https://niv.ru/doc/encyclopedia/bse/articles/4912/partizanskoe-dvizhenie-v-1918.htm)》与米努辛斯克地方史研究集 [《Мартьяновские краеведческие чтения》XI](https://xn----8sbahmlpvellw0ag7lzb.xn--p1ai/wp-content/uploads/2022/06/%D0%A1%D0%B1%D0%BE%D1%80%D0%BD%D0%B8%D0%BA-11.pdf)。前者用于辨识苏联史学所记游击运动背景，后者用于核对克拉夫琴科、谢京金和米努辛斯克活动地区。塔谢耶沃以地方活动据点介绍，不判定其当日控制范围。 |

### 乌克兰、波兰及波罗的海

| 对应条目 | 参考资料及使用口径 |
| --- | --- |
| UNRP、WUK、MAKF | Canadian Institute of Ukrainian Studies 的 [Petliura, Symon](https://www.encyclopediaofukraine.com/display.asp?linkPath=pages%5CP%5CE%5CPetliuraSymon.htm)、[Ukrainian Galician Army](https://www.encyclopediaofukraine.com/display.asp?linkpath=pages%5CU%5CK%5CUkrainianGalicianArmy.htm) 和 [Partisan movement in Ukraine, 1918–22](https://www.encyclopediaofukraine.com/pages%5CP%5CA%5CPartisanmovementinUkraine1918hD722.htm)。分别核对彼得留拉、塔尔纳夫斯基与南乌克兰起义武装的关系。 |
| POL | Jarosław Centek，[Polish-Soviet War 1920-1921](https://encyclopedia.1914-1918-online.net/article/polish-soviet-war-1920-1921/)，采用关于 1919 年冲突初期及维尔纳、白俄罗斯方向的章节。 |
| FIN | 芬兰外交部，[Finland’s year zero](https://um.fi/current-affairs/-/asset_publisher/gc654PySnjTX/content/suomi-vuonna-nolla/35732) 及 [芬兰历史梗概](https://finland.fi/life-society/main-outlines-of-finnish-history/)，用于核对 1919 年共和宪法、首任总统与此前独立战争。 |
| EST | [爱沙尼亚国防军历史](https://mil.ee/kaitsevagi/uldinfo/ajalugu/) 和圣彼得堡百科的彼得格勒防御条目，关于爱沙尼亚自身独立战争与俄白军西北攻势的联系。 |
| LIT、WRVA | [立陶宛军队历史](https://kariuomene.lt/en/who-we-are/history/23563) 和 [Lithuanian Military Digest](https://kariuomene.lt/en/doclib/uyillcimx1vfvjb4tmdur4crd3naq9ya)，关于 1919 年维尔纳、科夫诺及贝尔蒙特军向立陶宛西北部活动。 |
| LAT、WRVA | [拉脱维亚国防军·独立战争](https://www.mil.lv/lv/latvijas-neatkaribas-kars) 和 [拉脱维亚国防部·军队组建与独立战争](https://www.mod.gov.lv/en/about-us/history/formation-latvian-army-and-war-liberation-1918-1920)。用于核对 10 月 8 日攻击里加、两岸部署和 10 月 15 日桥梁争夺。 |
| LSSR、LAT | 拉脱维亚国家百科 [Pēteris Stučka](https://enciklopedija.lv/skirklis/90136-P%C4%93teris-Stu%C4%8Dka)、[拉脱维亚战争博物馆·独立战争人物](https://www.karamuzejs.lv/lkm/personibas-latvijas-neatkaribas-kara-laika) 及[拉脱维亚国防军独立战争年表](https://www.mil.lv/sites/mil/files/document/Latvijas_neatkaribas_kars_infografika_digitala.pdf)，关于苏维埃政权和东部战事。 |
| ROM | [Romania](https://encyclopedia.1914-1918-online.net/article/romania/) 与 [The Act of Union of Bessarabia with Romania](https://www.archivesportaleurope.net/blog/borders-the-act-of-union-of-bessarabia-with-romania/)，关于一战后罗马尼亚及比萨拉比亚联合决议。 |
| GER | United States Holocaust Memorial Museum，[German territorial losses, Treaty of Versailles, 1919](https://encyclopedia.ushmm.org/content/en/map/german-territorial-losses-treaty-of-versailles-1919)，关于签约后的东部边界安排。另参见[德国联邦议院·1919 年魏玛宪法](https://www.bundestag.de/dokumente/textarchiv/1919-07-31-reichsverfassung-652448)。 |

### 高加索、中亚及周边

| 对应条目 | 参考资料及使用口径 |
| --- | --- |
| GEO、ARM、AZR | 1914-1918 Online [Azerbaijan](https://encyclopedia.1914-1918-online.net/article/azerbaijan/) 关于外高加索帝国解体后背景，以及 [Georgia 1918–1921 Politics](https://www.26may.ge/en/politika)、[亚美尼亚劳动和社会事务部历史概览](https://welfare.gov.am/en/15485)、[阿塞拜疆外交部《Diplomatiya Alemi》第 48 期](https://mfa.gov.az/files/shares/Diplomatiya%20alemi/Diplomatiya_Alemi_48_ADR-100.pdf) 核对政府领导人。边界问题使用历史争议地区表述。 |
| BTUM、GEO | 格鲁吉亚国家议会图书馆收录研究 [The History of the British Presence in Batumi in 1919–1920](https://dspace.nplg.gov.ge/bitstream/1234/548461/1/BatumiWarsuliDaTanamedroveoba_2012_N2.pdf) 和 [Batumi during the period of British Occupation](https://dspace.nplg.gov.ge/bitstream/1234/548466/1/BatumiWarsuliDaTanamedroveoba_2013_N3.pdf)，关于巴统港口、石油运输与占领时期。 |
| BSH | Daniel E. Schafer，[Local Politics and the Birth of the Republic of Bashkortostan, 1919-1920](https://academic.oup.com/book/47142/chapter-abstract/422397578)，关于巴什基尔民族运动及苏维埃自治。 |
| RTKF、TSAR、TUC、FRGN | Robert F. Baumann，U.S. Army Center of Military History，[Russian-Soviet Unconventional Wars in the Caucasus, Central Asia, and Afghanistan](https://history.army.mil/portals/143/Images/Publications/catalog/107-1.pdf)。中亚章节关于突厥斯坦、费尔干纳等战区。 |
| FRGN | 上述书第 117 页附近，特别关于马达明·别克、蒙斯特罗夫与 1919 年 9 月攻势。 |
| ORN、SEMR、URAL、KAZ | 哈萨克斯坦历史资料门户 [Kazakhstan during the civil war](https://e-history.kz/en/history-of-kazakhstan/show/9602) 与 [Bashkir and Kazakh national movement in 1917-1920](https://e-history.kz/en/projects/show/23366)，关于草原内战与阿拉什自治。另参照[阿拉什奥尔达历史研究](https://e-history.kz/storage/upload/library_en_files/iblock/229/2291d7790a8b55384573d0d20c26701a.pdf)核对政治中心。 |
| BKH、KHI | Encyclopaedia Iranica 的 [Bukhara iii](https://www.iranicaonline.org/articles/bukhara-iii/) 与 [Khiva](https://www.iranicaonline.org/articles/khiva/)，核对 1918 年布哈拉军事事件、汗国政局及 1919 年当地政治反抗。 |
| PER、GLN | Pezhmann Dailami，[Jangali Movement](https://www.iranicaonline.org/articles/jangali-movement/)，Encyclopaedia Iranica。核对库切克汗、1919 年春季失败、夏秋重新组织及英波协定影响。 |
| TUR | 土耳其文化和旅游部 [1919 年年表](https://www.ktb.gov.tr/EN-103930/1919.html) 与 TDV İslâm Ansiklopedisi [Sivas Congress](https://islamansiklopedisi.org.tr/sivas-kongresi)，关于埃尔祖鲁姆与锡瓦斯会议及穆斯塔法·凯末尔。 |
| MON | Library of Congress，[Mongolia: A Country Study](https://tile.loc.gov/storage-services/public/gdcmassbookdig/mongoliacountrys00word_0/mongoliacountrys00word_0.pdf)，历史背景章节及 1915 年自治安排。与 [Imperial Transformations in Northeast Asia](https://www.pygmywars.com/rcw/history/china/imperial_transformations.pdf) 的 1919 年外交过程互参，开局仍在自治被撤销之前。 |
| TAN | Ayana Anai-Oolovna Samdan，[Military Intervention in Tuva (1918–1919)](https://doi.org/10.1515/modi-2025-0006)，2025 年发表的档案研究，依据当地行政与军事干预过程描述争夺中的边疆地位。 |
| KWT、CERR、NEA | 美国国务院历史档案 [Foreign Relations of the United States, 1945, 关于中国东北租借地及铁路的历史沿革](https://history.state.gov/historicaldocuments/frus1945Berlinv01/d575)，用于核对此前既有的租借与铁路根据。NARA 上述铁路干涉资料补充 1919 年实际时期。 |
| NEA | 《The Oxford History of Modern China》[The Rise of Nationalism and Revolutionary Parties, 1919–1937](https://erenow.org/modern/the-oxford-history-of-modern-china/6.php)，关于奉系及张作霖地方军政力量。 |
| SIK | Oxford University Research Archive，[From Yunnan to Xinjiang: Yang Zengxin and his Dungan generals](https://ora.ox.ac.uk/objects/uuid%3A1425e79d-710f-4e64-9d77-98fd7c6a7dff)，关于杨增新在新疆主政的历史背景。 |

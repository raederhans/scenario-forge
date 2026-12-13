// Localized display aliases leave the source name and the editable label intact.
const cjk = /\p{Script=Han}/u;
const numbers = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
const ordinalWords = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const simplify = text => text.replace(/[軍衛漢營區國陸東關團隊裝機總歸]/gu,
  letter => "军卫汉营区国陆东关团队装机总归"["軍衛漢營區國陸東關團隊裝機總歸".indexOf(letter)]);
const canonical = text => (text || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const chineseOrdinal = number => "第" + (numbers[number] || number);
const numbered = (number, unit) => "第" + Number(number) + unit;
const quoted = (base, nickname) => nickname ? base + "「" + nickname + "」" : base;

const nicknames = new Map([
  ["big red one", "大红一师"], ["indianhead", "印第安人头像"], ["red arrow", "红箭"],
  ["highland", "高地"], ["lowland", "低地"], ["northumbrian", "诺森布里亚"],
  ["east anglia", "东盎格利亚"], ["west riding", "西赖丁"],
  ["east lancashire", "东兰开夏"], ["west lancashire", "西兰开夏"],
  ["north midlands", "北米德兰兹"], ["home counties", "伦敦周边诸郡"],
  ["welsh", "威尔士"], ["scottish", "苏格兰"], ["london", "伦敦"],
  ["moskva", "莫斯科"], ["lenin", "列宁"], ["revolyutsiya", "革命"],
  ["sibirskaya", "西伯利亚"], ["belorusskaya", "白俄罗斯"],
  ["orlovskaya", "奥廖尔"], ["turkestanskaya", "突厥斯坦"],
  ["ulyanovskaya", "乌里扬诺夫斯克"], ["omskaya", "鄂木斯克"],
  ["ferganskaya", "费尔干纳"], ["gruzinskaya", "格鲁吉亚"], ["kavkazskaya", "高加索"],
  ["tadzhikskaya", "塔吉克"], ["zabajkalskaya", "外贝加尔"],
]);
const nicknameText = name => nicknames.get(canonical(name).replaceAll("'", "")) || name;

const japanesePlaces = new Map([
  ["chishima", "千岛"], ["karafuto", "桦太"], ["ominato", "大凑"], ["osaka", "大阪"],
  ["yokosuka", "横须贺"], ["yokusaka", "横须贺"], ["kure", "吴港"], ["sasebo", "佐世保"],
  ["taiwan", "台湾"], ["saipan", "塞班"], ["palau", "帕劳"], ["truk", "特鲁克"],
  ["iwoto", "硫黄岛"], ["minamitorishima", "南鸟岛"], ["satawan", "萨塔万"], ["ulithi", "乌利西"],
  ["yappu", "雅浦"], ["kwajalein", "夸贾林"], ["eniwetok", "埃尼威托克"],
  ["ponape", "波纳佩"], ["mili", "米利"], ["maleolap", "马洛埃拉普"],
  ["chinkai", "镇海"], ["okinawa", "冲绳"], ["ryojun", "旅顺"], ["hankow", "汉口"],
  ["shanghai", "上海"], ["maizaru", "舞鹤"],
]);
const chinesePlaces = new Map([
  ["fujian", "福建"], ["shanghai", "上海"], ["wuhan", "武汉"], ["nanking", "南京"],
  ["qingdao", "青岛"], ["kunming", "昆明"], ["yunnan", "云南"], ["dali", "大理"],
  ["guilin", "桂林"], ["golmud", "格尔木"],
]);

const divisionAliases = new Map([
  ["Konoe Shidan", "近卫师团"], ["Militärpolizei", "军事警察部队"],
  ["Puerto Rico Department", "波多黎各军区"], ["Panama Canal Force", "巴拿马运河部队"],
  ["Guam Garrison", "关岛守备队"], ["Wake Island Garrison", "威克岛守备队"],
  ["Midway Island Garrison", "中途岛守备队"], ["Guyana Defence Force", "圭亚那防卫军"],
  ["Lu zhan Shi", "陆战师"], ["Shui Jing Tuan", "水警团"], ["Peixun Shi", "训练师"],
  ["Dongbei Xianqian Zu", "东北先遣组"], ["Manshu Tetsudo Shubitai", "满洲铁路守备队"],
  ["Kantogun Shureibu Keibitai", "关东军司令部警备队"], ["Konoe 'Dainihon' Shidan", "近卫师团「大日本」"],
  ["Gebirgs-Brigade", "山地旅"], ["Panzer-Lehr-Division", "装甲教导师"],
  ["Kavallerie-Kommando Insterburg", "因斯特堡骑兵司令部"],
  ["Grenzkommando Aachen", "亚琛边防司令部"], ["Grenzkommando Danzig", "但泽边防司令部"],
  ["Grenzkommando St. Wendel", "圣温德尔边防司令部"], ["Grenzkommando Trier", "特里尔边防司令部"],
  ["Festung Königsberg", "柯尼斯堡要塞"], ["Festung Lötzen", "勒岑要塞"],
  ["Panzer-Division Kempf", "肯普夫装甲师"],
  ["SS Leibstandarte 'Adolf Hitler'", "党卫队「阿道夫·希特勒」警卫旗队"],
  ["SS-Standarte 'Der Führer'", "党卫队「元首」旗队"], ["SS-Standarte 'Germania'", "党卫队「日耳曼尼亚」旗队"],
  ["PGD. 1 Operationsgruppe 'Berzerker'", "PGD. 第1作战群「狂战士」"],
  ["PGD. 2 Operationsgruppe 'Teutoburg'", "PGD. 第2作战群「条顿堡」"],
  ["Fallschirm-Panzer-Division 1. 'Hermann Göring'", "第1伞兵装甲师「赫尔曼·戈林」"],
  ["Nadbrzezne Grupa Obrony", "海岸防御群"], ["Brygada Motorowej Warszawska", "华沙摩托化旅"],
  ["Grupa Pancerna Prusy", "普鲁士装甲群"],
  ["Attu Island Garrison", "阿图岛守备队"], ["Christmas Island Garrison", "圣诞岛守备队"],
  ["Jarvis Island Garrison", "贾维斯岛守备队"], ["Johnston Island Garrison", "约翰斯顿岛守备队"],
  ["Phoenix Island Garrison", "菲尼克斯岛守备队"], ["Palmyra Garrison", "帕尔米拉守备队"],
  ["Philippine Division", "菲律宾师"],
  ["Troupes de Madagascar", "马达加斯加驻军"], ["Troupes de Sénégalais", "塞内加尔部队"],
  ["Troupes de Afrique Equatoriale Française", "法属赤道非洲驻军"],
  ["Division de Tonkin", "北圻师"], ["Division de Cochinchine-Cambodge", "交趾支那与柬埔寨师"],
  ["Brigade d'Annam-Laos", "安南与老挝旅"], ["Division de Tunisie", "突尼斯师"],
  ["Division de Sousse", "苏塞师"], ["Division de Meknès", "梅克内斯师"],
  ["Division de Casablanca", "卡萨布兰卡师"], ["Division de Fès", "非斯师"],
  ["Division de Marrakech", "马拉喀什师"], ["Groupement de Maroc", "摩洛哥集群"],
  ["Groupement Cavalerie d'Algérienne", "阿尔及利亚骑兵群"], ["Mandat du Levant", "黎凡特委任统治区"],
  ["Front Est Saharien", "撒哈拉东线"], ["Front Sud-Est Saharien", "撒哈拉东南线"],
  ["Front Sud-Tunisien", "突尼斯南线"],
  ["Royal Tank Regiment", "皇家坦克团"], ["Hawaiian Division", "夏威夷师"],
  ["Alaska Defense Command", "阿拉斯加防卫司令部"],
]);

const headquartersAliases = new Map([
  ["Sztab Generalny Wojska Polskiego", "波兰陆军总参谋部"],
  ["Oberkommando des Heeres", "陆军总司令部"],
  ["Beiping-Tianjin Area", "平津地区"], ["Kuomintang Army", "国民革命军"],
  ["Kuomintang Reserves", "国民革命军预备队"], ["Eighth Route Army", "八路军"],
  ["Capital Garrison Force", "首都守备部队"], ["River Defense Force", "江防部队"],
  ["Shanghai Defense Force", "上海防卫部队"],
  ["Kita Homengun", "北部方面军"], ["Chuo Homengun", "中央方面军"],
  ["Roppou Homengun", "西部方面军"], ["Taiwan Homengun", "台湾方面军"],
  ["Chosen Gun", "朝鲜军"], ["Chumo Gun", "驻蒙军"], ["Mouko Homengun", "驻蒙军"],
  ["Kwantung Army", "关东军"], ["Kwantung Area Army", "关东方面军"],
  ["Kwantung Defense Force", "关东防卫部队"], ["Kita-Shina Ichigun", "华北方面军"],
  ["Hoppou Manchuko Homengun", "满洲北部方面军"],
  ["Home Islands Defense Force", "本土防卫部队"], ["Pacific Island Defense Forces", "太平洋岛屿防卫部队"],
  ["China Expeditionary Area Army", "中国派遣军"],
  ["Severno-Zapadnoe TVD", "西北战区"], ["Zapadnye TVD", "西部战区"],
  ["Yugo-Zapadnaya Teatr VD", "西南战区"], ["Blizhniy Vostok Teatr VD", "近东战区"],
  ["Dal'nevostochnyi Teatr VD", "远东战区"], ["Dal'nevostochniy Teatr VD", "远东战区"],
  ["Leningradskii Voennyii Okrug", "列宁格勒军区"], ["Belorusskii Voennyii Okrug", "白俄罗斯军区"],
  ["Moskva Voennyii Okrug", "莫斯科军区"], ["Kiev Voennyii Okrug", "基辅军区"],
  ["Ukrainskii Front", "乌克兰方面军"],
  ["Leningraskaya Gruppa Armiya", "列宁格勒集团军群"], ["Moskva Gruppa Armiya", "莫斯科集团军群"],
  ["CONUS Theater", "美国本土战区"], ["Pacific Theater", "太平洋战区"],
  ["HOME THEATRE", "本土战区"], ["MIDDLE EAST & AFRICA THEATRE", "中东与非洲战区"],
  ["INDIA & BURMA THEATRE", "印度与缅甸战区"], ["Army of India", "印度陆军"],
  ["Aldershot Command", "奥尔德肖特司令部"], ["Scottish Command", "苏格兰司令部"],
  ["Northern Ireland Command", "北爱尔兰司令部"], ["London District", "伦敦军区"],
  ["British Troops in Egypt", "驻埃及英军"], ["British Troops in the Sudan", "驻苏丹英军"],
  ["Grand Quartier Général", "法国陆军大本营"], ["Northern France Region", "法国北部地区"],
  ["Southern France Region", "法国南部地区"], ["Région Militaire de Paris", "巴黎军区"],
  ["Commando Superiore Metropolitana", "意大利本土高级司令部"],
  ["Commando Superiore Africa", "非洲高级司令部"],
  ["Türk Kara Kuvvetleri", "土耳其陆军"], ["Türk Ordusu", "土耳其陆军"],
]);

const russianUnitNames = [
  [/^(?:Strelkovaya Diviziya|Strelk\.? Div\.?)$/i, "步兵师"],
  [/^(?:Gornostrelkovaya Diviziya|Gornostrelk\.?\s*Div(?:iziya|\.)?)$/i, "山地步兵师"],
  [/^(?:Gorno-Kavaleriyskaya Diviziya|Gorno-Kav\. Div\.)$/i, "山地骑兵师"],
  [/^NKVD Zashchite Zheleznykh Div\.$/i, "内务部铁路守备师"],
  [/^(?:Motostrelkovaya Diviziya|Motostrelk\.? Div\.?)$/i, "摩托化步兵师"],
  [/^(?:Kavaleriyskaya Diviziya|Kav\.? Div\.?)$/i, "骑兵师"],
  [/^Tankovaya Diviziya$/i, "坦克师"],
  [/^Mekhanizirovannaya Diviziya$/i, "机械化师"],
  [/^Strelkov(?:iy|yi|yy|aya) Korpus$/i, "步兵军"],
  [/^Mekhanizirovan+iy Korpus$/i, "机械化军"],
  [/^Tankov(?:iy|yi|aya) Korpus$/i, "坦克军"],
  [/^Kavaleriyskiy Korpus$/i, "骑兵军"],
  [/^Armiya$/i, "集团军"],
];

const englishFormations = new Map([
  ["infantry division", "步兵师"], ["motorized infantry division", "摩托化步兵师"],
  ["mechanized infantry division", "机械化步兵师"], ["armored division", "装甲师"],
  ["armoured division", "装甲师"], ["cavalry division", "骑兵师"],
  ["airborne division", "空降师"], ["marine division", "陆战师"], ["mountain division", "山地师"],
  ["marine brigade", "陆战旅"], ["light army tank brigade", "轻型陆军坦克旅"],
  ["cavalry brigade", "骑兵旅"], ["cavalry (mech.) brigade", "机械化骑兵旅"],
  ["infantry brigade", "步兵旅"], ["army tank brigade", "陆军坦克旅"], ["armoured brigade", "装甲旅"],
  ["rifles division", "步枪师"], ["garrison", "守备队"],
  ["artillery regiment", "炮兵团"], ["infantry regiment", "步兵团"],
  ["army corps", "军"], ["cavalry corps", "骑兵军"], ["corps", "军"],
  ["army group", "集团军群"], ["army", "集团军"],
]);
const divisionByPreset = {
  inf: "步兵师", mot: "摩托化步兵师", mech: "机械化师", arm: "装甲师",
  cav: "骑兵师", mountain: "山地师", airborne: "空降师", marine: "陆战师", militia: "民兵师",
};
const generatedTemplates = new Map([
  ["infantry", "步兵师"], ["infantry template", "步兵师"], ["cavalry", "骑兵师"],
  ["motorized", "摩托化步兵师"], ["motorized infantry", "摩托化步兵师"],
  ["mechanized", "机械化师"], ["mechanized infantry", "机械化步兵师"],
  ["armored", "装甲师"], ["armoured", "装甲师"], ["airborne", "空降师"],
  ["marine", "陆战师"], ["marines", "陆战师"], ["militia", "民兵师"],
  ["mountaineers", "山地师"], ["swiss citizen militia", "瑞士公民民兵"],
]);
const germanFormations = new Map([
  ["Leichte-Division", "轻装师"],
  ["Infanterie-Division", "步兵师"], ["Infanterie-Division (mot.)", "摩托化步兵师"],
  ["Panzer-Division", "装甲师"], ["Panzergrenadier-Division", "装甲掷弹兵师"],
  ["Gebirgs-Division", "山地师"], ["Gebirgs-Brigade", "山地旅"],
  ["Kavallerie-Division", "骑兵师"], ["Kavallerie-Brigade", "骑兵旅"],
  ["Fallschirmjäger-Division", "伞兵师"], ["Flieger-Division", "航空师（伞兵）"],
  ["Militärpolizei-Division", "宪兵师"], ["Sicherungs-Division", "警备师"],
  ["Waffen-SS", "武装党卫队"], ["Landwehr-Division", "国土防卫师"],
  ["Motorisierte Infanterie-Division", "摩托化步兵师"], ["Gebirgsjäger", "山地猎兵部队"],
  ["Seebataillon", "海军步兵营"], ["SS-Division", "党卫军师"],
  ["SS-Freiwilligen-Division", "党卫军志愿师"], ["SS- und Polizei-Division", "党卫军与警察师"],
]);

function romanNumber(text) {
  if (!/^(?=[IVXLCDM])M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/.test(text)) return 0;
  const value = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  return [...text].reduce((total, symbol, index) =>
    total + (value[symbol] < value[text[index + 1]] ? -value[symbol] : value[symbol]), 0);
}

function chineseUnit(label) {
  const official = /^(Zhonghua Minguo Lujun|Zhonghua Minguo|Guomin Gemingjun) (Bubing|Jingwei|Qibing|Jixiehua|Motuo Huabu Bing) Di (\d+) Shi$/i.exec(label);
  if (official) {
    const prefix = { "Zhonghua Minguo Lujun": "中华民国陆军", "Zhonghua Minguo": "中华民国", "Guomin Gemingjun": "国民革命军" };
    const arms = { Bubing: "步兵师", Jingwei: "警卫师", Qibing: "骑兵师", Jixiehua: "机械化师", "Motuo Huabu Bing": "摩托化步兵师" };
    if (prefix[official[1]] && arms[official[2]]) return prefix[official[1]] + numbered(official[3], arms[official[2]]);
  }
  const canonicalLabel = canonical(label);
  const garrison = /^(?:(\d+) )?(\w+) (jingbei|baoan ke)$/u.exec(canonicalLabel);
  if (garrison && chinesePlaces.has(garrison[2])) {
    const place = chinesePlaces.get(garrison[2]);
    const unit = garrison[3] === "jingbei" ? "警备部队" : "保安科";
    return place + (garrison[1] ? numbered(garrison[1], unit) : unit);
  }
  const detachment = /^(\d+) lie\/(.+)$/u.exec(canonicalLabel);
  if (detachment) {
    const parent = chineseUnit(detachment[2]);
    if (parent) return parent + " · Lie " + detachment[1];
  }
  const column = /^(\d+) Shi, (\d+)(?:st|nd|rd|th) Column$/u.exec(label);
  if (column) return numbered(column[1], "师") + numbered(column[2], "纵队");
  const simple = /^(xin )?(\d+)\.? (bubing shi|lujun shi|juntuan|qibing jun|sanjiao jun|shensi juntuan|jidonghua juntuan)$/u.exec(canonicalLabel);
  if (!simple) return "";
  const formations = { "bubing shi": "步兵师", "lujun shi": "陆军师", juntuan: "军团",
    "qibing jun": "骑兵军", "sanjiao jun": "三角制军", "shensi juntuan": "陕西军团", "jidonghua juntuan": "机动化军团" };
  return (simple[1] ? "新编" : "") + numbered(simple[2], formations[simple[3]]);
}

function germanUnit(label) {
  const border = /^Grenzschutz-Abschnitts-Kommando (\d+)$/u.exec(label);
  if (border) return numbered(border[1], "边防区司令部");
  const unnumbered = /^Panzer Division '(.+)'$/u.exec(label);
  if (unnumbered) return quoted("装甲师", unnumbered[1]);
  const match = /^(\d+)[.]\s+(.+)$/u.exec(label);
  if (!match) return "";
  const [, number, rest] = match;
  const tail = /\s+['"](.+)['"]$/u.exec(rest);
  const title = tail ? rest.slice(0, tail.index) : rest;
  const german = germanFormations.get(title);
  return german ? quoted(numbered(number, german), tail?.[1]) : "";
}

const polishPlaces = new Map([
  ["Wielkopolska", "大波兰"], ["Karpacka", "喀尔巴阡"], ["Karpaty", "喀尔巴阡"],
  ["Wilenska", "维尔诺"], ["Wilno", "维尔诺"], ["Wolyn", "沃伦"], ["Wołyń", "沃伦"],
  ["Wołyńska", "沃伦"], ["Kresowa", "东部边区"], ["Krakowska", "克拉科夫"], ["Kraków", "克拉科夫"],
  ["Pomorska", "波美拉尼亚"], ["Pomorze", "波美拉尼亚"], ["Suwalska", "苏瓦乌基"],
  ["Górnośląska", "上西里西亚"], ["Poleska", "波列西耶"], ["Polesie", "波列西耶"],
  ["Podlaska", "波德拉谢"], ["Podolska", "波多利亚"], ["Podole", "波多利亚"],
  ["Nowogródzka", "新格鲁代克"], ["Mazowiecka", "马佐夫舍"], ["Poznań", "波兹南"], ["Poznan", "波兹南"],
  ["Bydgoszcz", "比得哥什"], ["Modlin", "莫德林"], ["Sanok", "萨诺克"], ["Prusy", "普鲁士"],
  ["Lódz", "罗兹"], ["Lwów", "利沃夫"], ["Narew", "纳雷夫"], ["Lublin", "卢布林"],
  ["Bielsko", "别尔斯科"], ["Kutno", "库特诺"], ["Slask", "西里西亚"], ["Tarnow", "塔尔努夫"],
  ["Czersk", "切尔斯克"], ["Wyszkow", "维什库夫"], ["Piotrkrow", "彼得库夫"],
  ["Pólnocna", "北方"], ["Poludniowa", "南方"], ["Wschód", "东部"],
]);

function polishUnit(label) {
  const infantry = /^(\d+) (?:(\S+) )?Dywizja Piechoty(?: (Górskiej|Legionów|Rezerwy))?$/u.exec(label);
  if (infantry) {
    const region = infantry[2] && (polishPlaces.get(infantry[2]) || infantry[2]);
    const kind = { Górskiej: "山地步兵师", Legionów: "军团步兵师", Rezerwy: "预备步兵师" }[infantry[3]] || "步兵师";
    return quoted(numbered(infantry[1], kind), region);
  }
  const brigade = /^(\d+) Brygada (Piechoty Górskiej|Motorowej)$/u.exec(label);
  if (brigade) return numbered(brigade[1], brigade[2] === "Motorowej" ? "摩托化旅" : "山地步兵旅");
  const cavalry = /^(\S+) Brygada Kawalerii$/u.exec(label);
  if (cavalry) return (polishPlaces.get(cavalry[1]) || cavalry[1]) + "骑兵旅";
  const border = /^Brygada KOP (\S+)$/u.exec(label);
  return border ? (polishPlaces.get(border[1]) || border[1]) + "边防旅" : "";
}

function russianUnit(label) {
  const district = /^(?:(\d+)ya )?([A-Za-z]{1,3}VO) (Mekhanizirovanaya Gruppa|Tankovaya Gruppa|Voz\.-Desantnye Voyska|Mekhanizirovaniy Korpus)$/u.exec(label);
  if (district) {
    const type = { "Mekhanizirovanaya Gruppa": "机械化群", "Tankovaya Gruppa": "坦克群",
      "Voz.-Desantnye Voyska": "空降部队", "Mekhanizirovaniy Korpus": "机械化军" }[district[3]];
    return district[2] + " · " + (district[1] ? numbered(district[1], type) : type);
  }
  const sequence = /^(\d+)(?:ya|aya|y|iy|oy)\.?\s+(.+)$/iu.exec(label);
  if (!sequence) return "";
  let rest = sequence[2];
  let nickname;
  const byname = /^['"](.+)['"]\s*(.+)$/u.exec(rest);
  if (byname) [, nickname, rest] = byname;
  const guards = /^(?:Gvds\.?|Gvardeiskaya)\s+/i;
  const guardPrefix = guards.test(rest) ? "近卫" : "";
  rest = rest.replace(guards, "");
  if (/^NKVD Pogranichnaya Diviziya$/i.test(rest)) return numbered(sequence[1], "内务部边防师");
  const formation = russianUnitNames.find(([pattern]) => pattern.test(rest))?.[1];
  return formation ? quoted(guardPrefix + numbered(sequence[1], formation), nicknameText(nickname)) : "";
}

function japaneseUnit(label) {
  const tank = /^Sensha Dai-(\d+)(?:\s+['"](.+)['"])? Shidan$/iu.exec(label);
  if (tank) return quoted(numbered(tank[1], "战车师团"), tank[2]);
  const division = /^(\d+)(?:\s+['"](.+)['"])?\s+(Hohei|Jidousha(?:ka)?|Jidoushoka|Kikaika) Shidan$/iu.exec(label);
  if (division) {
    const arm = { hohei: "步兵", jidousha: "摩托化", jidoushaka: "摩托化", jidoushoka: "摩托化", kikaika: "机械化" }[division[3].toLowerCase()];
    const code = { Kuma: "熊", Isamu: "勇", Gyoku: "玉", Koi: "鲤" }[division[2]] || division[2];
    return quoted(numbered(division[1], arm + "师团"), code);
  }
  const base = /^(\w+) Kichi (Shubitai|Kaiheidan)$/u.exec(label);
  if (base && japanesePlaces.has(base[1].toLowerCase())) {
    return japanesePlaces.get(base[1].toLowerCase()) + (base[2] === "Shubitai" ? "基地守备队" : "基地海兵团");
  }
  const special = /^(\d+)\.? (Kihei Shidan|Mouko Kiheishidan|Dokuritsu Konsei Ryodan|Dokuritsu Shubirentai|Senshadan|Kokkyou Keibitai|Ginrinbutai|Kuteiheishidan|Rikusentai)$/u.exec(label);
  if (special) {
    const kind = { "Kihei Shidan": "骑兵师团", "Mouko Kiheishidan": "蒙古骑兵师团",
      "Dokuritsu Konsei Ryodan": "独立混成旅团", "Dokuritsu Shubirentai": "独立守备联队",
      Senshadan: "战车团", "Kokkyou Keibitai": "国境警备队", Ginrinbutai: "银轮部队",
      Kuteiheishidan: "空挺兵师团", Rikusentai: "海军陆战队" };
    return numbered(special[1], kind[special[2]]);
  }
  const regional = /^(?:(\d+) )?(\w+) (Dokuritsu Konsei Ryodan|Tokubetsu Rikusentai|Rikustentai|Rikusentai)$/u.exec(label);
  if (regional && japanesePlaces.has(regional[2].toLowerCase())) {
    const kind = { "Dokuritsu Konsei Ryodan": "独立混成旅团", "Tokubetsu Rikusentai": "特别陆战队",
      Rikustentai: "海军陆战队", Rikusentai: "海军陆战队" };
    const unit = kind[regional[3]];
    return japanesePlaces.get(regional[2].toLowerCase()) + (regional[1] ? numbered(regional[1], unit) : unit);
  }
  const guards = /^Konoe Dai-(\d+) '(.+)' Shidan$/u.exec(label);
  if (guards) return quoted(numbered(guards[1], "近卫师团"), guards[2]);
  return "";
}

function englishUnit(label, unit) {
  const numeral = /^(\d+)(?:st|nd|rd|th|[.])\s+(.+)$/iu.exec(label);
  const roman = !numeral && /^([IVXLCDM]+)\s+(Army Corps|Cavalry Corps|Corps)$/u.exec(label);
  const number = numeral?.[1] || (roman && romanNumber(roman[1]));
  if (!number) return "";
  let name = numeral?.[2] || roman[2];
  let nickname;
  name = name.replace(/\s*['‘“](.+)['’”]\s*/u, (_whole, value) => {
    nickname = value;
    return " ";
  }).trim();
  name = name.replace(/\(([^()]+)\)/u, (whole, value) => {
    if (/^Mech\.$/i.test(value)) return whole;
    if (nickname) return whole;
    nickname = value;
    return "";
  }).replace(/\s+/gu, " ").trim();
  const indian = /^Indian\s+/u.test(name);
  name = name.replace(/^Indian\s+/u, "").replace(/\bDiv\.$/iu, "Division").toLowerCase();
  if (name === "division" || name === "anfntri division" && unit.origin?.nameSource === "generated") {
    return quoted((indian ? "印度" : "") + numbered(number, divisionByPreset[unit.presetId] || "师"), nicknameText(nickname));
  }
  const type = englishFormations.get(name) || (unit.origin?.nameSource === "generated" && generatedTemplates.get(name));
  return type ? quoted((indian ? "印度" : "") + numbered(number, type), nicknameText(nickname)) : "";
}

function frenchUnit(label) {
  const fortress = /^(\S+) Div\. d'Inf\. de Forteresse$/u.exec(label);
  if (fortress) {
    const place = { Longuyon: "隆吉永", Metz: "梅斯", Sarreguimines: "萨尔格米讷",
      Strassbourg: "斯特拉斯堡", Mulhouse: "米卢斯", Nice: "尼斯" }[fortress[1]];
    return (place || fortress[1]) + "要塞步兵师";
  }
  const match = /^(\d+)(?:ère|ème|re|e)\s+(.+)$/iu.exec(label);
  if (!match) return "";
  const text = match[2].replace(/’/gu, "'");
  const type = [
    [/^Division d'Infanterie Alpine$/iu, "山地步兵师"], [/^Div\. d'Infanterie d'Afrique$/iu, "非洲步兵师"],
    [/^Division Marocaine$/iu, "摩洛哥师"], [/^Bge\. d'Infanterie Algérienne$/iu, "阿尔及利亚步兵旅"],
    [/^Rgt\. de Chars de Combat$/iu, "战车团"], [/^Brigade Cuirassée$/iu, "装甲旅"],
    [/^(?:Grmpt|Grpmt)\. de Cavalerie d'Afrique$/iu, "非洲骑兵群"],
    [/^(?:Div\.|Division) d'Inf(?:anterie|\.)(?: Motorisée)$/iu, "摩托化步兵师"],
    [/^(?:Div\.|Division) d'Inf(?:anterie|\.) de Forteresse$/iu, "要塞步兵师"],
    [/^(?:Div\.|Division) d'Inf(?:anterie|\.) (?:Nord-Africaine|Coloniale)$/iu,
      /Nord-Africaine$/iu.test(text) ? "北非步兵师" : "殖民步兵师"],
    [/^Division d'Infanterie$/iu, "步兵师"], [/^Division de Cavalerie$/iu, "骑兵师"],
    [/^Division Légère Mécanique$/iu, "轻机械化师"], [/^Brigade de Chars de Combat$/iu, "战车旅"],
  ].find(([pattern]) => pattern.test(text))?.[1];
  return type ? numbered(match[1], type) : "";
}

function italianUnit(label) {
  const match = /^(\d+)a\s+(.+?)(?:\s+['"](.+)['"])?$/u.exec(label);
  if (!match) return "";
  const type = {
    "Divisione di Fanteria": "步兵师", "Divisione Alpina": "山地师", "Divisione Corazzata": "装甲师",
    "Divisione Coloniale": "殖民师", "Divisione Celere": "快速师", "Divisione da Sbarco": "登陆师",
    "Divisione Autotrasportabile": "可机动运输师", "Divisione Motorizzata": "摩托化师",
    "Divisione CC.NN.": "黑衫军师", "Divisione F. Coloniale Eritrea": "厄立特里亚殖民步兵师",
    "Divisione F. Coloniale Libica": "利比亚殖民步兵师", "Raggruppamento Celere": "快速集群",
  }[match[2]];
  return type ? quoted(numbered(match[1], type), match[3]) : "";
}

function regionalUnit(label, nation) {
  if (nation === "POL") return polishUnit(label);
  if (nation === "TUR") {
    const match = /^(\d+)\. (Piyade Tümeni|Dag Tugayi|Süvari Tümeni|Zirhli Tümeni)$/u.exec(label);
    if (match) return numbered(match[1], { "Piyade Tümeni": "步兵师", "Dag Tugayi": "山地旅",
      "Süvari Tümeni": "骑兵师", "Zirhli Tümeni": "装甲师" }[match[2]]);
  }
  if (nation === "ROM") {
    const match = /^(Divizie|Brigada|Regimentul|Divizia) (\d+) (Infanterie|Cavalerie|de Munte Mixtă|de Blindate|Infanterie de Garda)$/u.exec(label);
    if (match) {
      const type = { "Divizie Infanterie": "步兵师", "Brigada Cavalerie": "骑兵旅",
        "Brigada de Munte Mixtă": "混成山地旅", "Regimentul de Blindate": "装甲团", "Divizia Infanterie de Garda": "近卫步兵师" }[match[1] + " " + match[3]];
      if (type) return numbered(match[2], type);
    }
  }
  if (nation === "CZE") {
    const match = /^(\d+)\. (divize|jezdecká brigáda|rychlá divize)(?: ([\p{Lu}]+))?$/u.exec(label);
    if (match) return quoted(numbered(match[1], { divize: "师", "jezdecká brigáda": "骑兵旅", "rychlá divize": "快速师" }[match[2]]), match[3]);
  }
  return "";
}

function inferredDivisionAlias(unit) {
  const label = unit?.label || "";
  return divisionAliases.get(label) || chineseUnit(label) || germanUnit(label) || russianUnit(label)
    || regionalUnit(label, unit?.nationTag)
    || japaneseUnit(label) || frenchUnit(label) || italianUnit(label) || englishUnit(label, unit || {});
}

function inferredHqAlias(hq) {
  const label = hq?.label || "";
  const fixed = headquartersAliases.get(label);
  if (fixed) return fixed;
  if (hq?.nationTag === "POL") {
    const group = /^(Armia|SGO|GO|Specjalna Grupa Operacyjna|Grupa Operacyjna|Dowództwo Operacyjne) (\S+)$/u.exec(label);
    if (group) {
      const suffix = { Armia: "集团军", SGO: "独立作战群", "Specjalna Grupa Operacyjna": "特别作战群", "Dowództwo Operacyjne": "作战司令部" };
      return (polishPlaces.get(group[2]) || group[2]) + (suffix[group[1]] || "作战群");
    }
  }
  const knownChinese = /^(?:\d+(?:st|nd|rd|th) (?:Area|Police) Army|Wuhan High Command) ([\p{Script=Han}]+)$/u.exec(label)?.[1];
  if (knownChinese) return simplify(knownChinese);
  const warArea = /^(\w+) War Area$/i.exec(label)?.[1]?.toLowerCase();
  const areaNumber = ordinalWords.indexOf(warArea) + 1;
  if (areaNumber) return chineseOrdinal(areaNumber) + "战区";
  if (/^Yangtze War Area$/i.test(label)) return "长江战区";
  const china = ["CHI", "XSM", "PRC"].includes(hq?.nationTag);
  const chineseRank = china && /^(\d+)(?:st|nd|rd|th) (Army Group|Army)$/iu.exec(label);
  if (chineseRank) return numbered(chineseRank[1], chineseRank[2].toLowerCase() === "army group" ? "集团军" : "军");
  const group = /^Heeresgruppe (C|Nord|Süd)$/iu.exec(label)?.[1];
  if (group) return ({ Nord: "北方", "Süd": "南方", C: "C" })[group] + "集团军群";
  const roman = /^([IVXLCDM]+)(?:e)?\.? (Armeekorps|Corps d'Armée|Corpo d'Armata|Kolordu)( \(Mot\))?$/u.exec(label);
  if (roman && romanNumber(roman[1])) return numbered(romanNumber(roman[1]), roman[3] ? "摩托化军" : "军");
  const army = /^(\d+)(?:\.|a|e|re) (?:Armee|Armata|Armée)$/u.exec(label);
  if (army) return numbered(army[1], "集团军");
  const homeland = /^(\d+) Homengun$/u.exec(label);
  if (homeland) return numbered(homeland[1], "方面军");
  const directional = /^(Northern|Eastern|Western|Southern|Middle East|Far East|East Africa|West Africa|India|Burma|Ceylon|Malaya) Command$/u.exec(label);
  if (directional) {
    const names = { Northern: "北方", Eastern: "东部", Western: "西部", Southern: "南方",
      "Middle East": "中东", "Far East": "远东", "East Africa": "东非", "West Africa": "西非",
      India: "印度", Burma: "缅甸", Ceylon: "锡兰", Malaya: "马来亚" };
    return names[directional[1]] + "司令部";
  }
  const french = /^Groupe d'Armées (\d+)$/u.exec(label);
  if (french) return numbered(french[1], "集团军群");
  const italian = /^Gruppo d'Armata (Ovest|Est|Sud)$/u.exec(label);
  if (italian) return ({ Ovest: "西部", Est: "东部", Sud: "南部" })[italian[1]] + "集团军群";
  const turkish = /^(Birinci|[İI]kinci|Üçüncü|Üçüncüsü|Dördüncü|Altıncı|Yedinci|Sekizinci|Dokuzuncu) (Ordu(?:su)?|Kolordu(?:su)?)$/u.exec(label);
  if (turkish) {
    const rank = { Birinci: 1, İkinci: 2, Ikinci: 2, Üçüncü: 3, Üçüncüsü: 3, Dördüncü: 4,
      Altıncı: 6, Yedinci: 7, Sekizinci: 8, Dokuzuncu: 9 };
    return numbered(rank[turkish[1]], turkish[2].startsWith("Ordu") ? "集团军" : "军");
  }
  return chineseUnit(label) || russianUnit(label) || englishUnit(label, hq || {});
}

function localizedText(original, alias, style) {
  if (!alias || alias === original || style === "original") return original;
  if (style === "zh") return alias;
  return style === "dual" ? alias + " · " + original : original;
}

function chineseAlias(record, interpret) {
  const label = record?.label || "";
  // A user-authored name is kept literally. Older rosters can derive an alias
  // on display from the same rules used when compiling current rosters.
  if (!label || record.customLabel === true) return "";
  return record.labelZh || interpret(record) || (cjk.test(label) ? simplify(label) : "");
}

function withDisplayOrdinal(label, unit) {
  const ordinal = unit?.origin?.displayOrdinal;
  return label && unit.customLabel !== true && Number.isSafeInteger(ordinal) && ordinal > 0
    ? label + " · #" + String(ordinal).padStart(2, "0") : label;
}

export function divisionDisplayName(unit, style = "original") {
  const label = unit?.label || "";
  const alias = style === "original" ? "" : chineseAlias(unit, inferredDivisionAlias);
  return withDisplayOrdinal(localizedText(label, alias, style), unit);
}

export function hqDisplayName(hq, style = "original") {
  const label = hq?.label || "";
  return localizedText(label, style === "original" ? "" : chineseAlias(hq, inferredHqAlias), style);
}

function searchTerms(records) {
  return [...new Set(records.filter(value => typeof value === "string" && value.trim())
    .flatMap(value => [value, canonical(value)]))];
}

export function divisionSearchTerms(unit) {
  const original = unit?.label || "";
  const alias = chineseAlias(unit, inferredDivisionAlias);
  return searchTerms([original, alias, withDisplayOrdinal(original, unit), withDisplayOrdinal(alias, unit)]);
}

export function hqSearchTerms(hq) {
  return searchTerms([hq?.label, chineseAlias(hq, inferredHqAlias), hq?.commander]);
}

export function stationLabelOverride(unit, language) {
  // The host is Yan'an City. The parcel's inherited label names one county in
  // the prefecture, which is not a suitable name for the opening location.
  return language === "zh" && unit?.anchor?.featureId === "CN_CITY_17275852B97849821920285" ? "延安" : "";
}

export function withChineseRosterLabels(pack) {
  const render = (record, interpret) => {
    const alias = chineseAlias(record, interpret);
    return alias && alias !== record.label ? { ...record, labelZh: alias } : record;
  };
  return {
    ...pack,
    divisions: pack.divisions.map(record => render(record, inferredDivisionAlias)),
    headquarters: pack.headquarters.map(record => render(record, inferredHqAlias)),
  };
}

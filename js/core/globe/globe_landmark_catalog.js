const MODERN = ["blank_base", "modern_world"];
const PREWAR = [...MODERN, "hoi4_1936", "hoi4_1939"];
// These are choices for the illustrated scenes. The cited sources describe
// real buildings and their dates. Alternate-history survival is curated here.
const INCLUDING_TNO = [...PREWAR, "tno_1962"];

export const GLOBE_LANDMARK_CATALOG = [
  {
    id: "shanghai-customs-house", names: { zh: "江海关钟楼", en: "Shanghai Customs House" },
    coordinates: [121.4852, 31.2387], shape: "clock", heightMeters: 79.2,
    validFromYear: 1927, scenarioIds: INCLUDING_TNO,
    source: "https://www.meet-in-shanghai.net/en/news/iconic-customs-house-opens-to-public-for-urban-art-season-035948/",
  },
  {
    id: "oriental-pearl-tower", names: { zh: "东方明珠", en: "Oriental Pearl Tower" },
    coordinates: [121.4952, 31.2419], shape: "pearl", heightMeters: 468,
    validFromYear: 1994, scenarioIds: MODERN,
    source: "https://english.shanghai.gov.cn/en-Latest-WhatsNew/20240930/57966196af434811aec2d86ba75fc7a6.html",
  },
  {
    id: "tokyo-station-marunouchi", names: { zh: "东京站丸之内站舍", en: "Tokyo Station Marunouchi" },
    coordinates: [139.7657, 35.6812], shape: "dome", heightMeters: 35,
    validFromYear: 1914, scenarioIds: INCLUDING_TNO,
    source: "https://www.tokyostationcity.com/en/learning/",
  },
  {
    id: "eiffel-tower", names: { zh: "埃菲尔铁塔", en: "Eiffel Tower" },
    coordinates: [2.2945, 48.8583], shape: "lattice", heightMeters: 324,
    validFromYear: 1889, scenarioIds: INCLUDING_TNO,
    source: "https://www.toureiffel.paris/en/the-monument/history",
  },
  {
    id: "big-ben", names: { zh: "大本钟", en: "Big Ben" },
    coordinates: [-.1246, 51.5007], shape: "clock", heightMeters: 96,
    validFromYear: 1859, scenarioIds: INCLUDING_TNO,
    source: "https://www.parliament.uk/about/living-heritage/building/palace/big-ben/building-clock-tower/key-dates-/",
  },
  {
    id: "brandenburg-gate", names: { zh: "勃兰登堡门", en: "Brandenburg Gate" },
    coordinates: [13.3777, 52.5163], shape: "gate", heightMeters: 26,
    validFromYear: 1791, scenarioIds: PREWAR,
    source: "https://www.visitberlin.de/en/brandenburg-gate",
  },
  {
    id: "empire-state-building", names: { zh: "帝国大厦", en: "Empire State Building" },
    coordinates: [-73.9857, 40.7484], shape: "stepped", heightMeters: 381,
    validFromYear: 1931, scenarioIds: INCLUDING_TNO,
    source: "https://www.esbnyc.com/about/history",
  },
  {
    id: "moscow-kremlin-spasskaya", names: { zh: "克里姆林宫救世主塔", en: "Kremlin Spasskaya Tower" },
    coordinates: [37.6217, 55.7525], shape: "spire", heightMeters: 71,
    validFromYear: 1491, scenarioIds: [...PREWAR, "rcw_1919"],
    source: "https://whc.unesco.org/en/list/0545/",
  },
  {
    id: "giza-khufu", names: { zh: "胡夫金字塔", en: "Great Pyramid of Giza" },
    coordinates: [31.1342, 29.9792], shape: "pyramid", heightMeters: 146.5,
    // 1 is the first supported calendar year. The pyramid predates it.
    validFromYear: 1, scenarioIds: INCLUDING_TNO,
    source: "https://egymonuments.gov.eg/monuments/the-great-pyramid/",
  },
  {
    id: "agra-taj-mahal", names: { zh: "泰姬陵", en: "Taj Mahal" },
    coordinates: [78.0421, 27.1751], shape: "mausoleum", heightMeters: 73,
    validFromYear: 1648, scenarioIds: INCLUDING_TNO,
    source: "https://whc.unesco.org/en/list/252/",
  },
  {
    id: "sydney-opera-house", names: { zh: "悉尼歌剧院", en: "Sydney Opera House" },
    coordinates: [151.2153, -33.8568], shape: "sails", heightMeters: 65,
    validFromYear: 1973, scenarioIds: MODERN,
    source: "https://www.sydneyoperahouse.com/classical-music/tempo-primo",
  },
  {
    id: "dubai-burj-khalifa", names: { zh: "哈利法塔", en: "Burj Khalifa" },
    coordinates: [55.2744, 25.1972], shape: "needle", heightMeters: 828,
    validFromYear: 2010, scenarioIds: MODERN,
    source: "https://www.burjkhalifa.ae/en/assets/FACT-SHEET.pdf",
  },
  {
    id: "tokyo-tower", names: { zh: "东京塔", en: "Tokyo Tower" },
    coordinates: [139.7454, 35.6586], shape: "radio", heightMeters: 333,
    validFromYear: 1958, scenarioIds: MODERN,
    source: "https://en.tokyotower.co.jp/company/",
  },
  {
    id: "seoul-sungnyemun", names: { zh: "崇礼门", en: "Sungnyemun" },
    coordinates: [126.9753, 37.5599], shape: "pavilion", heightMeters: 21,
    validFromYear: 1398, scenarioIds: INCLUDING_TNO,
    source: "https://english.seoul.go.kr/wp-content/uploads/2023/05/Captivated_by_Seoul.pdf#page=32",
  },
];

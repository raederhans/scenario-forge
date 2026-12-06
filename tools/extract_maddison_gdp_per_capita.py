"""从 Maddison Project Database 2023 抽取 HOI4 剧本年份的人均 GDP，写成规则文件。

输入是本地缓存的 mpd2023_web.xlsx（CC BY 4.0）与世界银行国家元数据（ISO2→ISO3、地区）。
输出 data/scenario-rules/hoi4.gdp_per_capita.json，构建器只读这个小文件，保证可重复构建。
"""
import argparse
import json
from collections import defaultdict
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path("C:/Users/raede/Desktop/dev/mapcreator/.runtime/source-cache/thematic")
OUTPUT = ROOT / "data/scenario-rules/hoi4.gdp_per_capita.json"
YEARS = (1936, 1939)
# 世界银行地区 → Maddison 地区（用于没有任何 Maddison 数值的国家）。
WB_REGION_TO_MADDISON = {
    "East Asia & Pacific": "East Asia",
    "Europe & Central Asia": "Eastern Europe",
    "Latin America & Caribbean": "Latin America",
    "Middle East & North Africa": "Middle East and North Africa",
    "Middle East, North Africa, Afghanistan & Pakistan": "Middle East and North Africa",
    "North America": "Western Offshoots",
    "South Asia": "South and South East Asia",
    "Sub-Saharan Africa": "Sub Saharan Africa",
}
# 东南亚在 Maddison 里与南亚同组；世界银行把它们放进东亚太平洋。
SOUTHEAST_ASIA = {"BRN", "KHM", "IDN", "LAO", "MYS", "MMR", "PHL", "SGP", "THA", "TLS", "VNM", "PNG", "FJI"}
# 太平洋岛屿与澳新：澳新单列 Western Offshoots，其余岛屿按东南亚水平。
OCEANIA_OFFSHOOTS = {"AUS", "NZL"}


def load_rows(path: Path):
    sheet = openpyxl.load_workbook(path, read_only=True)["Full data"]
    rows = sheet.iter_rows(values_only=True)
    header = next(rows)
    for row in rows:
        yield dict(zip(header, row))


def nearest(series: dict, year: int, window: int = 8):
    for offset in range(window + 1):
        for candidate in (year - offset, year + offset):
            if series.get(candidate):
                return series[candidate], candidate
    return None, None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--maddison", type=Path, default=CACHE / "maddison/mpd2023_web.xlsx")
    parser.add_argument("--wb-countries", type=Path, default=CACHE / "wdi-population/countries.json")
    args = parser.parse_args()
    gdppc = defaultdict(dict)
    population = defaultdict(dict)
    region_of = {}
    for row in load_rows(args.maddison):
        code = row["countrycode"]
        region_of[code] = row["region"]
        if row["gdppc"]:
            gdppc[code][int(row["year"])] = float(row["gdppc"])
        if row["pop"]:
            population[code][int(row["year"])] = float(row["pop"])
    wb = json.loads(args.wb_countries.read_bytes())[1]
    iso2_to_iso3 = {item["iso2Code"]: item["id"] for item in wb if item["region"]["value"].strip() != "Aggregates"}
    wb_region = {item["id"]: item["region"]["value"].strip() for item in wb}

    output = {
        "source": {
            "dataset": "Maddison Project Database 2023",
            "license": "CC BY 4.0",
            "citation": "Bolt, J. and van Zanden, J. L. (2024), Maddison style estimates of the evolution of the world economy: A new 2023 update, Journal of Economic Surveys.",
            "unit": "GDP per capita, 2011 international dollars",
        },
        "method": "国家年份缺值时取前后 8 年内最近的观测；仍缺则用同一 Maddison 地区当年有值国家的人口加权平均。"
                  "总量按美国名义 GDP 校准成当年美元。",
        "us_nominal_gdp_billion": {"1936": 84.9, "1939": 92.2},
        "iso2_to_iso3": iso2_to_iso3,
        "years": {},
    }
    for year in YEARS:
        countries = {}
        totals = defaultdict(lambda: [0.0, 0.0])
        for code, series in gdppc.items():
            value, used = nearest(series, year)
            if value is None:
                continue
            countries[code] = round(value)
            weight, _ = nearest(population[code], year, 15)
            if weight:
                totals[region_of[code]][0] += value * weight
                totals[region_of[code]][1] += weight
        regions = {region: round(total / weight) for region, (total, weight) in totals.items() if weight}
        output["years"][str(year)] = {"countries": dict(sorted(countries.items())), "regions": dict(sorted(regions.items()))}
    fallback = {}
    for iso3 in sorted(set(iso2_to_iso3.values())):
        if iso3 in OCEANIA_OFFSHOOTS:
            fallback[iso3] = "Western Offshoots"
        elif iso3 in SOUTHEAST_ASIA or wb_region.get(iso3) == "East Asia & Pacific" and iso3 not in {"CHN", "JPN", "KOR", "PRK", "MNG", "TWN", "HKG", "MAC"}:
            fallback[iso3] = "South and South East Asia"
        elif iso3 in region_of:
            fallback[iso3] = region_of[iso3]
        elif wb_region.get(iso3) in WB_REGION_TO_MADDISON:
            fallback[iso3] = WB_REGION_TO_MADDISON[wb_region[iso3]]
    output["region_of"] = fallback
    OUTPUT.write_text(json.dumps(output, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(OUTPUT.relative_to(ROOT), {year: len(output["years"][str(year)]["countries"]) for year in YEARS})


if __name__ == "__main__":
    main()

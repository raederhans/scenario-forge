"""Carry credits for adapted geographic data into the published map manifest."""

import json
from pathlib import Path


def parcel_attribution(data_dir: Path) -> dict:
    rules = data_dir / "scenario-rules"
    if not (rules / "world_parcels.json").is_file():
        return {}

    def read(filename):
        return json.loads((rules / filename).read_text(encoding="utf-8"))

    boundaries = read("world_parcels.json")["sources"]
    sources = {key: {"credit": source["credit"], "source": source["download"]}
               for key, source in boundaries.items()}
    tolima = read("parcel_tolima.json")["source_provenance"]
    banggai = read("parcel_banggai.json")["source"]
    sources.update({
        "COL": {"credit": f"{tolima['publisher']}, {tolima['dataset']}, {tolima['license']}",
                "source": tolima["fixed_geometry_snapshot"]},
        "IDN": {"credit": f"{banggai['boundarySource']}, 2020, via geoBoundaries, {banggai['boundaryLicense']}",
                "source": banggai["gjDownloadURL"]},
        "HK": {"credit": "District boundaries © Government of the Hong Kong Special Administrative Region, "
                         "Home Affairs Department. Simplified and clipped to the mapped coastline.",
               "source": "https://data.gov.hk/en-data/dataset/hk-had-json1-hong-kong-administrative-boundaries",
               "terms": "https://data.gov.hk/en/terms-and-conditions"},
        "land": {"credit": "Natural Earth 1:10m land, islands and named geography, public domain",
                 "source": "https://www.naturalearthdata.com/"},
        "names": {"credit": "GeoNames. Selected places, modified positions and translated names. CC BY 4.0.",
                  "source": "https://www.geonames.org/export/"},
        "historical_checks": {
            "credit": "Instytut Historii PAN, Atlas Fontium. Tomasz Panecki, Polska – województwa (ok. 1934) "
                      "and Atlas Polski Niepodległej, powiaty (1931). Historical boundary checks, CC BY 4.0.",
            "source": "https://data.atlasfontium.pl/layers/geonode:a__1934_rp_wojewodztwa/metadata_detail",
            "counties": "https://data.atlasfontium.pl/layers/geonode:p_19310/metadata_detail",
        },
    })
    return {
        "adaptations": "Selected boundaries have been simplified, regrouped and fitted to the map. "
                       "Scenario territories and historical interpretations are independent of the source publishers.",
        "licenses": {
            "CC BY 4.0": "https://creativecommons.org/licenses/by/4.0/",
            "CC BY 3.0": "https://creativecommons.org/licenses/by/3.0/",
            "CC BY 3.0 IGO": "https://creativecommons.org/licenses/by/3.0/igo/",
            "Statistics Canada Open Licence": "https://www.statcan.gc.ca/en/reference/licence",
        },
        "sources": sources,
    }

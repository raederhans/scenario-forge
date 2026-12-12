"""Build opening diplomatic relationships from a local TNO installation."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scenario_builder.hoi4.politics import (
    DATE_RE,
    GAME_TAG_ALIASES,
    _date,
    _parse,
    evaluate_histories,
    read_histories,
)

SCENARIO = "tno_1962"
VERSION = "1.10.0c"
CUTOFF = "1962.1.1.12"
OUTPUT = ROOT / "data/scenarios" / SCENARIO / "relations.json"
MOD_ROOT = Path("C:/Program Files (x86)/Steam/steamapps/workshop/content/394360/2438003901")

BLOCS = {
    "Pakt": "einheitspakt",
    "OFN": "organization_of_free_nations",
    "Sphere": "japanese_co_prosperity_sphere",
    "TRI": "triumvirate",
}
STATUS_NAMES = {
    "Pakt_Leader": ("主导国", "Leading Power"),
    "Pakt_Military_Authority": ("军事管辖区", "Military Authority"),
    "Pakt_Protektorat": ("保护国", "Protectorate"),
    "Pakt_Integrated_Reichskommissariat": ("一体化专员辖区", "Integrated Reichskommissariat"),
    "Pakt_Autonomous_Reichskommissariat": ("自治专员辖区", "Autonomous Reichskommissariat"),
    "Pakt_Reichsland": ("帝国领", "Reich Territory"),
    "Pakt_Marionettenstaat": ("傀儡国", "Puppet State"),
    "Pakt_Mitstreiter": ("协力国", "Associated Partner"),
    "Pakt_Bundnispartner": ("盟约伙伴", "Treaty Partner"),
    "Pakt_Ordensstaat": ("骑士团国", "Order-State"),
    "Pakt_Observer": ("观察员", "Observer"),
    "OFN_Leader_of_The_Free_World": ("主导国", "Leading Power"),
    "OFN_Independent_Member": ("独立成员", "Independent Member"),
    "OFN_Dependent_Member": ("依附成员", "Dependent Member"),
    "OFN_Military_Government": ("军事政府", "Military Government"),
    "OFN_Mandate": ("托管地", "Mandated Territory"),
    "OFN_Interim_Authority": ("临时当局", "Interim Authority"),
    "OFN_Observer": ("观察员", "Observer"),
    "OFN_Suspended_Member": ("暂停成员资格", "Suspended Member"),
    "Sphere_Leader": ("主导国", "Leading Power"),
    "Sphere_Core_Member": ("核心成员", "Core Member"),
    "Sphere_Chinese_Warlord": ("中国地方军阀", "Chinese Warlord"),
    "Sphere_Corporate_Dependency": ("企业属地", "Corporate Dependency"),
    "Sphere_Imp_Protectorate": ("帝国保护国", "Imperial Protectorate"),
    "Sphere_Fully_Dependent": ("全面依附国", "Fully Dependent Member"),
    "Sphere_Economic_Dependent": ("经济依附国", "Economically Dependent Member"),
    "Sphere_Coequal": ("平等成员", "Coequal Member"),
    "Sphere_Observer": ("观察员", "Observer"),
    "TRI_Founder_IT": ("创始国", "Founding Member"),
    "TRI_Founder_IB": ("创始国", "Founding Member"),
    "TRI_Founder_TR": ("创始国", "Founding Member"),
    "TRI_Member": ("成员国", "Member"),
    "TRI_Member_Client": ("附属成员", "Client Member"),
    "TRI_Observer": ("观察员", "Observer"),
}
AUTONOMY_NAMES = {
    "autonomy_associated": ("联系国", "Associated State"),
    "autonomy_autonomous_reichskommissariat": ("自治专员辖区", "Autonomous Reichskommissariat"),
    "autonomy_china_warlord_regime": ("军阀政权", "Warlord Government"),
    "autonomy_collaborator_puppet_state": ("合作主义傀儡国", "Collaborationist Puppet State"),
    "autonomy_colonial_government": ("殖民政府", "Colonial Government"),
    "autonomy_colony": ("殖民地", "Colony"),
    "autonomy_heavily_associated": ("紧密联系国", "Closely Associated State"),
    "autonomy_integrated_reichskommissariat": ("一体化专员辖区", "Integrated Reichskommissariat"),
    "autonomy_military_government": ("军事政府", "Military Government"),
    "autonomy_reliant": ("依附国", "Reliant State"),
    "autonomy_satellite": ("卫星国", "Satellite State"),
}


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8-sig")


def opening_entries(entries):
    dated = [(key, value) for key, value in entries if DATE_RE.fullmatch(key)]
    yield from ((key, value) for key, value in entries if not DATE_RE.fullmatch(key))
    for date, entries in sorted(dated, key=lambda item: _date(item[0])):
        if isinstance(entries, list) and _date(date) <= _date(CUTOFF):
            yield from entries


def opening_relations(histories, known_statuses):
    statuses, subjects, spheres = {}, {}, {}

    def execute(scope, entries):
        for key, value in opening_entries(entries):
            if key in {"add_ideas", "remove_ideas"}:
                ideas = [idea for idea, _ in value] if isinstance(value, list) else [value]
                active = statuses.setdefault(scope, {})
                for idea in ideas:
                    if idea in known_statuses:
                        if key == "remove_ideas":
                            active.pop(idea, None)
                        else:
                            active[idea] = True
            elif key == "set_autonomy" and isinstance(value, list):
                fields = dict(value)
                target = fields.get("target")
                kind = fields.get("autonomy_state") or fields.get("autonomous_state")
                if target in histories and kind:
                    subjects[target] = (scope, kind)
            elif key.startswith("econ_join_sphere_") and value == "yes":
                spheres[scope] = (key.removeprefix("econ_join_sphere_"), "explicit")
            elif key in histories and isinstance(value, list):
                execute(key, value)

    for tag, source in histories.items():
        execute(tag, _parse(source))
    return {tag: tuple(active) for tag, active in statuses.items() if active}, subjects, spheres


def sphere_target(entries):
    variable = dict(entries).get("set_variable")
    return dict(variable).get("ECON_SPHERE_LEADER") if isinstance(variable, list) else None


def apply_sphere_initializer(spheres, sources, politics, factions, subjects):
    rules = dict(_parse(sources)).get("TNO_Spheres_init")
    if not isinstance(rules, list):
        raise ValueError("Missing TNO_Spheres_init")
    for scope, entries in rules:
        leader = sphere_target(entries) if isinstance(entries, list) else None
        if not leader:
            if isinstance(entries, list) and "set_variable" not in dict(entries):
                continue
            raise ValueError(f"Unsupported economic sphere rule: {scope}")
        if scope == "every_country":
            limit = dict(entries).get("limit")
            tests = dict(limit).get("OR") if isinstance(limit, list) and len(limit) == 1 else None
            if not tests or any(key != "tag" for key, _ in tests):
                raise ValueError("Unsupported explicit economic sphere selector")
            for _, tag in tests:
                spheres[tag] = (leader, "explicit")
        elif scope == "for_each_scope_loop":
            array = dict(entries).get("array", "")
            owner, _, group = array.partition(".")
            if group == "faction_members":
                alliance = politics.get(owner, {}).get("alliance")
                if not alliance or factions[alliance]["leader"] != owner:
                    raise ValueError(f"Cannot resolve formation membership for {array}")
                for tag, record in politics.items():
                    if record["alliance"] == alliance:
                        spheres[tag] = (leader, "faction")
            elif group == "subjects":
                for tag, (parent, _) in subjects.items():
                    if parent == owner:
                        spheres[tag] = (leader, "subject")
            else:
                raise ValueError(f"Unsupported economic sphere scope: {array}")
        else:
            spheres[scope] = (leader, "explicit")
    return spheres


def source_mapping(countries, identities, custom_tags, histories, aliases):
    explicit = identities.get("original_to_project", {})
    custom = set(identities.get("preserved_custom", {})) | set(custom_tags)
    # The map's Japanese residency uses the KOR tag of the source's releaseable Korea.
    custom.add("KOR")
    reviewed = {}
    for game_tag, record in explicit.items():
        tag = record["default_project_tag"]
        if tag and tag in countries and tag not in custom and game_tag in histories:
            reviewed[tag] = game_tag
    alias_targets = set(aliases.values())
    for tag in countries:
        if tag in reviewed or tag in custom:
            continue
        source = aliases.get(tag, tag)
        entry = explicit.get(source)
        if entry and entry["default_project_tag"] != tag:
            # Some verified one-to-one source tags (ULS is one) still use an
            # existing project alias when the newer tag has no project entry.
            if tag not in aliases or entry["policy"] != "one_to_one" or entry["default_project_tag"] in countries:
                continue
        if source in histories and (tag in aliases or source not in alias_targets):
            reviewed[tag] = source
    # The map gives active Bechuanaland its own BTS code and also has an inactive BOT release entry.
    if countries.get("BTS", {}).get("feature_count") and not countries.get("BOT", {}).get("feature_count") and "BTS" in histories:
        reviewed.pop("BOT", None)
        reviewed["BTS"] = "BTS"
    return reviewed


def bilingual(names):
    return dict(zip(("zh", "en"), names))


def build_relations(countries, identities, custom_tags, histories, status_definitions, sphere_script, aliases=None):
    definitions = dict(dict(_parse(status_definitions))["ideas"])["hidden_ideas"]
    known_statuses = set(dict(definitions)) & STATUS_NAMES.keys()
    source_statuses, subjects, spheres = opening_relations(histories, known_statuses)
    politics, factions, _ = evaluate_histories(histories, CUTOFF)
    apply_sphere_initializer(spheres, sphere_script, politics, factions, subjects)
    sources = source_mapping(countries, identities, custom_tags, histories, aliases or {})
    source_to_project = {source: tag for tag, source in sources.items()}
    if len(source_to_project) != len(sources):
        raise ValueError("Multiple project country identities map to one source tag")

    active_tags = {tag for tag, country in countries.items() if country.get("feature_count")}
    pending = list(active_tags)
    while pending:
        parent = countries[pending.pop()].get("parent_owner_tag")
        if parent in countries and parent not in active_tags:
            active_tags.add(parent)
            pending.append(parent)

    by_tag = {}
    for project_tag in sorted(active_tags):
        source_tag = sources.get(project_tag)
        record = {}
        statuses = source_statuses.get(source_tag, ())
        if len(statuses) > 1:
            raise ValueError(f"Multiple starting status ideas for {source_tag}: {statuses}")
        if statuses:
            status = statuses[0]
            record.update(status=status, bloc=BLOCS[status.split("_", 1)[0]])
        if source_tag in spheres:
            leader, basis = spheres[source_tag]
            if source_to_project.get(leader) in active_tags:
                record.update(sphere=source_to_project[leader], sphereSource=basis)
        if source_tag in subjects:
            parent, kind = subjects[source_tag]
            if kind in AUTONOMY_NAMES and source_to_project.get(parent) in active_tags:
                record.update(sourceParent=source_to_project[parent], sourceSubjectKind=kind)
        if record:
            by_tag[project_tag] = {"sourceTag": source_tag, **record}

    def supplement(tag, seen):
        if tag in seen:
            return
        country = countries[tag]
        parent = country.get("parent_owner_tag")
        if tag not in sources and parent in active_tags and country.get("subject_kind"):
            supplement(parent, seen | {tag})
            parent_sphere = by_tag.get(parent, {}).get("sphere")
            if parent_sphere:
                by_tag.setdefault(tag, {}).update(sphere=parent_sphere, sphereSource="inherited", sphereVia=parent)

    for tag in sorted(active_tags):
        supplement(tag, set())
    used_statuses = {item["status"] for item in by_tag.values() if "status" in item}
    used_autonomies = {item["sourceSubjectKind"] for item in by_tag.values() if "sourceSubjectKind" in item}
    return {
        "version": 1,
        "sourceVersion": VERSION,
        "asOf": "1962-01-01",
        "byTag": dict(sorted(by_tag.items())),
        "statuses": {key: bilingual(STATUS_NAMES[key]) for key in sorted(used_statuses)},
        "subjectKinds": {key: bilingual(AUTONOMY_NAMES[key]) for key in sorted(used_autonomies)},
    }


def build_from_mod(mod: Path):
    if f'version="{VERSION}"' not in read(mod / "descriptor.mod").splitlines():
        raise ValueError(f"Expected TNO {VERSION} at {mod}")
    rules = ROOT / "data/scenario-rules"
    return build_relations(
        json.loads(read(OUTPUT.with_name("countries.json")))["countries"],
        json.loads(read(rules / f"{SCENARIO}.identity_map.json")),
        json.loads(read(rules / f"{SCENARIO}.country_profiles.json"))["custom"],
        read_histories(mod / "history/countries"),
        read(mod / "common/ideas/TNO_zz_FactionStatus_ideas.txt"),
        read(mod / "common/scripted_effects/TNO_Spheres_scripted_effects.txt"),
        GAME_TAG_ALIASES[SCENARIO],
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mod-root", type=Path, default=MOD_ROOT)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    payload = build_from_mod(args.mod_root)
    serialized = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    if args.check:
        if read(OUTPUT) != serialized:
            raise SystemExit(f"{OUTPUT.name} is out of date")
    else:
        OUTPUT.write_text(serialized, encoding="utf-8", newline="\n")
    for key in ("status", "sphere", "sourceSubjectKind"):
        print(f"{key}: {sum(key in item for item in payload['byTag'].values())}")


if __name__ == "__main__":
    main()

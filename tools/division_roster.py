"""Extract the static land divisions selected by a HOI4-format bookmark."""

from collections import Counter, defaultdict
from dataclasses import dataclass, field
from functools import cache
import re
from pathlib import Path

from scenario_builder.hoi4.politics import DATE_RE, GAME_TAG_ALIASES, _date, _parse


OOB_KEYS = {"oob", "set_oob", "load_oob"}
BRANCH_KEYS = {"if", "else_if", "else"}
STATE_OWNERSHIP_KEYS = {"owner", "transfer_state", "transfer_state_to"}
STATE_TRANSFER_KEYS = STATE_OWNERSHIP_KEYS - {"owner"}
BOOKMARK_ACTIVATIONS = {("GER", "GER_reichsprotektorat_bohemia_moravia"): "RKH"}
VANILLA_SCENARIOS = {"hoi4_1936", "hoi4_1939"}
BASE_GAME_DLC = frozenset({
    "Waking the Tiger", "Together for Victory", "Death or Dishonor", "Man the Guns",
})
EXPANDED_DLC = frozenset({
    "No Step Back", "No Compromise, No Surrender", "Gotterdammerung", "La Resistance",
    "By Blood Alone", "Peace For Our Time", "Arms Against Tyranny",
})
COUNTRY_TAG = re.compile(r"[A-Z][A-Z0-9]{2}")
ROSTER_OVERRIDES = {
    "hoi4_1936": {"SCF": "SIC", "YUE": "GDC", "LUQ": "SND", "GMA": "GSM"},
    "hoi4_1939": {"SCF": "SIC", "BOM": "RKH", "GMA": "GSM"},
    "tno_1962": {"QMA": "QIN"},
}
COMMAND_LEVELS = ("theater", "army_group", "army", "corps")
QUOTED_OR_COMMENT = re.compile(r'"(?:\\.|[^"\\])*"|#[^\n]*')
ANNOTATED_NAME = re.compile(r'^#\s*(?:name\s*=\s*)?"((?:\\.|[^"\\])+)"', re.IGNORECASE)
COMMENTED_ASSIGNMENT = re.compile(r"^#+\s*(?:[{}]|\w+\s*=)")
COMMAND_HEADING_RULES = {
    # The rules are scoped to reviewed opening files. A geographic command can
    # occupy an equivalent level without changing its original designation.
    "fra": (
        (0, r"Grand Quartier Général|Th[ée]atre d'Opérations .+|.+ Theatre|(?:Northern|Southern) France Region|Troupes d'Indochine"),
        (1, r"Groupe d'Armées \d+"),
        (2, r"(?:[0-9]+(?:re|e) Armée|Armée d'Ardennes|Troupes (?:de Alger|de Tunisie|du Maroc)|Groupement des Forces Mobiles du Levant)"),
        (3, r"(?:[IVXLCDM]+e Corps d'Armée|Corps de Coloniale|Région Militaire de Paris)"),
    ),
    "ita": (
        (0, r"Commando Superiore .+|Forze Armate dell Isole Italiana dell'Egeo"),
        (1, r"Gruppo d'Armata .+"),
        (2, r"\d+a Armata|Armata dell'Africa Orientale Italiana"),
        (3, r"(?:[IVXLCDM]+ )?Corpo d'Armata(?: .+)?"),
    ),
    "chi": (
        (0, r"Kuomintang (?:Army|Reserves)|Beiping-Tianjin Area|\w+ War Area"),
        (1, r"\d+(?:st|nd|rd|th) Army Group"),
        (2, r"\d+(?:st|nd|rd|th) Army"),
        (3, r"29 Juntuan"),
    ),
    "tno_chi": (
        (1, r"\d+(?:st|nd|rd|th) Area Army"),
        (2, r"Wuhan High Command|Police Army"),
    ),
    "eng": (
        (0, r".+ THEATRE|Far East Command|Ceylon Command|Malaya Command"),
        (1, r"Aldershot Command|Scottish Command|(?:Northern|Eastern|Western|Southern|Northern Ireland|Middle East|East Africa|West Africa) Command|London District"),
        (2, r"British Troops in (?:Egypt|the Sudan)"),
    ),
    "jap": (
        (0, r"Home Islands Defense Force|Pacific Island Defense Forces|Kwantung (?:Area )?Army|Kita-Shina Ichigun|China Expeditionary Area Army"),
        (2, r"(?:Kita|Chuo|Roppou|Taiwan|Hoppou Manchuko|\d+|Mouko) Homengun|Chosen Gun|Chumo Gun|Konkyochi Shiatagun|Kwantung Defense Force"),
    ),
    "usa": (
        (0, r"(?:CONUS|Pacific) Theater"),
        (3, r"[IVXLCDM]+ Army Corps"),
    ),
    "pol": (
        (0, r"Sztab Generalny Wojska Polskiego"),
        (2, r"Armia .+"),
        (3, r"(?:GO|SGO|Specjalna Grupa Operacyjna|Grupa Operacyjna|Dowództwo Operacyjne) .+"),
    ),
    "fin": (
        (0, r"Suomen Pääesikunta"),
        (2, r"Kannaksen Armeija"),
        (3, r"[IVXLCDM]+ Corps"),
    ),
    "yug": (
        (0, r"Vojska Kraljevine Jugoslavije"),
        (1, r"\d+\. Grupa Vojska"),
        (2, r"(?:\d+\. |Obalnim )(?:Teritorijalna )?Armija"),
    ),
    "rom": (
        (0, r"Fortele Terestre Române"),
        (3, r"Corp (?:\d+ Armata|Alpinisti)"),
    ),
    "bel": (
        (0, r"L'Armée Belge"),
        (3, r"(?:[IVXLCDM]+ Corps d'Armée|Corps d'Cavalerie)"),
    ),
    "hol": (
        (0, r"OLZ (?:Nederland|Indië)"),
        (2, r"(?:Commandant )?Veldleger|Koninklijk Nederlands-Indisch Leger"),
        (3, r"\d+e Legerkorps"),
    ),
    "swi": (
        (0, r"Schweizer Armee"),
        (3, r"\d+\. Armeekorps"),
    ),
    "tur": (
        (0, r"Türk (?:Ordusu|Kara Kuvvetleri)"),
        (2, r"\w+ Ordu(?:su)?(?: Ordu)?"),
        (3, r"(?:[IVXLCDM]+\.|\w+) Kolordu(?:su)?"),
    ),
    "raj": (
        (0, r"INDIA & BURMA THEATRE|India Command"),
        (1, r"Army of India"),
        (2, r"(?:Northern|Eastern|Southern|Burma) Command"),
    ),
    "cze": (
        (0, r"Československá Vojenská Jednotka"),
        (2, r"[IVXLCDM]+ Armád[ay]"),
    ),
    "aus": (
        (0, r"Österreichisches Bundesheer"),
        (3, r"[IVXLCDM]+ Korps"),
    ),
    "hun": (
        (0, r"Honvédelmi F[õő]parancsnokság"),
        (3, r"[IVXLCDM]+ Hadtest"),
    ),
    "bul": (
        (0, r"Bulgarski Glavno Komandvane"),
        (2, r"\d+-(?:va|ra|ta) Armija"),
    ),
    "prc": ((2, r"Eighth Route Army"),),
}
VANILLA_COMMAND_COUNTRIES = (set(COMMAND_HEADING_RULES) - {"tno_chi"}) | {"ger", "sov"}
UNIT_TYPES = {
    "armored_car": "recon",
    "bicycle_battalion": "inf",
    "cavalry": "cav",
    "garrison": "gar",
    "militia": "militia",
    "irregular_infantry": "militia",
    "motorized": "mot",
    "mechanized": "mech",
    "apc": "mech",
    "ifv": "mech",
    "air_assault": "airborne",
    "paratrooper": "airborne",
    "mountaineers": "mountain",
    "marine": "marine",
    "mbt": "arm",
    "heavy_tank": "arm",
    "artillery": "art",
    "artillery_brigade": "art",
    "mot_artillery_brigade": "art",
    "anti_tank_brigade": "at",
    "anti_air_brigade": "aa",
}


def _script_files(directory):
    return sorted(directory.glob("*.txt"), key=lambda path: (path.name.casefold(), path.name))


def _fields(entries):
    return {key.lower(): value for key, value in entries} if isinstance(entries, list) else {}


def _blocks(entries, key):
    return [value for name, value in entries if name.lower() == key and isinstance(value, list)]


def _positive_int(value):
    return int(value) if isinstance(value, str) and re.fullmatch(r"[0-9]+", value) and int(value) else None


def _contains_effect(entries, keys):
    return any(key.lower() in keys or key.lower() != "limit" and isinstance(value, list) and _contains_effect(value, keys)
               for key, value in entries)


def _all(conditions):
    return False if False in conditions else None if None in conditions else True


def _any(conditions):
    return True if True in conditions else None if None in conditions else False


def _not(condition):
    return None if condition is None else not condition


@dataclass(frozen=True)
class SourceContext:
    rules: dict
    cutoff: tuple
    dlcs: frozenset


def _evaluate_limit(entries, context):
    if not isinstance(entries, list):
        return [None]
    values = []
    for key, value in entries:
        key = key.lower()
        if key == "has_dlc" and isinstance(value, str):
            condition = value.casefold() in context.dlcs
        elif key == "has_game_rule" and isinstance(value, list):
            fields = _fields(value)
            selected = context.rules.get(str(fields.get("rule", "")).casefold())
            condition = (selected == str(fields.get("option", "")).casefold()) if selected else None
        elif key == "always" and isinstance(value, str):
            condition = {"yes": True, "no": False}.get(value.lower())
        elif key in {"and", "or", "not", "nor", "nand"} and isinstance(value, list):
            nested = _evaluate_limit(value, context)
            condition = _any(nested) if key in {"or", "nor"} else _all(nested)
            if key in {"not", "nor", "nand"}:
                condition = _not(condition)
        elif key.startswith("date") and isinstance(value, str) and DATE_RE.fullmatch(value):
            date = _date(value)
            cutoff = context.cutoff
            condition = {
                "date": cutoff == date,
                "date>": cutoff > date,
                "date<": cutoff < date,
                "date>=": cutoff >= date,
                "date<=": cutoff <= date,
                "date!=": cutoff != date,
            }.get(key)
        else:
            condition = None
        values.append(condition)
    return values


def _branches(key, entries):
    nested = []
    body = []
    inner_chain = False
    for name, value in entries:
        scope = name.lower()
        if scope in {"else_if", "else"} and isinstance(value, list) and not inner_chain:
            nested.append((scope, value))
        else:
            body.append((name, value))
        # A sibling else following an inner if belongs to that inner chain.
        # Some source files also use a terminal else inside the outer if.
        inner_chain = isinstance(value, list) and (scope == "if" or inner_chain and scope == "else_if")
    yield key, body
    for branch, child in nested:
        yield from _branches(branch, child)


def _effective_actions(entries, context, effect_keys, unresolved):
    """Yield actions from the selected portions of an if/else chain."""
    index = 0
    while index < len(entries):
        name, value = entries[index]
        index += 1
        key = name.lower()
        if key == "if" and isinstance(value, list):
            branches = list(_branches(key, value))
            while index < len(entries) and entries[index][0].lower() in {"else_if", "else"}:
                branch, child = entries[index]
                index += 1
                if isinstance(child, list):
                    branches.extend(_branches(branch.lower(), child))
            if not any(_contains_effect(body, effect_keys) for _, body in branches):
                continue
            for branch, body in branches:
                limit = _fields(body).get("limit")
                condition = True if branch == "else" else _all(_evaluate_limit(limit, context))
                if condition is None:
                    unresolved()
                    break
                if condition:
                    yield from _effective_actions(body, context, effect_keys, unresolved)
                    break
        elif key not in BRANCH_KEYS | {"limit"}:
            yield name, value


def _oob_actions(entries, context, source, issues, *, scope=None):
    def unresolved():
        issues.add((source, scope or "", "unresolved_oob_condition"))

    for name, value in _effective_actions(entries, context, OOB_KEYS, unresolved):
        key = name.lower()
        if key in OOB_KEYS and isinstance(value, str):
            if scope:
                yield scope, key, value
            else:
                issues.add((source, "", "unscoped_startup_oob"))
        elif isinstance(value, list) and COUNTRY_TAG.fullmatch(name):
            yield from _oob_actions(value, context, source, issues, scope=name)
        elif isinstance(value, list) and _contains_effect(value, OOB_KEYS):
            issues.add((source, scope or "", "unsupported_oob_scope"))


def _read_default_game_rules(root, parse):
    rules = {}
    for path in _script_files(root / "common/game_rules"):
        for _, value in parse(path):
            fields = _fields(value)
            rule = fields.get("name")
            option = _fields(fields.get("default")).get("name")
            if isinstance(rule, str) and isinstance(option, str):
                rules[rule.casefold()] = option.casefold()
    return rules


@dataclass
class OpeningFiles:
    base: str = ""
    loaded: list[str] = field(default_factory=list)

    def register(self, effect, oob):
        if effect == "load_oob":
            self.loaded.append(oob)
        else:
            self.base = oob

    def names(self):
        return list(dict.fromkeys(name.casefold() for name in (self.base, *self.loaded) if name))


def _history_at_cutoff(entries, cutoff):
    yield [(key, value) for key, value in entries if not DATE_RE.fullmatch(key)]
    dated = [(_date(key), value) for key, value in entries
             if DATE_RE.fullmatch(key) and isinstance(value, list) and _date(key) <= cutoff]
    for _, actions in sorted(dated, key=lambda entry: entry[0]):
        yield actions


def _startup_effects(root, parse):
    for path in _script_files(root / "common/on_actions"):
        contents = path.read_text(encoding="utf-8-sig")
        if not re.search(r"\bon_startup\b", contents, re.IGNORECASE):
            continue
        for actions in _blocks(parse(path), "on_actions"):
            for event in _blocks(actions, "on_startup"):
                for effects in _blocks(event, "effect"):
                    yield path.stem, effects


def _selected_oobs(root, context, parse, startup_effects, issues):
    by_tag = defaultdict(OpeningFiles)
    histories = set()
    for path in _script_files(root / "history/countries"):
        match = re.match(r"^([A-Z][A-Z0-9]{2})(?=$|\s|-)", path.stem)
        if not match:
            continue
        tag = match[1]
        histories.add(tag)
        for values in _history_at_cutoff(parse(path), context.cutoff):
            for scope, effect, oob in _oob_actions(values, context, path.stem, issues, scope=tag):
                by_tag[scope].register(effect, oob)

    startup = defaultdict(list)
    for source, effects in startup_effects:
        if not _contains_effect(effects, OOB_KEYS):
            continue
        for scope, effect, oob in _oob_actions(effects, context, source, issues):
            by_tag[scope].register(effect, oob)
            startup[scope].append(oob)
    return by_tag, histories, startup


def _ownership_actions(entries, context, unresolved, *, state=None, nation=None):
    """Recognize statically addressed state changes without executing game effects."""
    for name, value in _effective_actions(entries, context, STATE_OWNERSHIP_KEYS | {"activate_decision"}, unresolved):
        key = name.lower()
        if state and key in {"owner", "transfer_state_to"} and isinstance(value, str) and COUNTRY_TAG.fullmatch(value):
            yield state, value
        elif key == "transfer_state" and nation and isinstance(value, str):
            target = state if value.upper() == "PREV" else _positive_int(value)
            if target:
                yield target, nation
        elif key == "activate_decision" and isinstance(value, str):
            if tag := BOOKMARK_ACTIVATIONS.get((nation, value)):
                yield None, tag
        elif isinstance(value, list):
            if address := _positive_int(name):
                yield from _ownership_actions(value, context, unresolved, state=address, nation=nation)
            elif COUNTRY_TAG.fullmatch(name):
                yield from _ownership_actions(value, context, unresolved, state=state, nation=name)


def _opening_state_owners(root, context, parse, startup_effects):
    owners = {}
    unresolved = set()
    for path in _script_files(root / "history/states"):
        def unresolved_state():
            unresolved.add(path.stem)

        for state in _blocks(parse(path), "state"):
            state_id = _positive_int(_fields(state).get("id"))
            if not state_id:
                continue
            for history in _blocks(state, "history"):
                for actions in _history_at_cutoff(history, context.cutoff):
                    for assigned, tag in _ownership_actions(actions, context, unresolved_state, state=state_id):
                        if assigned == state_id:
                            owners[assigned] = tag
    if not owners:
        return None, {}, set()

    def apply(entries, source, nation=None):
        if not _contains_effect(entries, STATE_TRANSFER_KEYS | {"activate_decision"}):
            return
        for state_id, tag in _ownership_actions(entries, context, lambda: unresolved.add(source), nation=nation):
            if state_id is None:
                activations[tag] = f"bookmark:{source}"
            elif state_id in owners:
                owners[state_id] = tag

    activations = {}
    for path in _script_files(root / "history/countries"):
        tag = path.stem.partition("-")[0].strip()
        if COUNTRY_TAG.fullmatch(tag):
            for actions in _history_at_cutoff(parse(path), context.cutoff):
                apply(actions, path.stem, tag)
    for source, effects in startup_effects:
        apply(effects, source)
    return Counter(owners.values()), activations, unresolved


def _name_pools(root, parse):
    ordered = defaultdict(dict)
    fallbacks = {}
    for path in _script_files(root / "common/units/names_divisions"):
        for group, value in parse(path):
            group = group.casefold()
            for body in _blocks(value, "ordered") if isinstance(value, list) else ():
                for index, options in body:
                    index = _positive_int(index)
                    if index and isinstance(options, list) and options:
                        ordered[group][index] = options[0][0]
            fallback = _fields(value).get("fallback_name")
            if isinstance(fallback, str):
                fallbacks[group] = fallback
    return ordered, fallbacks


def _roman(number):
    parts = []
    for value, letter in ((1000, "M"), (900, "CM"), (500, "D"), (400, "CD"),
                          (100, "C"), (90, "XC"), (50, "L"), (40, "XL"),
                          (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")):
        count, number = divmod(number, value)
        parts.append(letter * count)
    return "".join(parts)


def _format_unit_name(pattern, number):
    if "%s" in pattern:
        pattern = pattern.replace("%s", _roman(number) if number < 4000 else str(number))
    label = pattern.replace("%d", str(number)).strip()
    return "" if re.search(r"%\w", label) else label


def _name_for(division, template_name, name_group, sequence, ordered, fallbacks, annotation):
    explicit = division.get("name")
    if isinstance(explicit, str) and explicit.strip():
        return explicit.strip(), "explicit", False
    division_name = division.get("division_name")
    if isinstance(division_name, str) and division_name.strip():
        return division_name.strip(), "explicit", False
    fields = _fields(division_name)
    name_order = _positive_int(fields.get("name_order"))
    if str(fields.get("is_name_ordered", "yes")).lower() == "yes" and name_order:
        pattern = ordered.get(name_group, {}).get(name_order)
        if pattern and (label := _format_unit_name(pattern, name_order)):
            return label, "pool", False
    if annotation:
        return annotation, "comment", True
    pattern = fallbacks.get(name_group)
    if name_order and pattern and (label := _format_unit_name(pattern, name_order)):
        return label, "generated", False
    return f"{name_order or sequence}. {template_name or 'Division'}", "generated", False


def _preset_for(template):
    categories = Counter()
    regiments = template.get("regiments", [])
    if not isinstance(regiments, list):
        return "inf"
    for raw_type, _ in regiments:
        battalion = raw_type.lower().removeprefix("alt_").removeprefix("experimental_")
        if battalion.endswith("_armor") or "tank_destroyer" in battalion:
            category = "arm"
        elif battalion.endswith("_artillery_brigade"):
            category = "art"
        else:
            category = UNIT_TYPES.get(battalion, "inf")
        categories[category] += 1
    return categories.most_common(1)[0][0] if categories else "inf"


def _division_entries(entries):
    for key, value in entries:
        if key.lower() == "division" and isinstance(value, list):
            yield _fields(value)
        elif key.lower() == "units" and isinstance(value, list):
            yield from _division_entries(value)


def _template_blocks(entries, *, recursive=False):
    for key, block in entries:
        if not isinstance(block, list):
            continue
        if key.lower() == "division_template":
            template = _fields(block)
            if isinstance(template.get("name"), str):
                yield template["name"], template
        elif recursive:
            yield from _template_blocks(block, recursive=True)


def _division_templates(root, source, parse, entries):
    templates = dict(_template_blocks(entries))
    if source == "swi_1939_bba":
        # This bookmark invokes the militia initializer in the country history
        # before setting the OOB, so the final file only references its template.
        path = root / "common/scripted_effects/SWI_scripted_effects.txt"
        if path.is_file():
            for effect in _blocks(parse(path), "swi_upgrade_template_and_divisions"):
                for name, template in _template_blocks(effect, recursive=True):
                    templates.setdefault(name, template)
    return templates


def _command_profile(name, scenario_id):
    if scenario_id == "tno_1962":
        return {"chi_1962": "tno_chi", "tur_1962": "tur"}.get(name, "")
    if name == "chi_1936_sea":
        return ""  # Counts by troop type, with no unit-command headings.
    if name == "xsm_1939":
        return "chi"  # The Eighth War Area and its named subordinate army group.
    tag, *parts = name.split("_")
    if scenario_id in VANILLA_SCENARIOS and {"1936", "1939"}.intersection(parts) and tag in VANILLA_COMMAND_COUNTRIES:
        return tag
    return ""


def _regional_command_heading(source, label, marks, reset):
    # Parenthetical translations and locations in these headings are notes.
    name = " ".join(label.split(" (", 1)[0].split()).strip("()")
    if source == "jap":
        name = name.split(" - ", 1)[0].strip()
        if label.startswith("(China Expeditionary Area Army)"):
            name = "China Expeditionary Area Army"
    elif source == "chi":
        name = name.split(" [", 1)[0]
    elif source == "tno_chi":
        # Retain the source's Chinese title while omitting historical asides.
        if name.startswith("Wuhan High Command"):
            name = name.replace("（", "").replace("）", "")
        else:
            name = re.split(r"\s*（", name, maxsplit=1)[0]
        english = re.split(r"\s+[^\x00-\x7f]", name, maxsplit=1)[0]
        for level, pattern in COMMAND_HEADING_RULES[source]:
            if re.fullmatch(pattern, english, re.IGNORECASE):
                return name, level, reset
        return name, None, 0
    elif source == "tur":
        name = name.removesuffix(" Ordu Ordu") + " Ordu" if name.endswith(" Ordu Ordu") else name

    if source == "fra":
        if name == "GQC Reserves":
            return "Grand Quartier Général", 0, reset
        if name in {"Troupes de Madagascar", "Troupes de Senegal", "Troupes de Afrique Equatoriale"}:
            return name, None, 0
        if name.startswith("Army Group: "):
            return name.removeprefix("Army Group: ").strip(" #"), 1, reset
        if name.startswith("Army: "):
            return name.removeprefix("Army: ").strip(" #"), 2, reset
    elif source == "chi" and (marks == 3 or re.search(r"\bC-in-C\b", name)):
        reset = 1
        if name.startswith("TROOPS FROM ANNEXED") or name in {"Yunnan", "Guangxi", "Xibei San Ma"}:
            reset = 0
    elif source == "ita" and name == "IRREGULAR TROOPS":
        reset = 0
    elif source == "eng" and name in {"East Africa", "West Africa", "China Station"}:
        reset = 0
    elif source == "jap" and name == "Island IJN Garrisons":
        reset = 0
    elif source == "pol" and marks == 2 and re.match(r"(?:GO|SGO|Specjalna Grupa Operacyjna|Grupa Operacyjna) ", name):
        # These are independent operational groups, unlike the single-hash
        # operational groups nested under a named field army in the source.
        return name, 3, 2
    elif source == "yug" and "Teritorijalna Armija" in name:
        return name, 2, 1
    elif source == "bel" and name == "Belgian Congo":
        reset = 0
    elif source == "prc" and name == "Provincial Forces":
        reset = 0

    for level, pattern in COMMAND_HEADING_RULES[source]:
        if re.fullmatch(pattern, name, re.IGNORECASE):
            return name, level, reset
    return name, None, reset


def _command_heading(text, marks, path, source):
    commander_match = re.search(r"\(CO:\s*([^()]*)\)", text, re.IGNORECASE)
    commander = commander_match[1].strip() if commander_match else ""
    label = text.split(" -- ", 1)[0]
    label = re.sub(r"\s*\(CO:[^()]*\).*$", "", label, flags=re.IGNORECASE).strip()
    level = None
    reset = 0 if marks >= 7 else 1 if marks >= 4 else 2 if marks >= 3 else 3
    retain_upper = None
    if source in COMMAND_HEADING_RULES:
        label, level, reset_value = _regional_command_heading(source, label, marks, reset)
        # Independent operational groups and territorial armies explicitly
        # start outside the preceding army or army group.
        if source == "tno_chi":
            retain_upper = 0
        elif (source == "pol" and marks == 2 and level == 3) or (source == "yug" and level == 2 and reset_value == 1):
            retain_upper = reset_value
        reset = reset_value
    elif source == "sov":
        # Map the district or front under a theatre to the army-group slot.
        name = label.split(" (", 1)[0].strip()
        if re.match(r"(?:Directly )?Subordinat\w* to ", text, flags=re.IGNORECASE):
            designation = text.split()[-1].upper()
            group_is_named = any("Gruppa Armiya" in item["label"] for item in path)
            reset = {"TVD": 1, "VO": 2, "AG": 3 if group_is_named else 2}.get(designation, reset)
        elif re.search(r"\b(?:TVD|Teatr VD)$", name):
            level = 0
        elif re.search(r"\b(?:Voenn(?:yii|iy) Okrug|Front)$", name):
            level = 1
        elif re.search(r"\bGruppa Armiya$", name):
            level = 2 if any(item["level"] == "army_group" for item in path) else 1
        elif re.search(r"\bArmiya$", name):
            level = 2
        elif re.search(r"\bKorpus$", name):
            level = 3
        elif text.casefold().startswith("cossack"):
            reset = 0
        label = name
    elif label == "Oberkommando des Heeres":
        level = 0
    elif re.fullmatch(r"Heeresgruppe [\w-]+", label):
        level = 1
    elif re.fullmatch(r"\d+\. Armee(?: \(Wehrmacht-Gruppenkommando\))?", label):
        label = label.split(" (", 1)[0]
        level = 2
    elif re.fullmatch(r"[IVXLCDM]+\. Armeekorps(?: \(Mot\))?", label):
        level = 3

    until = retain_upper if retain_upper is not None else level if level is not None else reset
    remaining = [item for item in path if COMMAND_LEVELS.index(item["level"]) < until]
    if level is not None:
        item = {"level": COMMAND_LEVELS[level], "label": label}
        if commander and "," not in commander:
            item["commander"] = commander
        remaining.append(item)
    return remaining


def _division_notes(contents, source, count):
    # Match notes to the same division order as the parsed blocks. A format
    # change that makes this ambiguous discards the notes for the whole file.
    depth = 0
    units_depth = None
    paths = []
    path = []
    names = {}
    open_ordinal = None
    division_depth = None
    for raw in contents.splitlines():
        line = raw.strip()
        if open_ordinal and depth == division_depth and (match := ANNOTATED_NAME.match(line)):
            names.setdefault(open_ordinal, match[1].strip())
            continue
        if source and units_depth == depth and line.startswith("#"):
            marks = len(line) - len(line.lstrip("#"))
            if not COMMENTED_ASSIGNMENT.match(line) and (label := line[marks:].split("#", 1)[0].strip()):
                path = _command_heading(label, marks, path, source)
            continue
        code = QUOTED_OR_COMMENT.sub("", line)
        if depth == 0 and re.match(r"units\s*=\s*\{", code, re.IGNORECASE):
            units_depth = 1
            path = []
        elif depth in (0, units_depth) and re.match(r"division\s*=\s*\{", code, re.IGNORECASE):
            paths.append(path if units_depth == depth else [])
            open_ordinal = len(paths)
            division_depth = depth + 1
            for token in QUOTED_OR_COMMENT.findall(line):
                if (match := ANNOTATED_NAME.match(token)):
                    names[open_ordinal] = match[1].strip()
                    break
        depth += code.count("{") - code.count("}")
        if units_depth is not None and depth < units_depth:
            units_depth = None
            path = []
        if division_depth is not None and depth < division_depth:
            open_ordinal = None
            division_depth = None

    if len(paths) != count:
        return {}, [], {}
    commands = defaultdict(set)
    for command_path in paths:
        for index, node in enumerate(command_path):
            if "commander" in node:
                key = node["level"], node["commander"].casefold()
                commands[key].add(tuple(entry["label"] for entry in command_path[:index + 1]))
    conflicts = {key for key, labels in commands.items() if len(labels) > 1}
    result = {}
    for sequence, command_path in enumerate(paths, 1):
        if command_path:
            result[sequence] = [
                {key: value for key, value in node.items()
                 if key != "commander" or (node["level"], value.casefold()) not in conflicts}
                for node in command_path
            ]
    return result, [{"level": level, "name": name} for level, name in sorted(conflicts)], names


def _in_play(country):
    counts = [country[key] for key in ("feature_count", "controller_feature_count") if key in country]
    return not counts or any(isinstance(count, int) and count > 0 for count in counts)


def _safe_id(value):
    return re.sub(r"[^a-z0-9_-]+", "_", value.casefold())


def _project_sources(scenario_id, countries, openings, state_counts, activations):
    aliases = dict(GAME_TAG_ALIASES.get(scenario_id, {}))
    aliases.update(ROSTER_OVERRIDES.get(scenario_id, {}))
    # The game's Sichuan umbrella and the project's Xikang share a tag but
    # represent different countries. SCF can carry the source Sichuan force.
    rejected = {"SIC"} if scenario_id in VANILLA_SCENARIOS else set()
    active = {tag for tag, country in countries.items() if tag not in rejected and _in_play(country)}
    if state_counts is not None:
        if scenario_id == "tno_1962":
            # The project's regional subdivisions hold the land under these
            # two parent governments, which retain their unified source forces.
            active.update(tag for tag in ("AOI", "RKO") if aliases[tag] in state_counts)
        active.update(tag for tag, source in ROSTER_OVERRIDES.get(scenario_id, {}).items()
                      if source in activations or source in state_counts)
        mapped = {aliases.get(tag, tag) for tag in active}
        active.update(source for source in openings
                      if source not in mapped and source not in rejected and source not in countries
                      and (source in state_counts or source in activations))
    return aliases, active, rejected


def read_roster(root: Path, scenario_id: str, countries: dict, cutoff: str, *,
                dlc_profile: str = "no_optional_dlc") -> tuple[list[dict], dict]:
    """Read divisions from opening countries and the supported script conditions.

    Province IDs belong to this source map. Assigning geographic positions and
    translating game provinces into project map features happen downstream.
    """
    if not DATE_RE.fullmatch(cutoff):
        raise ValueError(f"Invalid bookmark date {cutoff!r}")
    if dlc_profile not in {"no_optional_dlc", "expanded"}:
        raise ValueError(f"Unknown DLC profile {dlc_profile!r}")
    for subdir in ("history/countries", "history/units"):
        if not (root / subdir).is_dir():
            raise FileNotFoundError(root / subdir)

    @cache
    def parse(path):
        return _parse(path.read_text(encoding="utf-8-sig"))

    issues = set()
    rules = _read_default_game_rules(root, parse)
    if scenario_id not in VANILLA_SCENARIOS:
        dlc_profile = "no_optional_dlc"
    enabled = EXPANDED_DLC if dlc_profile == "expanded" else frozenset()
    context = SourceContext(rules, _date(cutoff), frozenset(name.casefold() for name in BASE_GAME_DLC | enabled))
    startup_effects = list(_startup_effects(root, parse))
    openings, histories, startup = _selected_oobs(root, context, parse, startup_effects, issues)
    state_counts, openings_without_states, unresolved_ownership = _opening_state_owners(
        root, context, parse, startup_effects,
    )
    for tag in startup:
        openings_without_states.setdefault(tag, "explicit_startup_oob")
    aliases, active, rejected = _project_sources(scenario_id, countries, openings, state_counts, openings_without_states)
    ordered, fallbacks = _name_pools(root, parse)
    units = {path.stem.casefold(): path for path in _script_files(root / "history/units")}
    rows = []
    source_files = {}
    skipped = defaultdict(list)
    invalid = []
    unidentified = []
    conflicts = {}
    annotated_names = Counter()
    mapped_tags = {}
    skipped["inactive"] = sorted(set(countries) - active - rejected)
    skipped["differentCountryIdentity"] = sorted(set(countries) & rejected)
    claimed = set()
    for tag in sorted(active, key=lambda tag: (tag in aliases, tag)):
        source = aliases.get(tag, tag)
        if source in claimed:
            skipped["duplicateSourceTag"].append(tag)
            continue
        claimed.add(source)
        mapped_tags[tag] = source
        if source not in openings:
            skipped["noOpeningOob" if source in histories else "noCountryHistory"].append(tag)
            continue
        if state_counts is not None and source not in state_counts and source not in openings_without_states:
            files = [units[name] for name in openings[source].names() if name in units]
            skipped["inactiveAtSource"].append({
                "nationTag": tag,
                "gameTag": source,
                "sourceFiles": [path.stem for path in files],
                "divisionCount": sum(len(list(_division_entries(parse(path)))) for path in files),
            })
            continue

        country_start = len(rows)
        source_files[tag] = []
        for name in openings[source].names():
            path = units.get(name)
            if path is None:
                skipped["missingOobFile"].append({"nationTag": tag, "sourceFile": name})
                continue
            source_files[tag].append(path.stem)
            entries = parse(path)
            templates = _division_templates(root, name, parse, entries)
            divisions = list(_division_entries(entries))
            command_source = _command_profile(name, scenario_id)
            paths, ambiguous, names = _division_notes(
                path.read_text(encoding="utf-8-sig"), command_source, len(divisions),
            )
            if command_source:
                if ambiguous:
                    conflicts[path.stem] = ambiguous
                if divisions and not paths:
                    issues.add((path.stem, source, "command_headings_not_matched"))
            for sequence, division in enumerate(divisions, 1):
                template_name = division.get("division_template")
                template_name = template_name if isinstance(template_name, str) else ""
                template = templates.get(template_name, {})
                group = template.get("division_names_group", "")
                group = group.casefold() if isinstance(group, str) else ""
                record = {"nationTag": tag, "sourceFile": path.stem, "sourceOrdinal": sequence}
                province = _positive_int(division.get("location"))
                if province is None:
                    invalid.append(record)
                    continue
                if not template:
                    unidentified.append(record)
                label, name_source, used_annotation = _name_for(
                    division, template_name, group, sequence, ordered, fallbacks, names.get(sequence),
                )
                if used_annotation:
                    annotated_names[tag] += 1
                row = {
                    "id": f"{_safe_id(scenario_id)}-{_safe_id(tag)}-{_safe_id(path.stem)}-{sequence:04}",
                    "nationTag": tag,
                    "label": label,
                    "presetId": _preset_for(template),
                    "provinceId": province,
                    "nameSource": name_source,
                    "sourceFile": path.stem,
                }
                if sequence in paths:
                    row["commandPath"] = paths[sequence]
                rows.append(row)
        if len(rows) == country_start:
            skipped["noLandDivisions"].append(tag)

    rows.sort(key=lambda row: row["id"])
    nations_by_source = defaultdict(set)
    for row in rows:
        nations_by_source[row["sourceFile"]].add(row["nationTag"])
    audit = {
        "bookmarkDate": cutoff,
        "dlcProfile": dlc_profile,
        "baseGameDlc": sorted(BASE_GAME_DLC),
        "enabledDlc": sorted(BASE_GAME_DLC | enabled),
        "divisionCount": len(rows),
        "countryCount": len({row["nationTag"] for row in rows}),
        "provinceCount": len({row["provinceId"] for row in rows}),
        "nameSources": dict(sorted(Counter(row["nameSource"] for row in rows).items())),
        "annotatedNamesByNation": dict(sorted(annotated_names.items())),
        "byNation": dict(sorted(Counter(row["nationTag"] for row in rows).items())),
        "sourceFilesByNation": dict(sorted(source_files.items())),
        "sharedOobByFile": {name: sorted(tags) for name, tags in sorted(nations_by_source.items()) if len(tags) > 1},
        "startupOobByNation": {tag: startup[source] for tag, source in sorted(mapped_tags.items()) if source in startup},
        "countryTagAliases": {tag: source for tag, source in sorted(mapped_tags.items()) if tag != source},
        "sourceOnlyCountries": sorted(set(row["nationTag"] for row in rows) - set(countries)),
        "sourceOwnership": ({"mode": "state_history", "stateCounts": dict(sorted(state_counts.items())),
                             "withoutStates": {tag: reason for tag, reason in sorted(openings_without_states.items())
                                               if tag not in state_counts and tag in claimed},
                             "unresolvedConditions": sorted(unresolved_ownership)}
                            if state_counts is not None else {"mode": "country_history_only"}),
        "commandPathByNation": dict(sorted(Counter(
            row["nationTag"] for row in rows if row.get("commandPath")
        ).items())),
        "ambiguousCommanders": dict(sorted(conflicts.items())),
        "skipped": {key: value for key, value in sorted(skipped.items()) if value},
        "invalidLocations": invalid,
        "unidentifiedTemplates": unidentified,
        "unresolvedScripts": [
            {"sourceFile": source, "gameTag": tag, "reason": reason}
            for source, tag, reason in sorted(issues) if not tag or tag in claimed
        ],
    }
    return rows, audit

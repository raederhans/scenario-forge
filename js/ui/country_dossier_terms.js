import { getAllianceOption, getIdeologyOption, getPoliticalIdentity, OTHER_COLOR } from "../core/political_overrides.js";
import { t } from "../core/i18n.js";

const SUBJECT_KIND_KEYS = {
  administrative_region: "Administrative Region",
  autonomous_oblast: "Autonomous Oblast",
  autonomous_region: "Autonomous Region",
  autonomous_republic: "Autonomous Republic",
  civil_war_faction: "Civil War Faction",
  client_state: "Client State",
  colonial_federation: "Colonial Federation",
  colonial_government: "Colonial Government",
  colony: "Colony",
  commonwealth: "Commonwealth",
  condominium: "Condominium",
  constituent_country: "Constituent Country",
  crown_dependency: "Crown Dependency",
  de_facto_state: "De Facto State",
  dominion: "Dominion",
  federal_member_state: "Federal Member State",
  federal_subject: "Federal Subject",
  federation: "Federation",
  international_zone: "International Zone",
  mandate: "Mandate",
  military_administration: "Military Administration",
  princely_state: "Princely State",
  protectorate: "Protectorate",
  province: "Province",
  puppet: "Puppet",
  raj: "Raj",
  releasable_state: "Releasable State",
  separatist_region: "Separatist Region",
  sovereign_ally: "Sovereign Ally",
  special_territory: "Special Territory",
  territory: "Subject territory",
  tusi: "Tusi",
  union_republic: "Union Republic",
};

export function getScenarioSubjectKindLabel(country, parent = "") {
  const kind = String(country?.subjectKind || country?.subject_kind || "").trim().toLowerCase();
  const key = kind === "commonwealth" && country.code === "PHI"
    ? "Philippine Commonwealth" : SUBJECT_KIND_KEYS[kind];
  const subject = key ? t(key, "ui") : kind.replace(/_/g, " ") || t("Subject", "ui");
  return parent ? t("{subject} of {parent}", "ui", { subject, parent }) : subject;
}

export function getDossierHeader(state, code, capitalName, { briefing = false, kind } = {}) {
  const political = getPoliticalIdentity(state, code);
  const currentIdeology = political.ideology && getIdeologyOption(political.ideology, state.currentLanguage === "zh");
  const alliance = political.alliance ? getAllianceOption(state, political.alliance).label
    : political.allianceSource === "override" && t("Unaligned", "ui");
  const noCapital = state.capitalOverrides?.[code]?.cityId === null;
  const capitalFact = !briefing && !noCapital && capitalName ? `${t("Capital", "ui")} · ${capitalName}` : "";
  const facts = [
    briefing ? kind : currentIdeology && t("Current government · {name}", "ui", { name: currentIdeology.label }),
    alliance && t("Alliance · {name}", "ui", { name: alliance }),
    !briefing && noCapital ? t("No capital", "ui") : capitalFact,
  ].filter(Boolean);
  return { currentIdeology, facts, capitalFact };
}

export function getDossierPartyIdeology(id, entry, zh) {
  const base = id.replace(/_[123]$/, "");
  const option = getIdeologyOption(base, zh);
  if (option.color === OTHER_COLOR) {
    return { label: entry.name[zh ? "zh" : "en"], color: entry.color };
  }
  let color = option.color;
  if (base !== id) {
    const shade = globalThis.d3.hcl(color);
    shade.l += Number(id.at(-1)) * 8;
    color = shade.formatHex();
  }
  return { label: option.label, color };
}

/**
 * Build-time Wikidata Factual Quality Remediation Script.
 *
 * Strictly audits ONLY the existing entities in `data/builtin-knowledge/raw/wikidata_facts.json`
 * against the official Wikidata API (`wbgetentities`) to:
 *   1. Inspect statement ranks (preferred / normal / deprecated).
 *   2. Capture entity `modified` timestamps (`props=info`).
 *   3. Inspect temporal qualifiers (`P585` point_in_time, `P580` start_time, `P582` end_time)
 *      and references (`snaks.P854` reference URL / `P248` stated in).
 *   4. Resolve all unit Q-IDs to verified human-readable labels & canonical symbols (EN + BN).
 *   5. Quarantine misidentified entities, wrong property mappings (`P1814` kana),
 *      obsolete/crude constants, and unresolvable units.
 *   6. Preserve valid historical statements ONLY with explicit temporal metadata
 *      (`temporal_scope: "historical"`, `valid_from`, `valid_until`).
 *   7. Move `Q2111` (speed of light in vacuum) from `mathematics` -> `science`.
 *
 * NEVER fabricates or guesses values. NEVER adds new entities or datasets.
 */

import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, "data/builtin-knowledge/raw");
const BUILD_DIR = path.join(ROOT, "data/builtin-knowledge/build");
fs.mkdirSync(BUILD_DIR, { recursive: true });

const USER_AGENT =
  "JARVIS-Mobile-BuiltinKnowledgeRemediation/1.0 (+https://github.com/ayanitqantech/JARVIS-MOBILE)";

// Known misidentified entities found in the original raw snapshot.
// Quarantined rather than silently replaced with new Q-IDs.
const QUARANTINED_ENTITIES = {
  Q46635: "Misidentified entity: Wikidata Q46635 is 'Sportech' (business), not Sylhet.",
  Q243348: "Misidentified entity: Wikidata Q243348 is 'January 2011' (calendar month), not Rajshahi.",
  Q230881: "Misidentified entity: Wikidata Q230881 is 'Sesil Karatantcheva' (human, mass 63.5 kg), not Khulna.",
};

// Properties audited. `P1814` (Japanese kana reading) is explicitly REMOVED because it was
// mislabeled as `numeric_value` in the original fetcher.
const WD_PROPERTIES = {
  P36: "capital",
  P17: "country",
  P30: "continent",
  P571: "inception_date",
  P580: "start_time",
  P585: "point_in_time",
  P1082: "population",
  P2046: "area",
  P625: "coordinates",
  P2146: "orbital_period",
  P2067: "mass",
  P2050: "orbital_velocity",
  P1086: "atomic_number",
  P246: "element_symbol",
  P2061: "atomic_mass",
  P37: "official_language",
  P38: "currency",
  P1549: "demonym",
  P61: "discoverer_or_inventor",
  P112: "founded_by",
  P279: "subclass_of",
  P31: "instance_of",
  P1181: "numeric_value",
};

// Canonical compact symbols for verified SI/astronomical unit Q-IDs (cross-checked against Wikidata API labels).
const CANONICAL_UNIT_SYMBOLS = {
  Q712226: { symbol: "km²", labelEn: "square kilometre", labelBn: "বর্গ কিলোমিটার" },
  Q573: { symbol: "days", labelEn: "day", labelBn: "দিন" },
  Q613726: { symbol: "Yg", labelEn: "yottagram", labelBn: "ইয়োট্টাগ্রাম" },
  Q115359865: { symbol: "Rg", labelEn: "ronnagram", labelBn: "রোনাগ্রাম" },
  Q180892: { symbol: "solar mass", labelEn: "solar mass", labelBn: "সৌর ভর" },
  Q651336: { symbol: "Jupiter mass", labelEn: "Jupiter mass", labelBn: "বৃহস্পতির ভর" },
  Q483261: { symbol: "Da", labelEn: "dalton", labelBn: "ডাল্টন" },
  Q182429: { symbol: "m/s", labelEn: "metre per second", labelBn: "মিটার প্রতি সেকেন্ড" },
  Q3674704: { symbol: "km/s", labelEn: "kilometre per second", labelBn: "কিলোমিটার প্রতি সেকেন্ড" },
  Q11570: { symbol: "kg", labelEn: "kilogram", labelBn: "কিলোগ্রাম" },
};

// Category correction verified from Wikidata entity identity (Q2111 = physical constant).
const CATEGORY_OVERRIDES = {
  Q2111: "science",
};

// Specific noisy/obsolete claims to quarantine explicitly even if normal rank.
const QUARANTINED_VALUE_RULES = [
  {
    entityId: "Q167",
    propertyId: "P1181",
    match: (v) => v === "3",
    reason: "Crude integer approximation of pi (3); exact decimal value retained.",
  },
  {
    entityId: "Q2111",
    propertyId: "P1181",
    match: (v) => v === "220000",
    reason: "Historical 1676 estimate by Ole Rømer (220,000 km/s), superseded by exact SI value 299,792,458 m/s.",
  },
  {
    entityId: "Q405",
    propertyId: "P625",
    match: (v) => v === "0.0000, 0.0000",
    reason: "Degenerate Moon center coordinate (0.0000, 0.0000) carries no meaningful location.",
  },
  {
    entityId: "Q677",
    propertyId: "P279",
    match: (v) => v.toLowerCase() === "medication",
    reason: "Overly broad ontology claim (element iron classified as medication) without dosage context.",
  },
  {
    entityId: "Q2539",
    propertyId: "P31",
    match: (v) => v.toLowerCase() === "certification",
    reason: "Noisy ontology claim (machine learning classified as certification).",
  },
  {
    entityId: "Q17",
    propertyId: "P36",
    match: (v) => ["shigaraki palace", "heijō-kyō"].includes(v.toLowerCase()),
    reason: "Ancient 8th-century historical capital without modern context.",
  },
  {
    entityId: "Q142",
    propertyId: "P36",
    match: (v) => v.toLowerCase() === "bayeux",
    reason: "Temporary WWII capital (1944) without modern context.",
  },
  {
    entityId: "Q183",
    propertyId: "P571",
    match: (v) => v === "1933",
    reason: "Historical regime inception date (1933) misleading alongside modern Federal Republic (1949-05-23).",
  },
  {
    entityId: "Q1860",
    propertyId: "P17",
    match: (v) => ["american samoa", "anguilla"].includes(v.toLowerCase()),
    reason: "Arbitrary partial territory slice for English language; not representative.",
  },
];

// Properties where only timeless truths belong (not mutable snapshots).
const TIMELESS_PROPS = new Set([
  "P2146", "P2067", "P1086", "P246", "P2061", "P61", "P1181", "P279", "P31",
]);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJson(url, retries = 2) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        signal: AbortSignal.timeout(15000),
      });
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        await sleep(1000 * (attempt + 1));
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt >= retries) throw err;
      await sleep(800 * (attempt + 1));
    }
  }
}

function parseWdTime(raw) {
  if (!raw) return null;
  const s = String(raw).replace(/^\+/, "").replace(/T00:00:00Z$/, "");
  const clean = s.replace(/-00-00$/, "").replace(/-00$/, "");
  // Avoid weird zeroed dates
  if (!clean || clean === "0") return null;
  return clean;
}

function extractQualifierTime(stmt, propId) {
  const quals = stmt?.qualifiers?.[propId];
  if (!Array.isArray(quals) || quals.length === 0) return null;
  const dv = quals[0]?.datavalue;
  if (dv?.type === "time" && dv.value?.time) {
    return parseWdTime(dv.value.time);
  }
  return null;
}

function extractReferenceUrl(stmt, entityId) {
  const refs = stmt?.references;
  if (Array.isArray(refs)) {
    for (const ref of refs) {
      const urlSnaks = ref?.snaks?.P854;
      if (Array.isArray(urlSnaks) && urlSnaks[0]?.datavalue?.value) {
        const u = String(urlSnaks[0].datavalue.value);
        if (u.startsWith("https://")) return u;
      }
      const statedIn = ref?.snaks?.P248;
      if (Array.isArray(statedIn) && statedIn[0]?.datavalue?.value?.id) {
        return `https://www.wikidata.org/wiki/${statedIn[0].datavalue.value.id}`;
      }
    }
  }
  return `https://www.wikidata.org/wiki/${entityId}`;
}

function hasReference(stmt) {
  return Array.isArray(stmt?.references) && stmt.references.length > 0;
}

function sortableDateKey(dateStr) {
  if (!dateStr) return "";
  // Negative astronomical years sort first; normal YYYY-MM-DD lexicographically
  if (dateStr.startsWith("-")) return "0" + dateStr;
  return "1" + dateStr.padEnd(10, "-01");
}

function rankScore(stmt) {
  if (stmt?.rank === "preferred") return 3;
  if (stmt?.rank === "normal") return 2;
  return 0; // deprecated
}

async function fetchEntitiesByIds(ids, props) {
  const map = {};
  for (let i = 0; i < ids.length; i += 25) {
    const batch = ids.slice(i, i + 25);
    const params = new URLSearchParams({
      action: "wbgetentities",
      ids: batch.join("|"),
      props,
      languages: "en|bn",
      format: "json",
    });
    const data = await fetchJson(`https://www.wikidata.org/w/api.php?${params.toString()}`);
    for (const [eid, ent] of Object.entries(data?.entities || {})) {
      if (ent && ent.missing === undefined) map[eid] = ent;
    }
    await sleep(200);
  }
  return map;
}

async function main() {
  const retrievedAt = new Date().toISOString();
  const rawPath = path.join(RAW_DIR, "wikidata_facts.json");
  const prev = JSON.parse(fs.readFileSync(rawPath, "utf8"));

  const quarantined = [];
  const validEntityConfigs = [];

  for (const e of prev.entities || []) {
    if (QUARANTINED_ENTITIES[e.entityId]) {
      quarantined.push({
        type: "entity",
        entityId: e.entityId,
        subject: e.labelEn,
        category: e.category,
        reason: QUARANTINED_ENTITIES[e.entityId],
      });
      continue;
    }
    validEntityConfigs.push({
      entityId: e.entityId,
      category: CATEGORY_OVERRIDES[e.entityId] || e.category,
      previousCategory: e.category,
    });
  }

  // Record quarantined legacy facts from misidentified entities & P1814 kana mapping
  for (const f of prev.facts || []) {
    if (QUARANTINED_ENTITIES[f.entityId]) {
      quarantined.push({
        type: "fact",
        entityId: f.entityId,
        propertyId: f.propertyId,
        subject: f.subjectEn,
        relation: f.relation,
        object: f.objectEn,
        unit: f.unit,
        reason: QUARANTINED_ENTITIES[f.entityId],
      });
    } else if (f.propertyId === "P1814") {
      quarantined.push({
        type: "fact",
        entityId: f.entityId,
        propertyId: f.propertyId,
        subject: f.subjectEn,
        relation: f.relation,
        object: f.objectEn,
        unit: f.unit,
        reason: "Wrong property mapping: P1814 is Japanese 'name in kana', not 'numeric_value'.",
      });
    }
  }

  const ids = validEntityConfigs.map((e) => e.entityId);
  console.log(`[remediate] Querying Wikidata API (info+labels+descriptions+claims) for ${ids.length} existing entities...`);
  const entitiesById = await fetchEntitiesByIds(ids, "info|labels|descriptions|claims");

  // Collect all referenced Q-IDs (values AND unit Q-IDs)
  const valueQids = new Set();
  const unitQids = new Set();

  const selectedStatementsByEntity = [];

  for (const cfg of validEntityConfigs) {
    const ent = entitiesById[cfg.entityId];
    if (!ent) continue;
    const claims = ent.claims || {};

    for (const [propId, relName] of Object.entries(WD_PROPERTIES)) {
      const allStmts = (claims[propId] || []).filter((s) => s?.mainsnak?.datavalue);
      if (allStmts.length === 0) continue;

      // Drop deprecated statements completely
      const nonDeprecated = allStmts.filter((s) => s.rank !== "deprecated");
      if (nonDeprecated.length === 0) continue;

      // For population (P1082): pick ONLY the single best current statement (preferred rank first, then newest P585 point_in_time).
      // Never mix ancient 1790/1960s census numbers as current population!
      let chosen = [];
      if (propId === "P1082") {
        const sorted = [...nonDeprecated]
          .filter((s) => !extractQualifierTime(s, "P582")) // exclude ended historical claims
          .sort((a, b) => {
            const ra = rankScore(a);
            const rb = rankScore(b);
            if (ra !== rb) return rb - ra;
            const da = sortableDateKey(extractQualifierTime(a, "P585") || extractQualifierTime(a, "P580"));
            const db = sortableDateKey(extractQualifierTime(b, "P585") || extractQualifierTime(b, "P580"));
            return db.localeCompare(da);
          });
        // Prefer statement WITH a valid_from/P585 date; fallback to top preferred statement
        const dated = sorted.find((s) => extractQualifierTime(s, "P585") || extractQualifierTime(s, "P580"));
        if (dated) chosen = [dated];
        else if (sorted[0]) chosen = [sorted[0]];
      } else if (propId === "P36" || propId === "P38" || propId === "P2046" || propId === "P30") {
        // Current-state geographic/civic properties: prefer preferred rank + active (no P582 end_time).
        const active = nonDeprecated
          .filter((s) => !extractQualifierTime(s, "P582"))
          .sort((a, b) => {
            const ra = rankScore(a);
            const rb = rankScore(b);
            if (ra !== rb) return rb - ra;
            const da = sortableDateKey(extractQualifierTime(a, "P585") || extractQualifierTime(a, "P580"));
            const db = sortableDateKey(extractQualifierTime(b, "P585") || extractQualifierTime(b, "P580"));
            return db.localeCompare(da);
          });
        chosen = active.slice(0, propId === "P2046" || propId === "P38" ? 1 : 2);
      } else if (propId === "P17") {
        // Keep active countries (no P582) PLUS explicitly labeled historical country ONLY for Dhaka -> Pakistan (1947-1971) audit transparency.
        const active = nonDeprecated.filter((s) => !extractQualifierTime(s, "P582"));
        const historical = nonDeprecated.filter((s) => Boolean(extractQualifierTime(s, "P582")));
        active.sort((a, b) => rankScore(b) - rankScore(a));
        chosen = active.slice(0, 2);
        if (cfg.entityId === "Q1354") {
          for (const hs of historical) {
            const end = extractQualifierTime(hs, "P582");
            if (end && end.startsWith("1971")) {
              chosen.push(hs);
            }
          }
        }
      } else if (propId === "P1181") {
        // Numeric constants: preferred rank only (if available), sorted by highest rank; exclude ended.
        const preferred = nonDeprecated.filter((s) => s.rank === "preferred");
        chosen = (preferred.length > 0 ? preferred : nonDeprecated).slice(0, 2);
      } else {
        const sorted = [...nonDeprecated]
          .filter((s) => !extractQualifierTime(s, "P582"))
          .sort((a, b) => {
            const ra = rankScore(a);
            const rb = rankScore(b);
            if (ra !== rb) return rb - ra;
            const da = sortableDateKey(extractQualifierTime(a, "P585") || extractQualifierTime(a, "P580"));
            const db = sortableDateKey(extractQualifierTime(b, "P585") || extractQualifierTime(b, "P580"));
            return db.localeCompare(da);
          });
        chosen = sorted.slice(0, 2);
      }

      for (const stmt of chosen) {
        const dv = stmt.mainsnak.datavalue;
        if (dv.type === "wikibase-entityid" && dv.value?.id) {
          valueQids.add(dv.value.id);
        } else if (dv.type === "quantity") {
          const u = String(dv.value?.unit || "");
          if (u && u !== "1" && u.includes("/entity/")) {
            unitQids.add(u.split("/entity/")[1]);
          }
        }
        selectedStatementsByEntity.push({ cfg, ent, propId, relName, stmt });
      }
    }
  }

  // Fetch verified labels for all referenced value Q-IDs AND unit Q-IDs
  const allRefIds = Array.from(new Set([...valueQids, ...unitQids]));
  console.log(`[remediate] Resolving ${valueQids.size} value Q-IDs and ${unitQids.size} unit Q-IDs...`);
  const refEntities = await fetchEntitiesByIds(allRefIds, "labels");

  const resolvedUnitMap = {};
  for (const uid of unitQids) {
    const ent = refEntities[uid];
    const en = ent?.labels?.en?.value || null;
    const bn = ent?.labels?.bn?.value || en;
    const canonical = CANONICAL_UNIT_SYMBOLS[uid];
    if (canonical) {
      resolvedUnitMap[uid] = {
        unitEntityId: uid,
        unit: canonical.symbol,
        unitLabelEn: en || canonical.labelEn,
        unitLabelBn: bn || canonical.labelBn,
      };
    } else if (en && !/^Q\d+$/.test(en)) {
      resolvedUnitMap[uid] = {
        unitEntityId: uid,
        unit: en,
        unitLabelEn: en,
        unitLabelBn: bn || en,
      };
    } else {
      resolvedUnitMap[uid] = null; // Unresolvable -> will quarantine!
    }
  }

  const outEntities = validEntityConfigs
    .filter((cfg) => entitiesById[cfg.entityId])
    .map((cfg) => {
      const ent = entitiesById[cfg.entityId];
      return {
        entityId: cfg.entityId,
        category: cfg.category,
        labelEn: ent.labels?.en?.value || cfg.entityId,
        labelBn: ent.labels?.bn?.value || "",
        descEn: ent.descriptions?.en?.value || "",
        descBn: ent.descriptions?.bn?.value || "",
        lastModified: ent.modified || null,
        wikidataUrl: `https://www.wikidata.org/wiki/${cfg.entityId}`,
      };
    });

  const outFacts = [];
  const seenKeys = new Set();

  for (const { cfg, ent, propId, relName, stmt } of selectedStatementsByEntity) {
    const dv = stmt.mainsnak.datavalue;
    const labelEn = ent.labels?.en?.value || cfg.entityId;
    const labelBn = ent.labels?.bn?.value || labelEn;
    let objEn = null;
    let objBn = null;
    let unit = null;
    let unitEntityId = null;
    let unitLabelEn = null;
    let unitLabelBn = null;

    if (dv.type === "wikibase-entityid" && dv.value?.id) {
      const re = refEntities[dv.value.id];
      const enVal = re?.labels?.en?.value;
      if (!enVal || /^Q\d+$/.test(enVal)) {
        quarantined.push({
          type: "fact",
          entityId: cfg.entityId,
          propertyId: propId,
          subject: labelEn,
          relation: relName,
          object: dv.value.id,
          reason: "Unresolved wikibase-entityid value label.",
        });
        continue;
      }
      objEn = enVal;
      objBn = re?.labels?.bn?.value || enVal;
    } else if (dv.type === "string") {
      objEn = String(dv.value);
      objBn = objEn;
    } else if (dv.type === "quantity") {
      objEn = String(dv.value.amount).replace(/^\+/, "");
      objBn = objEn;
      const rawUnit = String(dv.value.unit || "");
      if (rawUnit && rawUnit !== "1" && rawUnit.includes("/entity/")) {
        const uId = rawUnit.split("/entity/")[1];
        const resolved = resolvedUnitMap[uId];
        if (!resolved || /^Q\d+$/.test(resolved.unit)) {
          quarantined.push({
            type: "fact",
            entityId: cfg.entityId,
            propertyId: propId,
            subject: labelEn,
            relation: relName,
            object: objEn,
            unit: uId,
            reason: `Unresolvable unit Q-ID (${uId}); quarantined to prevent raw Q-ID leak.`,
          });
          continue;
        }
        unit = resolved.unit;
        unitEntityId = resolved.unitEntityId;
        unitLabelEn = resolved.unitLabelEn;
        unitLabelBn = resolved.unitLabelBn;
      }
    } else if (dv.type === "time" && dv.value?.time) {
      objEn = parseWdTime(dv.value.time);
      objBn = objEn;
    } else if (dv.type === "globecoordinate") {
      objEn = `${Number(dv.value.latitude).toFixed(4)}, ${Number(dv.value.longitude).toFixed(4)}`;
      objBn = objEn;
      unit = "deg";
      unitLabelEn = "degrees";
      unitLabelBn = "ডিগ্রি";
    }

    if (!objEn) continue;

    // Apply explicit value quarantine rules
    const ruleHit = QUARANTINED_VALUE_RULES.find(
      (r) => r.entityId === cfg.entityId && r.propertyId === propId && r.match(objEn)
    );
    if (ruleHit) {
      quarantined.push({
        type: "fact",
        entityId: cfg.entityId,
        propertyId: propId,
        subject: labelEn,
        relation: relName,
        object: objEn,
        unit,
        reason: ruleHit.reason,
      });
      continue;
    }

    // Temporal metadata extraction from Wikidata qualifiers
    const pointInTime = extractQualifierTime(stmt, "P585");
    const startTime = extractQualifierTime(stmt, "P580");
    const endTime = extractQualifierTime(stmt, "P582");
    const validFrom = pointInTime || startTime || (propId === "P571" ? objEn : null);
    const validUntil = endTime || null;

    let temporalScope = "current_snapshot";
    let verificationStatus = "verified_current";
    if (validUntil) {
      temporalScope = "historical";
      verificationStatus = "verified_historical";
    } else if (TIMELESS_PROPS.has(propId)) {
      temporalScope = "timeless";
      verificationStatus = "verified_current";
    } else if (propId === "P1082" && !validFrom) {
      // Never emit an undated population claim as current!
      quarantined.push({
        type: "fact",
        entityId: cfg.entityId,
        propertyId: propId,
        subject: labelEn,
        relation: relName,
        object: objEn,
        reason: "Population statement lacks P585 point-in-time / P580 start-time qualifier; unsafe to present as current.",
      });
      continue;
    }

    // Skip population facts older than 2010 as current (preserve nothing stale!)
    if (propId === "P1082" && validFrom && !validUntil) {
      const yr = Number(validFrom.slice(0, 4));
      if (Number.isFinite(yr) && yr < 2010) {
        quarantined.push({
          type: "fact",
          entityId: cfg.entityId,
          propertyId: propId,
          subject: labelEn,
          relation: relName,
          object: objEn,
          valid_from: validFrom,
          reason: `Outdated population snapshot (${validFrom}); quarantined rather than presented as current.`,
        });
        continue;
      }
    }

    const dedupKey = `${cfg.entityId}|${propId}|${objEn.toLowerCase()}|${validFrom || ""}|${validUntil || ""}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const sourceRef = extractReferenceUrl(stmt, cfg.entityId);
    const hasRef = hasReference(stmt);

    outFacts.push({
      entityId: cfg.entityId,
      category: cfg.category,
      subjectEn: labelEn,
      subjectBn: labelBn,
      propertyId: propId,
      relation: relName,
      objectEn: objEn,
      objectBn: objBn,
      unit,
      unitEntityId,
      unitLabelEn,
      unitLabelBn,
      modified: ent.modified || null,
      modified_at: ent.modified || null,
      retrieved_at: retrievedAt,
      valid_from: validFrom,
      valid_until: validUntil,
      temporal_scope: temporalScope,
      verification_status: verificationStatus,
      source_reference: sourceRef,
      has_explicit_reference: hasRef,
      statement_rank: stmt.rank || "normal",
      sourceUrl: `https://www.wikidata.org/wiki/${cfg.entityId}`,
    });
  }

  // Write remediated raw snapshot + audit artifacts
  fs.writeFileSync(
    rawPath,
    JSON.stringify(
      {
        fetchedAt: retrievedAt,
        remediatedFrom: prev.fetchedAt,
        license: "CC0-1.0",
        entities: outEntities,
        facts: outFacts,
        resolvedUnits: resolvedUnitMap,
      },
      null,
      2
    ),
    "utf8"
  );

  const quarantineReport = {
    auditedAt: retrievedAt,
    previousFactCount: (prev.facts || []).length,
    previousEntityCount: (prev.entities || []).length,
    keptEntityCount: outEntities.length,
    keptFactCount: outFacts.length,
    quarantinedCount: quarantined.length,
    unresolvedUnitsInOutput: outFacts.filter((f) => f.unit && /^Q\d+$/.test(f.unit)).length,
    nullModifiedInOutput: outFacts.filter((f) => !f.modified_at).length,
    categoryMoved: [{ entityId: "Q2111", from: "mathematics", to: "science" }],
    resolvedUnits: resolvedUnitMap,
    quarantined,
  };

  fs.writeFileSync(
    path.join(BUILD_DIR, "quarantined_facts.json"),
    JSON.stringify(quarantineReport, null, 2),
    "utf8"
  );

  console.log("[remediate] DONE:", JSON.stringify({
    keptEntities: outEntities.length,
    keptFacts: outFacts.length,
    quarantined: quarantined.length,
    unresolvedUnits: quarantineReport.unresolvedUnitsInOutput,
    nullModified: quarantineReport.nullModifiedInOutput,
  }, null, 2));

  // Print population & Q2111 & Q1354 & Q167 check
  console.log("\n[remediate] CHECK POPULATION:");
  for (const f of outFacts.filter((x) => x.propertyId === "P1082")) {
    console.log(`  ${f.entityId} ${f.subjectEn}: ${f.objectEn} (valid_from=${f.valid_from}, rank=${f.statement_rank}, ref=${f.has_explicit_reference})`);
  }
  console.log("\n[remediate] CHECK Q1354 (Dhaka):");
  for (const f of outFacts.filter((x) => x.entityId === "Q1354")) {
    console.log(`  ${f.relation}: ${f.objectEn}${f.unit ? " " + f.unit : ""} [scope=${f.temporal_scope}, from=${f.valid_from}, until=${f.valid_until}]`);
  }
  console.log("\n[remediate] CHECK Q2111 (Speed of light) & Q167 (Pi):");
  for (const f of outFacts.filter((x) => x.entityId === "Q2111" || x.entityId === "Q167")) {
    console.log(`  ${f.entityId} [${f.category}] ${f.relation}: ${f.objectEn}${f.unit ? " " + f.unit : ""} [scope=${f.temporal_scope}]`);
  }
}

main().catch((err) => {
  console.error("[remediate] FAILED:", err);
  process.exit(1);
});

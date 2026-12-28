/**
 * Phase 2 — Real Open-License Dataset Fetcher (Build-Time Tooling Only)
 *
 * Fetches real, legally redistributable encyclopedic summaries (CC BY-SA 4.0)
 * from official English & Bengali Wikipedia APIs plus structured entity facts
 * (CC0 1.0 Public Domain) from official Wikidata API.
 *
 * NEVER fabricates articles, news, dates, or revision IDs.
 * Stores raw snapshots under `data/builtin-knowledge/raw/` for reproducible
 * streaming ingestion, compression benchmarking, and SHA-256 auditing.
 */

import fs from "node:fs";
import path from "node:path";

const RAW_DIR = path.resolve(process.cwd(), "data/builtin-knowledge/raw");
fs.mkdirSync(RAW_DIR, { recursive: true });

const USER_AGENT = "JARVIS-Mobile-BuiltinKnowledgeBuilder/1.0 (+https://github.com/ayanitqantech/JARVIS-MOBILE)";

const WIKI_TOPICS = {
  mathematics: {
    en: [
      "Arithmetic", "Algebra", "Geometry", "Trigonometry", "Calculus",
      "Statistics", "Probability", "Discrete mathematics", "Linear algebra",
      "Number theory", "Pythagorean theorem", "Prime number",
    ],
    bn: [
      "গণিত", "পাটিগণিত", "বীজগণিত", "জ্যামিতি", "ত্রিকোণমিতি",
      "ক্যালকুলাস", "পরিসংখ্যান", "সম্ভাবনা",
    ],
  },
  science: {
    en: [
      "Physics", "Chemistry", "Biology", "Astronomy", "Earth science",
      "Newton's laws of motion", "Theory of relativity", "Quantum mechanics",
      "Periodic table", "DNA", "Photosynthesis", "Solar System",
      "Plate tectonics", "Thermodynamics", "Electromagnetism",
    ],
    bn: [
      "পদার্থবিজ্ঞান", "রসায়ন", "জীববিজ্ঞান", "জ্যোতির্বিজ্ঞান",
      "পৃথিবী", "সৌরজগৎ", "ডিএনএ", "সালোকসংশ্লেষণ",
    ],
  },
  computer_science: {
    en: [
      "Computer science", "Algorithm", "Data structure", "Operating system",
      "Computer network", "Database", "Software engineering",
      "Computer security", "SQL", "HTTP", "TCP/IP", "Encryption",
      "Compiler", "Big O notation",
    ],
    bn: [
      "কম্পিউটার বিজ্ঞান", "অ্যালগরিদম", "ডাটা স্ট্রাকচার",
      "অপারেটিং সিস্টেম", "কম্পিউটার নেটওয়ার্ক", "ডেটাবেস",
    ],
  },
  ai_technology: {
    en: [
      "Artificial intelligence", "Machine learning", "Deep learning",
      "Neural network (machine learning)", "Robotics", "Computer vision",
      "Natural language processing", "Large language model",
      "Transformer (deep learning architecture)", "Internet", "World Wide Web",
      "Semiconductor",
    ],
    bn: [
      "কৃত্রিম বুদ্ধিমত্তা", "মেশিন লার্নিং", "ইন্টারনেট",
      "রোবোটিক্স", "কম্পিউটার",
    ],
  },
  bangladesh: {
    en: [
      "Bangladesh", "History of Bangladesh", "Bangladesh Liberation War",
      "Divisions of Bangladesh", "Constitution of Bangladesh",
      "Economy of Bangladesh", "Education in Bangladesh",
      "Culture of Bangladesh", "Bengali language movement", "Dhaka",
      "Padma Bridge", "Sundarbans",
    ],
    bn: [
      "বাংলাদেশ", "বাংলাদেশের ইতিহাস", "বাংলাদেশের স্বাধীনতা যুদ্ধ",
      "বাংলাদেশের বিভাগসমূহ", "বাংলাদেশের সংবিধান", "বাংলাদেশের অর্থনীতি",
      "বাংলাদেশের শিক্ষা", "বাংলাদেশের সংস্কৃতি", "বাংলা ভাষা আন্দোলন",
      "ঢাকা", "পদ্মা সেতু", "সুন্দরবন", "বাংলাদেশের সরকার",
    ],
  },
  world: {
    en: [
      "Earth", "Continent", "United Nations", "World Health Organization",
      "UNESCO", "World Bank", "Paris Agreement", "Climate change",
      "Industrial Revolution", "World War II", "India", "China",
      "United States", "Japan", "United Kingdom",
    ],
    bn: [
      "জাতিসংঘ", "বিশ্ব স্বাস্থ্য সংস্থা", "ইউনেস্কো",
      "জলবায়ু পরিবর্তন", "এশিয়া", "দ্বিতীয় বিশ্বযুদ্ধ",
    ],
  },
  language: {
    en: [
      "Bengali language", "Bengali alphabet", "English language",
      "Grammar", "Linguistics", "Translation", "Phonetics", "Syntax",
    ],
    bn: [
      "বাংলা ভাষা", "বাংলা বর্ণমালা", "ইংরেজি ভাষা",
      "ব্যাকরণ", "ভাষাবিজ্ঞান", "অনুবাদ",
    ],
  },
  education: {
    en: [
      "Education", "Scientific method", "International System of Units",
      "Scientific notation", "Critical thinking", "Academic discipline",
      "Literacy", "Open educational resources",
    ],
    bn: [
      "শিক্ষা", "বৈজ্ঞানিক পদ্ধতি", "আন্তর্জাতিক একক পদ্ধতি",
      "সাক্ষরতা", "বিজ্ঞান",
    ],
  },
  news_archive: {
    // Verified CC BY-SA 4.0 encyclopedic timeline summaries (NOT fabricated news).
    // Preserves real Wikipedia revision timestamps and dates. Stub pages (<240 chars) removed.
    en: [
      "2024", "2025", "2026",
      "2024 Bangladesh quota reform movement",
      "Artificial intelligence boom",
    ],
    bn: [
      "২০২৪", "২০২৬",
      "২০২৪-এ বাংলাদেশে কোটা সংস্কার আন্দোলন",
    ],
  },
};

const WIKIDATA_ENTITIES = [
  { id: "Q2", category: "science", key: "Earth" },
  { id: "Q525", category: "science", key: "Sun" },
  { id: "Q405", category: "science", key: "Moon" },
  { id: "Q111", category: "science", key: "Mars" },
  { id: "Q319", category: "science", key: "Jupiter" },
  { id: "Q193", category: "science", key: "Saturn" },
  { id: "Q283", category: "science", key: "Water" },
  { id: "Q556", category: "science", key: "Hydrogen" },
  { id: "Q623", category: "science", key: "Carbon" },
  { id: "Q629", category: "science", key: "Oxygen" },
  { id: "Q677", category: "science", key: "Iron" },
  { id: "Q897", category: "science", key: "Gold" },
  { id: "Q2111", category: "science", key: "Speed_of_light" },
  { id: "Q167", category: "mathematics", key: "Pi" },
  { id: "Q82435", category: "mathematics", key: "Euler_number" },
  { id: "Q902", category: "bangladesh", key: "Bangladesh" },
  { id: "Q1354", category: "bangladesh", key: "Dhaka" },
  { id: "Q9610", category: "bangladesh", key: "Bengali_language" },
  { id: "Q668", category: "world", key: "India" },
  { id: "Q148", category: "world", key: "China" },
  { id: "Q30", category: "world", key: "United_States" },
  { id: "Q17", category: "world", key: "Japan" },
  { id: "Q145", category: "world", key: "United_Kingdom" },
  { id: "Q183", category: "world", key: "Germany" },
  { id: "Q142", category: "world", key: "France" },
  { id: "Q1065", category: "world", key: "United_Nations" },
  { id: "Q7817", category: "world", key: "WHO" },
  { id: "Q7809", category: "world", key: "UNESCO" },
  { id: "Q11660", category: "ai_technology", key: "Artificial_intelligence" },
  { id: "Q2539", category: "ai_technology", key: "Machine_learning" },
  { id: "Q75", category: "ai_technology", key: "Internet" },
  { id: "Q466", category: "ai_technology", key: "World_Wide_Web" },
  { id: "Q21198", category: "computer_science", key: "Computer_science" },
  { id: "Q8366", category: "computer_science", key: "Algorithm" },
  { id: "Q8513", category: "computer_science", key: "Database" },
  { id: "Q9135", category: "computer_science", key: "Operating_system" },
  { id: "Q978185", category: "computer_science", key: "TypeScript" },
  { id: "Q28865", category: "computer_science", key: "Python" },
  { id: "Q2005", category: "computer_science", key: "JavaScript" },
  { id: "Q1860", category: "language", key: "English_language" },
  { id: "Q8434", category: "education", key: "Education" },
];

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
      if (res.status === 429 || res.status >= 500) {
        if (attempt < retries) {
          await sleep(1000 * (attempt + 1));
          continue;
        }
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      return await res.json();
    } catch (err) {
      if (attempt >= retries) throw err;
      await sleep(800 * (attempt + 1));
    }
  }
}

async function fetchWikiBatch(lang, titles) {
  const results = [];
  // Batch in groups of 10 titles (MediaWiki API limit for exintro is up to 20)
  for (let i = 0; i < titles.length; i += 10) {
    const batch = titles.slice(i, i + 10);
    const params = new URLSearchParams({
      action: "query",
      prop: "extracts|revisions|info",
      exintro: "1",
      explaintext: "1",
      exlimit: String(batch.length),
      inprop: "url",
      rvprop: "ids|timestamp",
      redirects: "1",
      format: "json",
      titles: batch.join("|"),
    });
    const host = lang === "bn" ? "bn.wikipedia.org" : "en.wikipedia.org";
    const url = `https://${host}/w/api.php?${params.toString()}`;
    const data = await fetchJson(url);
    const pages = Object.values(data?.query?.pages || {});
    for (const p of pages) {
      if (!p || p.missing !== undefined || !p.extract || !p.extract.trim()) continue;
      const rev = Array.isArray(p.revisions) && p.revisions[0] ? p.revisions[0] : null;
      results.push({
        lang,
        pageid: p.pageid,
        title: p.title,
        fullurl: p.fullurl || `https://${host}/wiki/${encodeURIComponent(String(p.title).replace(/ /g, "_"))}`,
        extract: p.extract.trim(),
        revid: rev?.revid ?? null,
        parentid: rev?.parentid ?? null,
        timestamp: rev?.timestamp ?? null,
        sourceUrl: url,
      });
    }
    await sleep(250);
  }
  return results;
}

async function fetchWikidataEntities() {
  const ids = WIKIDATA_ENTITIES.map((e) => e.id);
  const entitiesById = {};
  const labelIdsToResolve = new Set();

  for (let i = 0; i < ids.length; i += 25) {
    const batch = ids.slice(i, i + 25);
    const params = new URLSearchParams({
      action: "wbgetentities",
      ids: batch.join("|"),
      props: "info|labels|descriptions|claims|sitelinks",
      languages: "en|bn",
      format: "json",
    });
    const data = await fetchJson(`https://www.wikidata.org/w/api.php?${params.toString()}`);
    for (const [eid, ent] of Object.entries(data?.entities || {})) {
      if (!ent || ent.missing !== undefined) continue;
      entitiesById[eid] = ent;
      const claims = ent.claims || {};
      for (const propId of Object.keys(WD_PROPERTIES)) {
        const list = claims[propId] || [];
        for (const stmt of list.slice(0, 2)) {
          const dv = stmt?.mainsnak?.datavalue;
          if (dv?.type === "wikibase-entityid" && dv.value?.id) {
            labelIdsToResolve.add(dv.value.id);
          }
        }
      }
    }
    await sleep(250);
  }

  // Resolve referenced Q-item labels (EN + BN)
  const resolvedLabels = {};
  const refIds = Array.from(labelIdsToResolve);
  for (let i = 0; i < refIds.length; i += 40) {
    const batch = refIds.slice(i, i + 40);
    const params = new URLSearchParams({
      action: "wbgetentities",
      ids: batch.join("|"),
      props: "labels",
      languages: "en|bn",
      format: "json",
    });
    const data = await fetchJson(`https://www.wikidata.org/w/api.php?${params.toString()}`);
    for (const [eid, ent] of Object.entries(data?.entities || {})) {
      resolvedLabels[eid] = {
        en: ent?.labels?.en?.value || eid,
        bn: ent?.labels?.bn?.value || ent?.labels?.en?.value || eid,
      };
    }
    await sleep(200);
  }

  const outFacts = [];
  const entityMeta = [];

  for (const cfg of WIKIDATA_ENTITIES) {
    const ent = entitiesById[cfg.id];
    if (!ent) continue;
    const labelEn = ent.labels?.en?.value || cfg.key;
    const labelBn = ent.labels?.bn?.value || "";
    const descEn = ent.descriptions?.en?.value || "";
    const descBn = ent.descriptions?.bn?.value || "";
    entityMeta.push({
      entityId: cfg.id,
      category: cfg.category,
      labelEn,
      labelBn,
      descEn,
      descBn,
      lastModified: ent.modified || null,
      wikidataUrl: `https://www.wikidata.org/wiki/${cfg.id}`,
    });

    const claims = ent.claims || {};
    for (const [propId, relName] of Object.entries(WD_PROPERTIES)) {
      const list = claims[propId] || [];
      for (const stmt of list.slice(0, 2)) {
        const dv = stmt?.mainsnak?.datavalue;
        if (!dv) continue;
        let objEn = null;
        let objBn = null;
        let unit = null;
        if (dv.type === "wikibase-entityid" && dv.value?.id) {
          const lbl = resolvedLabels[dv.value.id];
          objEn = lbl?.en || dv.value.id;
          objBn = lbl?.bn || objEn;
        } else if (dv.type === "string") {
          objEn = String(dv.value);
          objBn = String(dv.value);
        } else if (dv.type === "quantity") {
          objEn = String(dv.value.amount).replace(/^\+/, "");
          objBn = objEn;
          const u = String(dv.value.unit || "");
          if (u && u !== "1" && u.includes("/entity/")) {
            unit = u.split("/entity/")[1];
          }
        } else if (dv.type === "time" && dv.value?.time) {
          const clean = String(dv.value.time).replace(/^\+/, "").replace(/T00:00:00Z$/, "");
          objEn = clean.replace(/-00-00$/, "").replace(/-00$/, "");
          objBn = objEn;
        } else if (dv.type === "globecoordinate") {
          objEn = `${Number(dv.value.latitude).toFixed(4)}, ${Number(dv.value.longitude).toFixed(4)}`;
          objBn = objEn;
          unit = "deg";
        }
        if (objEn) {
          outFacts.push({
            entityId: cfg.id,
            category: cfg.category,
            subjectEn: labelEn,
            subjectBn: labelBn || labelEn,
            propertyId: propId,
            relation: relName,
            objectEn: objEn,
            objectBn: objBn || objEn,
            unit,
            modified: ent.modified || null,
            sourceUrl: `https://www.wikidata.org/wiki/${cfg.id}`,
          });
        }
      }
    }
  }

  return { entityMeta, outFacts };
}

async function main() {
  const fetchedAt = new Date().toISOString();
  const wikiRecords = [];
  const summary = {};

  for (const [category, langs] of Object.entries(WIKI_TOPICS)) {
    const enItems = await fetchWikiBatch("en", langs.en);
    const bnItems = await fetchWikiBatch("bn", langs.bn);
    summary[category] = { en: enItems.length, bn: bnItems.length };
    for (const item of [...enItems, ...bnItems]) {
      wikiRecords.push({ category, ...item, fetchedAt });
    }
    console.log(`[fetch] ${category}: en=${enItems.length}/${langs.en.length}, bn=${bnItems.length}/${langs.bn.length}`);
  }

  const wikiPath = path.join(RAW_DIR, "wikipedia_extracts.jsonl");
  const wikiStream = fs.createWriteStream(wikiPath, { encoding: "utf8" });
  for (const rec of wikiRecords) {
    wikiStream.write(JSON.stringify(rec) + "\n");
  }
  await new Promise((r) => wikiStream.end(r));

  console.log("[fetch] Fetching Wikidata CC0 structured facts...");
  const { entityMeta, outFacts } = await fetchWikidataEntities();
  const wdPath = path.join(RAW_DIR, "wikidata_facts.json");
  fs.writeFileSync(
    wdPath,
    JSON.stringify({ fetchedAt, license: "CC0-1.0", entities: entityMeta, facts: outFacts }, null, 2),
    "utf8"
  );
  console.log(`[fetch] Wikidata: entities=${entityMeta.length}, facts=${outFacts.length}`);
  console.log(`[fetch] Wrote raw snapshots to ${RAW_DIR}`);
  console.log("[fetch] Summary:", JSON.stringify(summary));
}

main().catch((err) => {
  console.error("[fetch] FAILED:", err);
  process.exit(1);
});

/**
 * Local Built-in Knowledge Retrieval Engine (Phase 5).
 *
 * Implements the required modular operations:
 *   - `searchKnowledge(query, options)`
 *   - `getDocument(documentId)`
 *   - `getRelatedFacts(entityId)`
 *   - `getSources(documentId)`
 *   - `getDatasetStatus()`
 *   - `verifyDatasetIntegrity()`
 *
 * Supports English, Bengali, and mixed Bengali-English queries using NFC
 * Unicode normalization, keyword/phrase matching, category hint narrowing,
 * structured fact lookup, deduplication, and AbortSignal cancellation.
 * Zero online embedding API calls; zero Node dependencies.
 */

import {
  BuiltinKnowledgeStore,
  getDefaultBuiltinKnowledgeStore,
} from "./builtinKnowledgeStore";
import type {
  BuiltinCategoryId,
  BuiltinDatasetStatus,
  BuiltinIntegrityReport,
  BuiltinKnowledgeSearchResult,
  BuiltinLanguage,
  BuiltinSourceRecord,
  CompactTextDocument,
  KnowledgeSearchOptions,
  RetrievedChunkHit,
  RetrievedFactHit,
  StructuredFactRecord,
} from "./types";

const BENGALI_SCRIPT_RE = /[\u0980-\u09FF]/;
const RAW_QID_RE = /^Q\d+$/i;

/** Minimum score required before NeuralController injects built-in chunk context into an LLM prompt. */
export const BUILTIN_MIN_CHUNK_INJECTION_SCORE = 26;
/** Minimum score required before NeuralController injects built-in fact context into an LLM prompt. */
export const BUILTIN_MIN_FACT_INJECTION_SCORE = 30;

const STOPWORDS = new Set([
  // English functional & everyday conversation words
  "the", "is", "are", "was", "were", "be", "been", "being", "am",
  "what", "who", "whom", "whose", "when", "where", "why", "how", "which",
  "about", "tell", "me", "my", "mine", "myself", "you", "your", "yours",
  "we", "us", "our", "ours", "they", "them", "their", "he", "him", "his", "she", "her",
  "explain", "define", "describe", "compare", "show", "give", "brief", "list",
  "of", "in", "on", "to", "for", "and", "or", "but", "not", "no", "yes",
  "an", "a", "with", "without", "from", "by", "as", "at", "that", "this", "these", "those",
  "it", "its", "do", "does", "did", "done", "doing", "can", "could", "will", "would",
  "shall", "should", "may", "might", "must", "please", "thank", "thanks", "thankyou",
  "hello", "hey", "hi", "greetings", "good", "bad", "great", "nice", "fine", "okay", "ok",
  "morning", "afternoon", "evening", "night", "today", "tomorrow", "yesterday", "tonight",
  "now", "then", "here", "there", "soon", "later", "always", "never", "still", "again",
  "have", "has", "had", "get", "got", "getting", "go", "goes", "going", "went", "gone",
  "want", "wants", "wanted", "need", "needs", "like", "love", "hate", "feel", "feeling",
  "know", "think", "believe", "see", "saw", "look", "come", "came", "take", "took",
  "make", "made", "say", "said", "talk", "talking", "let", "put", "keep",
  "home", "house", "work", "job", "office", "day", "week", "weekend", "month", "year",
  "plan", "plans", "friend", "friends", "family", "people", "person", "thing", "things",
  "time", "way", "very", "really", "just", "only", "also", "too", "so", "more", "most",
  "some", "any", "all", "many", "much", "few", "other", "another", "same", "such",
  "into", "over", "under", "after", "before", "between", "through", "up", "down", "out",
  "off", "back", "well", "better", "best", "worse", "worst", "new", "old", "big", "small",
  "if", "else", "because", "while", "until", "than", "even", "though", "own",
  "value", "name", "call", "called", "mean", "means", "meaning", "step", "using", "used",
  // Bengali functional & everyday conversation words
  "কি", "কী", "কে", "কবে", "কোথায়", "কেন", "কত", "কিভাবে", "কীভাবে", "কোন", "কোনটি",
  "সম্পর্কে", "সম্বন্ধে", "বিষয়ে", "বলো", "বলুন", "ব্যাখ্যা", "করো", "করুন", "করা", "করে", "করছি",
  "এবং", "ও", "বা", "কিন্তু", "তবে", "আর", "এর", "একটি", "একটা", "হয়", "হলো", "হয়েছে", "হবে", "ছিল",
  "আমি", "তুমি", "আপনি", "আমরা", "তারা", "সে", "তিনি", "আমার", "তোমার", "আপনার", "আমাদের", "তাদের",
  "এই", "সেই", "ওই", "এটি", "সেটি", "এটা", "ওটা", "এখানে", "সেখানে", "এখন", "তখন",
  "আজ", "কাল", "পরশু", "গতকাল", "আগামীকাল", "দিন", "রাত", "সকাল", "সন্ধ্যা", "সপ্তাহ", "সময়",
  "ভালো", "খারাপ", "ঠিক", "আছে", "নেই", "নাই", "থাকো", "থাকুন", "যাচ্ছি", "যাই", "যাব", "আসছি",
  "চাই", "চাইছি", "জানি", "জানতে", "মনে", "লাগছে", "কথা", "কাজ", "বাড়ি", "বাসা", "বন্ধু", "বন্ধুরা",
  "হ্যালো", "হাই", "নমস্কার", "সালাম", "ধন্যবাদ", "প্লিজ", "দয়া", "দাও", "দিন", "নিয়ে", "দিয়ে", "থেকে",
  "কেমন", "আছেন", "আছো", "খুব", "অনেক", "একটু", "সব", "কিছু", "আরও", "শুধু", "সাথে", "সঙ্গে", "জন্য",
]);

const BN_SUFFIXES = ["গুলোর", "গুলো", "সমূহ", "দের", "ের", "কে", "তে", "য়", "রা", "র"];

const CATEGORY_HINTS: ReadonlyArray<{
  category: BuiltinCategoryId;
  pattern: RegExp;
}> = [
  {
    category: "bangladesh",
    pattern:
      /(?<![\p{L}\p{M}\p{N}])(bangladesh|dhaka|chittagong|chattogram|sylhet|rajshahi|khulna|padma\s+bridge|sundarbans|liberation\s+war|bengali\s+language\s+movement|1971|1952|biman|taka)(?![\p{L}\p{M}\p{N}])|বাংলাদেশ|ঢাকা|চট্টগ্রাম|সিলেট|রাজশাহী|খুলনা|পদ্মা\s*সেতু|সুন্দরবন|মুক্তিযুদ্ধ|স্বাধীনতা\s*যুদ্ধ|ভাষা\s*আন্দোলন|সংবিধান|বিভাগ/iu,
  },
  {
    category: "mathematics",
    pattern:
      /(?<![\p{L}\p{M}\p{N}])(math|mathematics|arithmetic|algebra|geometry|trigonometry|calculus|statistics|probability|discrete\s+mathematics|linear\s+algebra|pythagorean|prime\s+number|number\s+theory|pi|euler|matrix|derivative|integral|equation)(?![\p{L}\p{M}\p{N}])|গণিত|পাটিগণিত|বীজগণিত|জ্যামিতি|ত্রিকোণমিতি|ক্যালকুলাস|পরিসংখ্যান|সম্ভাবনা|মৌলিক\s*সংখ্যা/iu,
  },
  {
    category: "science",
    pattern:
      /(?<![\p{L}\p{M}\p{N}])(physics|chemistry|biology|astronomy|earth\s+science|quantum|relativity|newton|gravity|thermodynamics|electromagnetism|periodic\s+table|dna|photosynthesis|solar\s+system|planet|earth|sun|moon|mars|jupiter|saturn|hydrogen|carbon|oxygen|iron|gold|water|molecule|atom|speed\s+of\s+light|orbital\s+period|surface\s+area|plate\s+tectonics)(?![\p{L}\p{M}\p{N}])|পদার্থবিজ্ঞান|রসায়ন|জীববিজ্ঞান|জ্যোতির্বিজ্ঞান|কোয়ান্টাম|আপেক্ষিকতা|ডিএনএ|সালোকসংশ্লেষণ|সৌরজগৎ|পৃথিবী|সূর্য|চাঁদ|পানি|অক্সিজেন|হাইড্রোজেন|কার্বন|আলোর\s*গতি/iu,
  },
  {
    category: "computer_science",
    pattern:
      /(?<![\p{L}\p{M}\p{N}])(computer\s+science|algorithm|data\s+structure|operating\s+system|computer\s+network|database|sql|software\s+engineering|cybersecurity|computer\s+security|encryption|http|tcp|ip|compiler|big\s*o|typescript|python|javascript|programming|merge\s+sort|quicksort|time\s+complexity)(?![\p{L}\p{M}\p{N}])|কম্পিউটার\s*বিজ্ঞান|অ্যালগরিদম|ডাটা\s*স্ট্রাকচার|অপারেটিং\s*সিস্টেম|নেটওয়ার্ক|ডেটাবেস|প্রোগ্রামিং/iu,
  },
  {
    category: "ai_technology",
    pattern:
      /(?<![\p{L}\p{M}\p{N}])(artificial\s+intelligence|ai|machine\s+learning|deep\s+learning|neural\s+network|robotics|computer\s+vision|natural\s+language\s+processing|nlp|large\s+language\s+model|llm|transformer|internet|world\s+wide\s+web|semiconductor)(?![\p{L}\p{M}\p{N}])|কৃত্রিম\s*বুদ্ধিমত্তা|মেশিন\s*লার্নিং|ডিপ\s*লার্নিং|নিউরাল\s*নেটওয়ার্ক|রোবোটিক্স|ইন্টারনেট/iu,
  },
  {
    category: "world",
    pattern:
      /(?<![\p{L}\p{M}\p{N}])(united\s+nations|un|who|unesco|world\s+bank|paris\s+agreement|climate\s+change|continent|asia|industrial\s+revolution|world\s+war|india|china|united\s+states|usa|japan|united\s+kingdom|germany|france|capital\s+of)(?![\p{L}\p{M}\p{N}])|জাতিসংঘ|বিশ্ব\s*স্বাস্থ্য\s*সংস্থা|ইউনেস্কো|জলবায়ু\s*পরিবর্তন|এশিয়া|দ্বিতীয়\s*বিশ্বযুদ্ধ|ভারত|চীন|জাপান|রাজধানী/iu,
  },
  {
    category: "language",
    pattern:
      /(?<![\p{L}\p{M}\p{N}])(bengali\s+language|bangla|bengali\s+alphabet|english\s+language|grammar|linguistics|translation|phonetics|syntax|vocabulary)(?![\p{L}\p{M}\p{N}])|বাংলা\s*ভাষা|বাংলা\s*বর্ণমালা|ইংরেজি\s*ভাষা|ব্যাকরণ|ভাষাবিজ্ঞান|অনুবাদ|শব্দভাণ্ডার/iu,
  },
  {
    category: "education",
    pattern:
      /(?<![\p{L}\p{M}\p{N}])(education|scientific\s+method|si\s+units?|international\s+system\s+of\s+units|scientific\s+notation|critical\s+thinking|literacy|open\s+educational)(?![\p{L}\p{M}\p{N}])|শিক্ষা|বৈজ্ঞানিক\s*পদ্ধতি|আন্তর্জাতিক\s*একক|সাক্ষরতা/iu,
  },
  {
    category: "news_archive",
    pattern:
      /(?<![\p{L}\p{M}\p{N}])(2024|2025|2026|quota\s+reform|ai\s+boom|timeline|archive)(?![\p{L}\p{M}\p{N}])|২০২৪|২০২৫|২০২৬|কোটা\s*সংস্কার/iu,
  },
];

export function normalizeKnowledgeText(raw: string): string {
  return (raw || "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitUnicodeTokens(norm: string): string[] {
  if (!norm) return [];
  return norm.match(/[\p{L}\p{M}\p{N}]+/gu) || [];
}

function stemToken(tok: string): string {
  if (BENGALI_SCRIPT_RE.test(tok)) {
    for (const suf of BN_SUFFIXES) {
      if (tok.length >= suf.length + 2 && tok.endsWith(suf)) {
        return tok.slice(0, tok.length - suf.length);
      }
    }
    return tok;
  }
  if (tok.length >= 5 && tok.endsWith("s") && !tok.endsWith("ss")) {
    return tok.slice(0, -1);
  }
  return tok;
}

function buildWordSet(raw: string): Set<string> {
  const words = splitUnicodeTokens(normalizeKnowledgeText(raw));
  const set = new Set<string>();
  for (const w of words) {
    set.add(w);
    const stem = stemToken(w);
    if (stem !== w) set.add(stem);
  }
  return set;
}

function hasExactPhraseWithBoundaries(haystackNorm: string, phraseNorm: string): boolean {
  if (!haystackNorm || !phraseNorm || phraseNorm.length < 2) return false;
  if (haystackNorm === phraseNorm) return true;
  return ` ${haystackNorm} `.includes(` ${phraseNorm} `);
}

function matchesTokenInWordSet(tok: string, wordSet: Set<string>): boolean {
  if (wordSet.has(tok)) return true;
  const stem = stemToken(tok);
  if (stem !== tok && wordSet.has(stem)) return true;
  // Bengali word-start prefix fallback (strictly at word boundary, length >= 4)
  if (BENGALI_SCRIPT_RE.test(stem) && stem.length >= 4) {
    for (const w of wordSet) {
      if (BENGALI_SCRIPT_RE.test(w) && w.length >= 4 && (w.startsWith(stem) || stem.startsWith(w))) {
        return true;
      }
    }
  }
  return false;
}

export function tokenizeKnowledgeQuery(raw: string): string[] {
  const norm = normalizeKnowledgeText(raw);
  if (!norm) return [];
  const rawTokens = splitUnicodeTokens(norm).filter((t) => t.length >= 2);
  // Strictly remove stopwords — never fall back to returning stopword-only everyday queries!
  const filtered = rawTokens.filter((t) => !STOPWORDS.has(t) && !STOPWORDS.has(stemToken(t)));
  return Array.from(new Set(filtered));
}

export function detectBuiltinQueryLanguage(
  query: string,
  requested?: BuiltinLanguage | "mixed" | "auto"
): BuiltinLanguage {
  if (requested === "bn" || requested === "en") return requested;
  return BENGALI_SCRIPT_RE.test(query || "") ? "bn" : "en";
}

export function inferTargetCategories(
  query: string,
  available: readonly BuiltinCategoryId[],
  explicit?: readonly BuiltinCategoryId[]
): BuiltinCategoryId[] {
  const availSet = new Set(available);
  if (explicit && explicit.length > 0) {
    return explicit.filter((c) => availSet.has(c));
  }
  const matched: BuiltinCategoryId[] = [];
  for (const hint of CATEGORY_HINTS) {
    if (hint.pattern.test(query || "") && availSet.has(hint.category)) {
      matched.push(hint.category);
    }
  }
  if (matched.length > 0) {
    return matched.slice(0, 3);
  }
  return [...available];
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export async function searchKnowledge(
  query: string,
  options: KnowledgeSearchOptions = {},
  store: BuiltinKnowledgeStore = getDefaultBuiltinKnowledgeStore()
): Promise<BuiltinKnowledgeSearchResult> {
  const start = nowMs();
  const trimmed = (query || "").trim();
  const language = detectBuiltinQueryLanguage(trimmed, options.language);

  if (!trimmed) {
    return {
      ok: true,
      query: "",
      language,
      categoriesSearched: [],
      chunks: [],
      facts: [],
      datasetVersion: null,
      latencyMs: 0,
    };
  }

  if (options.signal?.aborted) {
    throw new DOMException("Built-in knowledge search aborted.", "AbortError");
  }

  const tokens = tokenizeKnowledgeQuery(trimmed);
  const targetEntity = options.entityId?.trim().toLowerCase();

  // Conservative gate: stopword-only everyday greetings/chatter return empty immediately
  // without even loading any shard into RAM.
  if (tokens.length === 0 && !targetEntity) {
    return {
      ok: true,
      query: trimmed,
      language,
      categoriesSearched: [],
      chunks: [],
      facts: [],
      datasetVersion: null,
      latencyMs: Number((nowMs() - start).toFixed(2)),
    };
  }

  const manifest = await store.loadManifest(options.signal);
  if (!manifest) {
    return {
      ok: false,
      query: trimmed,
      language,
      categoriesSearched: [],
      chunks: [],
      facts: [],
      datasetVersion: null,
      latencyMs: Number((nowMs() - start).toFixed(2)),
      error: store.getLastError() || "Built-in knowledge dataset unavailable.",
    };
  }

  const allCategories = manifest.shards.map((s) => s.category);
  const categoriesToScan = inferTargetCategories(trimmed, allCategories, options.categories);
  const hasExplicitHint =
    Boolean(options.categories && options.categories.length > 0) ||
    CATEGORY_HINTS.some((h) => h.pattern.test(trimmed));
  const normQuery = normalizeKnowledgeText(trimmed);
  const hasMixedScript =
    BENGALI_SCRIPT_RE.test(trimmed) && /[A-Za-z]/.test(trimmed);
  const limit = Math.max(1, Math.min(options.limit ?? 5, 15));
  const maxFacts = Math.max(0, Math.min(options.maxFacts ?? 6, 20));

  const chunkHits: RetrievedChunkHit[] = [];
  const factHits: RetrievedFactHit[] = [];

  for (const cat of categoriesToScan) {
    if (options.signal?.aborted) {
      throw new DOMException("Built-in knowledge search aborted.", "AbortError");
    }
    const shard = await store.loadShard(cat, { signal: options.signal });
    if (!shard) continue;

    const sourceById = new Map<string, BuiltinSourceRecord>(
      shard.sources.map((s) => [s.id, s])
    );

    // Match entity aliases on word boundaries so bilingual queries match Wikidata IDs cleanly.
    const matchedEntityIds = new Set<string>();
    for (const ent of shard.entities || []) {
      const enL = normalizeKnowledgeText(ent.labelEn);
      const bnL = normalizeKnowledgeText(ent.labelBn);
      if (
        (enL && enL.length >= 2 && hasExactPhraseWithBoundaries(normQuery, enL)) ||
        (bnL && bnL.length >= 2 && hasExactPhraseWithBoundaries(normQuery, bnL)) ||
        (targetEntity && ent.entityId.toLowerCase() === targetEntity)
      ) {
        matchedEntityIds.add(ent.entityId);
      }
      // Also check Bengali stemmed alias tokens for inflected forms (e.g., "বাংলাদেশের" -> "বাংলাদেশ")
      if (bnL && bnL.length >= 3) {
        const bnTokens = splitUnicodeTokens(bnL);
        const qSet = buildWordSet(trimmed);
        if (bnTokens.length > 0 && bnTokens.every((bt) => matchesTokenInWordSet(bt, qSet))) {
          matchedEntityIds.add(ent.entityId);
        }
      }
    }

    for (const chunk of shard.chunks) {
      const titleNorm = normalizeKnowledgeText(chunk.title);
      const titleWords = buildWordSet(chunk.title);
      const textWords = buildWordSet(chunk.text);
      let score = 0;

      const entityHit = Boolean(targetEntity && chunk.entityId.toLowerCase() === targetEntity);
      if (entityHit) score += 45;

      let exactTitlePhrase = false;
      if (normQuery.length >= 3 && titleNorm === normQuery) {
        score += 60;
        exactTitlePhrase = true;
      } else if (normQuery.length >= 4 && hasExactPhraseWithBoundaries(normQuery, titleNorm) && titleNorm.length >= 3) {
        score += 36;
        exactTitlePhrase = true;
      } else if (normQuery.length >= 4 && hasExactPhraseWithBoundaries(titleNorm, normQuery)) {
        score += 32;
        exactTitlePhrase = true;
      }

      let titleMatches = 0;
      let bodyMatches = 0;
      for (const tok of tokens) {
        if (matchesTokenInWordSet(tok, titleWords)) {
          score += 22;
          titleMatches += 1;
        } else if (matchesTokenInWordSet(tok, textWords)) {
          score += 9;
          bodyMatches += 1;
        }
      }

      const totalMatched = titleMatches + bodyMatches;
      if (!entityHit && !exactTitlePhrase && totalMatched === 0) continue;

      // Precision guard: avoid incidental body-word false positives when there is no title/entity match.
      if (!entityHit && !exactTitlePhrase && titleMatches === 0) {
        const minBodyMatches = tokens.length >= 4 ? Math.ceil(tokens.length * 0.5) : 2;
        if (tokens.length >= 2 && bodyMatches < minBodyMatches) continue;
        if (!hasExplicitHint && bodyMatches < 2) continue;
      }

      if (tokens.length >= 2 && totalMatched >= 2) {
        score += totalMatched * 5;
      }
      if (hasExplicitHint && categoriesToScan.includes(cat)) {
        score += 4;
      }
      // Small lead-chunk and language bonuses ONLY after genuine relevance match
      if (chunk.chunkIndex === 0) score += 4;
      if (!hasMixedScript && chunk.language === language) score += 6;

      if (score >= 18) {
        chunkHits.push({
          chunk,
          score,
          source: sourceById.get(chunk.sourceId) ?? null,
        });
      }
    }

    if (maxFacts > 0) {
      const asksHistory = /\b(history|historical|former|formerly|1956|1971|past|previously|when|used to)\b|ইতিহাস|পূর্বে|আগে|তৎকালীন|পাকিস্তান/iu.test(
        trimmed
      );
      for (const fact of shard.facts) {
        // Hard defensive guards: never return quarantined facts or unresolved Q-ID units
        if (fact.verification_status === "quarantined") continue;
        if (fact.unit && RAW_QID_RE.test(fact.unit.trim())) continue;
        if (fact.temporal_scope === "historical" && !asksHistory) continue;

        const subjEnWords = buildWordSet(fact.subject);
        const subjBnWords = buildWordSet(fact.subjectBn);
        const relWords = buildWordSet(fact.relation.replace(/_/g, " "));
        const objEnWords = buildWordSet(fact.object);
        const objBnWords = buildWordSet(fact.objectBn);

        let score = 0;
        const entityMatched = matchedEntityIds.has(fact.entityId);
        if (entityMatched) score += 28;
        if (targetEntity && fact.entityId.toLowerCase() === targetEntity) score += 40;

        let subjMatches = 0;
        let relMatches = 0;
        let objMatches = 0;
        for (const tok of tokens) {
          if (matchesTokenInWordSet(tok, subjEnWords) || matchesTokenInWordSet(tok, subjBnWords)) {
            score += 14;
            subjMatches += 1;
          }
          if (matchesTokenInWordSet(tok, relWords)) {
            score += 18;
            relMatches += 1;
          }
          if (matchesTokenInWordSet(tok, objEnWords) || matchesTokenInWordSet(tok, objBnWords)) {
            score += 8;
            objMatches += 1;
          }
        }

        // Do not emit random entity facts when neither the entity nor its subject matched.
        if (!entityMatched && !targetEntity && subjMatches === 0 && relMatches + objMatches < 2) {
          continue;
        }
        // Slight boost for preferred/explicitly-referenced current snapshot facts
        if (fact.temporal_scope === "current_snapshot" && fact.has_explicit_reference) {
          score += 3;
        }
        if (fact.statement_rank === "preferred") {
          score += 3;
        }

        if (score >= 22) {
          factHits.push({
            fact,
            score,
            source: sourceById.get(fact.sourceId) ?? null,
          });
        }
      }
    }
  }

  chunkHits.sort((a, b) => b.score - a.score || a.chunk.chunkIndex - b.chunk.chunkIndex);
  factHits.sort((a, b) => b.score - a.score);

  // Deduplicate chunks by exact text fingerprint & limit per document for diversity
  const seenChunkText = new Set<string>();
  const docCount = new Map<string, number>();
  const selectedChunks: RetrievedChunkHit[] = [];
  for (const hit of chunkHits) {
    const key = normalizeKnowledgeText(hit.chunk.text).slice(0, 120);
    if (seenChunkText.has(key)) continue;
    const perDoc = docCount.get(hit.chunk.documentId) ?? 0;
    if (perDoc >= 2 && chunkHits.length > limit) continue;
    seenChunkText.add(key);
    docCount.set(hit.chunk.documentId, perDoc + 1);
    selectedChunks.push(hit);
    if (selectedChunks.length >= limit) break;
  }

  const seenFactKey = new Set<string>();
  const selectedFacts: RetrievedFactHit[] = [];
  for (const hit of factHits) {
    const key = `${hit.fact.entityId}|${hit.fact.propertyId}|${hit.fact.object.toLowerCase()}|${hit.fact.temporal_scope ?? "current"}`;
    if (seenFactKey.has(key)) continue;
    seenFactKey.add(key);
    selectedFacts.push(hit);
    if (selectedFacts.length >= maxFacts) break;
  }

  return {
    ok: true,
    query: trimmed,
    language,
    categoriesSearched: categoriesToScan,
    chunks: selectedChunks,
    facts: selectedFacts,
    datasetVersion: manifest.datasetVersion,
    latencyMs: Number((nowMs() - start).toFixed(2)),
  };
}

export async function getDocument(
  documentId: string,
  store: BuiltinKnowledgeStore = getDefaultBuiltinKnowledgeStore()
): Promise<{
  document: CompactTextDocument;
  chunks: readonly RetrievedChunkHit[];
  sources: readonly BuiltinSourceRecord[];
} | null> {
  const id = (documentId || "").trim();
  if (!id) return null;
  const manifest = await store.loadManifest();
  if (!manifest) return null;

  for (const entry of manifest.shards) {
    const shard = await store.loadShard(entry.category);
    if (!shard) continue;
    const doc = shard.documents.find((d) => d.id === id);
    if (!doc) continue;
    const sourceById = new Map(shard.sources.map((s) => [s.id, s]));
    const docChunks = shard.chunks
      .filter((c) => c.documentId === id)
      .sort((a, b) => a.chunkIndex - b.chunkIndex)
      .map((chunk) => ({
        chunk,
        score: 100,
        source: sourceById.get(chunk.sourceId) ?? null,
      }));
    const src = sourceById.get(doc.sourceId);
    return {
      document: doc,
      chunks: docChunks,
      sources: src ? [src] : [],
    };
  }
  return null;
}

export async function getRelatedFacts(
  entityId: string,
  store: BuiltinKnowledgeStore = getDefaultBuiltinKnowledgeStore()
): Promise<readonly { fact: StructuredFactRecord; source: BuiltinSourceRecord | null }[]> {
  const raw = (entityId || "").trim();
  if (!raw) return [];
  const norm = normalizeKnowledgeText(raw);
  const manifest = await store.loadManifest();
  if (!manifest) return [];

  const results: Array<{ fact: StructuredFactRecord; source: BuiltinSourceRecord | null }> = [];
  for (const entry of manifest.shards) {
    if (entry.factCount === 0) continue;
    const shard = await store.loadShard(entry.category);
    if (!shard) continue;
    const sourceById = new Map(shard.sources.map((s) => [s.id, s]));
    for (const fact of shard.facts) {
      if (
        fact.entityId.toLowerCase() === raw.toLowerCase() ||
        normalizeKnowledgeText(fact.subject) === norm ||
        normalizeKnowledgeText(fact.subjectBn) === norm
      ) {
        results.push({
          fact,
          source: sourceById.get(fact.sourceId) ?? null,
        });
      }
    }
  }
  return results;
}

export async function getSources(
  documentId: string,
  store: BuiltinKnowledgeStore = getDefaultBuiltinKnowledgeStore()
): Promise<readonly BuiltinSourceRecord[]> {
  const doc = await getDocument(documentId, store);
  return doc ? doc.sources : [];
}

export async function getDatasetStatus(
  store: BuiltinKnowledgeStore = getDefaultBuiltinKnowledgeStore()
): Promise<BuiltinDatasetStatus> {
  const manifest = await store.loadManifest();
  const report = store.getLastIntegrityReport();
  if (!manifest) {
    return {
      available: false,
      offlineReady: false,
      state: report?.state ?? (store.getLastError()?.includes("malformed") ? "corrupted" : "missing"),
      datasetVersion: null,
      coverageThrough: null,
      lastUpdated: null,
      languages: [],
      categories: [],
      totalDocuments: 0,
      totalFacts: 0,
      totalChunks: 0,
      totalCompressedBytes: 0,
      totalUncompressedBytes: 0,
      datasets: [],
      loadedShardsInMemory: store.getLoadedShardCount(),
      lastIntegrityCheck: report,
      error: store.getLastError() ?? "Built-in knowledge package is unavailable.",
    };
  }

  const integrityState = report?.state ?? "unverified";
  const offlineReady =
    integrityState === "verified" ||
    (integrityState === "unverified" && !store.getLastError());

  return {
    available: true,
    offlineReady,
    state: integrityState,
    datasetVersion: manifest.datasetVersion,
    coverageThrough: manifest.coverageThrough,
    lastUpdated: manifest.newestRevision || manifest.builtAt,
    languages: manifest.languages,
    categories: manifest.shards.map((s) => ({
      id: s.category,
      label: s.label,
      documents: s.documentCount,
      facts: s.factCount,
      chunks: s.chunkCount,
      compressedBytes: s.compressedBytes,
    })),
    totalDocuments: manifest.totalDocuments,
    totalFacts: manifest.totalFacts,
    totalChunks: manifest.totalChunks,
    totalCompressedBytes: manifest.totalCompressedBytes,
    totalUncompressedBytes: manifest.totalUncompressedBytes,
    datasets: manifest.datasets,
    loadedShardsInMemory: store.getLoadedShardCount(),
    lastIntegrityCheck: report,
  };
}

export async function verifyDatasetIntegrity(
  signal?: AbortSignal,
  store: BuiltinKnowledgeStore = getDefaultBuiltinKnowledgeStore()
): Promise<BuiltinIntegrityReport> {
  return store.verifyAllShards(signal);
}

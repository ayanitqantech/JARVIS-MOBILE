/**
 * Modular Knowledge Gateway Interface & Temporal Router (Phases 11–12).
 *
 * Target priority:
 *   1. Built-in Knowledge (permanent offline verified datasets)
 *   2. Existing Approved Local Knowledge (offline `knowledge_cache`)
 *   3. Future Cloud Knowledge Gateway (contract-only, disabled stub)
 *   4. Existing Live Web Search (`net.web_search` via `AgentOrchestrator`)
 *
 * Temporal safety:
 * - Static/foundational topics (math, established science, CS, Bangladesh
 *   history, language, education) prefer Built-in Knowledge first.
 * - Real-time/mutable topics (weather, breaking news, today's prices, live
 *   scores, current officeholders) route to Live Web Search first.
 */

import { retrieveCachedKnowledge } from "../knowledgeCache";
import { getDefaultAgentOrchestrator } from "../../agents/agentOrchestrator";
import { WEB_SEARCH_AGENT_ID } from "../../agents/agents/webSearchAgent";
import {
  getDatasetStatus,
  searchKnowledge,
  verifyDatasetIntegrity,
} from "./retrievalEngine";
import type {
  BuiltInKnowledgeProviderContract,
  CloudKnowledgeProviderContract,
  KnowledgeGatewayQuery,
  KnowledgeProviderHealth,
  KnowledgeSourceTier,
  LiveWebSearchProviderContract,
  LocalKnowledgeProviderContract,
} from "./types";

const REAL_TIME_MUTABLE_RE =
  /\b(weather|forecast|temperature\s+now|today'?s?\s+(?:news|weather|price|score|match|rate)|breaking\s+news|latest\s+(?:news|updates?|release|version)|right\s+now|currently|live\s+score|stock\s+price|exchange\s+rate|dollar\s+rate|gold\s+price|who\s+won|current\s+(?:president|prime\s+minister|ceo|minister|chief\s+adviser))\b|আজকের\s*(?:খবর|আবহাওয়া|দাম|স্কোর)|বর্তমান\s*(?:দাম|তাপমাত্রা|অবস্থা|প্রধানমন্ত্রী|রাষ্ট্রপতি)|সর্বশেষ\s*(?:খবর|সংবাদ|আপডেট)|লাইভ\s*স্কোর/iu;

const BUILTIN_PREFERRED_RE =
  /\b(math|mathematics|algebra|geometry|trigonometry|calculus|statistics|probability|pythagorean|prime\s+number|physics|chemistry|biology|astronomy|earth|planet|solar\s+system|newton|quantum|relativity|dna|photosynthesis|periodic\s+table|algorithm|data\s+structure|operating\s+system|database|sql|tcp|http|encryption|artificial\s+intelligence|machine\s+learning|deep\s+learning|neural\s+network|bangladesh|dhaka|liberation\s+war|1971|1952|constitution|sundarbans|padma\s+bridge|united\s+nations|who|unesco|grammar|bengali|linguistics|si\s+units?|scientific\s+method|history\s+of|what\s+is|define|explain)\b|গণিত|বীজগণিত|জ্যামিতি|ত্রিকোণমিতি|ক্যালকুলাস|পদার্থবিজ্ঞান|রসায়ন|জীববিজ্ঞান|জ্যোতির্বিজ্ঞান|বাংলাদেশ|ঢাকা|মুক্তিযুদ্ধ|স্বাধীনতা\s*যুদ্ধ|ভাষা\s*আন্দোলন|সংবিধান|সুন্দরবন|পদ্মা\s*সেতু|অ্যালগরিদম|ডেটাবেস|কৃত্রিম\s*বুদ্ধিমত্তা|মেশিন\s*লার্নিং|ব্যাকরণ|জাতিসংঘ|ইতিহাস|কী|কি/iu;

export type TemporalQueryIntent = "realtime_mutable" | "foundational_static" | "general";

export function classifyTemporalIntent(query: string): TemporalQueryIntent {
  const text = (query || "").trim();
  if (!text) return "general";
  if (REAL_TIME_MUTABLE_RE.test(text)) return "realtime_mutable";
  if (BUILTIN_PREFERRED_RE.test(text)) return "foundational_static";
  return "general";
}

export function resolveKnowledgeRoutingOrder(
  query: string,
  options?: { isOnline?: boolean; allowLiveSearch?: boolean }
): readonly KnowledgeSourceTier[] {
  const isOnline = options?.isOnline ?? true;
  const allowLive = options?.allowLiveSearch ?? true;
  const intent = classifyTemporalIntent(query);

  if (intent === "realtime_mutable") {
    return isOnline && allowLive
      ? ["live_web", "local_cache", "builtin"]
      : ["local_cache", "builtin"];
  }
  if (intent === "foundational_static") {
    return isOnline && allowLive
      ? ["builtin", "local_cache", "live_web"]
      : ["builtin", "local_cache"];
  }
  return isOnline && allowLive
    ? ["builtin", "local_cache", "cloud_gateway", "live_web"]
    : ["builtin", "local_cache"];
}

export function createBuiltInKnowledgeProvider(): BuiltInKnowledgeProviderContract {
  return {
    tier: "builtin",
    async search(query: KnowledgeGatewayQuery) {
      return searchKnowledge(query.query, {
        language: query.language === "bilingual" ? "auto" : query.language ?? "auto",
        limit: query.limit ?? 5,
        signal: query.signal,
      });
    },
    getStatus: () => getDatasetStatus(),
    verifyIntegrity: () => verifyDatasetIntegrity(),
  };
}

export function createLocalCacheKnowledgeProvider(): LocalKnowledgeProviderContract {
  return {
    tier: "local_cache",
    async search(query: KnowledgeGatewayQuery) {
      if (!query.uid) return { ok: false, hasStale: false, items: [] };
      const res = await retrieveCachedKnowledge({
        uid: query.uid,
        query: query.query,
        language: query.language === "bilingual" ? undefined : query.language,
        limit: query.limit ?? 5,
        allowStale: true,
      });
      return {
        ok: res.items.length > 0,
        hasStale: res.hasStale,
        items: res.items.map((item) => ({
          title: item.title,
          url: item.url,
          snippet: item.snippet,
          source: item.source,
          retrievedAt: item.retrievedAt,
          publishedAt: item.publishedAt,
          isCached: true as const,
        })),
      };
    },
  };
}

/**
 * Contract-only future Cloud Knowledge Gateway.
 * Disabled until an authorized backend (e.g. Cloudflare R2/D1/Worker) is provisioned.
 */
export function createCloudKnowledgeGatewayStub(): CloudKnowledgeProviderContract {
  return {
    tier: "cloud_gateway",
    enabled: false,
    async search() {
      return { ok: false, reason: "disabled_not_provisioned" };
    },
    getHealth(): KnowledgeProviderHealth {
      return {
        tier: "cloud_gateway",
        name: "Cloud Knowledge Gateway",
        enabled: false,
        availableOffline: false,
        note: "Contract defined only; no cloud infrastructure is provisioned.",
      };
    },
  };
}

export function createLiveWebSearchProvider(): LiveWebSearchProviderContract {
  return {
    tier: "live_web",
    async search(query: KnowledgeGatewayQuery) {
      if (!query.uid || query.isOnline === false) {
        return { ok: false, summaryText: "", items: [] };
      }
      const orchestrator = getDefaultAgentOrchestrator();
      const response = await orchestrator.execute({
        uid: query.uid,
        agentId: WEB_SEARCH_AGENT_ID,
        input: {
          query: query.query.slice(0, 300),
          limit: Math.min(query.limit ?? 5, 10),
          language: query.language === "bn" ? "bn" : "en",
        },
        upstreamGateBlocked: false,
        signal: query.signal,
      });
      if (!response.result.ok) {
        return { ok: false, summaryText: response.result.summaryText, items: [] };
      }
      return {
        ok: true,
        summaryText: response.result.summaryText,
        items: (response.result.sources ?? []).map((s) => ({
          title: s.title,
          url: s.url,
          snippet: s.snippet,
          source: s.source,
          publishedAt: s.publishedAt,
          retrievedAt: s.retrievedAt,
        })),
      };
    },
  };
}

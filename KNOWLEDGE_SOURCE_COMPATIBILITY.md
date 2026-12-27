# External Knowledge & Search Source Compatibility Matrix (Phase 0)

**Evaluation Date**: 2026-12-27  
**Constraint**: Zero additional paid servers/VPS, zero massive datasets bundled in APK, commercial-app awareness, HTTPS-only, honest free-tier limits.

---

## 1. Search API Providers Evaluation

| Provider | License / Terms | Free Tier / Credits | API Key Required? | Quality & News Coverage | Reliability / Limits | Activated Initially? | Rationale |
|---|---|---|---|---|---|---|---|
| **Firecrawl Search API v2** (`POST https://api.firecrawl.dev/v2/search`) | Hosted SaaS API; commercial use permitted under Firecrawl terms | **Keyless**: rate-limited per IP; **Free account**: 1,000 credits/mo (2 credits per 10 search results); Hobby ~$19/mo | Optional (keyless tested live HTTP 200; Worker Secret or BYOK recommended for production) | Strong general web search + dedicated `sources: ["news"]` news mode; returns markdown descriptions/snippets | Live verified HTTP/2 200 with `access-control-allow-origin: *`; shared Worker edge IPs may hit keyless IP rate limits faster | **Yes (Primary, keyless or key)** | Passed live keyless verification on both `web` and `news` sources; supports optional secret & BYOK; no mandatory billing. |
| **Wikimedia / Wikipedia MediaWiki API** | CC BY-SA 4.0 / public API; commercial OK with attribution | Free, keyless | No | High-quality encyclopedic, scientific, historical, and Bengali (`bn.wikipedia.org`) coverage; weak on breaking news | Very reliable; polite request volume, descriptive attribution required | **Yes (Fallback — Encyclopedic)** | Already integrated and verified; preserves Bengali & historical accuracy at zero cost. |
| **DuckDuckGo Instant Answer API** | Public free endpoint; attribution required | Free, keyless | No | Entity summaries & instant answers; NOT a full organic web index or live news feed | Reliable for entities; frequently empty for long-tail or breaking news queries | **Yes (Fallback — Instant Answers)** | Already integrated and verified; lightweight zero-cost fallback. |
| **Tavily Search API** (`POST https://api.tavily.com/search`) | Commercial SaaS API; commercial use permitted | **Researcher Free Tier**: 1,000 credits/mo, no credit card, ~100 RPM (1 credit basic / 2 advanced) | **Yes** (no keyless mode) | Built for LLM RAG; high relevance + news topic + `published_date` metadata | Very reliable under API key | **Registered, Disabled Unless Key Present (BYOK / Worker Secret)** | Passes free-tier & commercial audit; cleanly activates when admin sets `TAVILY_API_KEY` or user supplies BYOK key. |
| **Exa Search API** (`POST https://api.exa.ai/search`) | Commercial SaaS API; commercial use permitted | **$10/mo free credits** + $10 signup bonus, no credit card, ~10 QPS (~2,500 Lite searches/mo) | **Yes** (no keyless mode) | Neural/semantic search, strong technical docs, research & recent web content | Very reliable under API key | **Registered, Disabled Unless Key Present (BYOK / Worker Secret)** | Passes free-tier & commercial audit; strong complement for technical docs & semantic retrieval when key is supplied. |
| **Brave Search API** | Commercial SaaS API | $5/mo free credits (~1,000 req/mo) | **Yes + Credit Card Required** | Strong independent web & news index | Reliable | **Deferred / Not Activated** | Standard API terms **forbid persistent caching/storing results** beyond transient display, and require a credit card even for free credits. Violates JARVIS offline-cache & zero-CC constraints. Documented for future enterprise opt-in only. |
| **Custom SearXNG** (user-supplied HTTPS) | AGPL-3.0 (self-hosted by user, never by JARVIS) | Depends on user's instance | No (instance URL required) | Full metasearch if user operates their own instance | Depends on user host; SSRF-protected (HTTPS only, blocks loopback/private/LAN IPs) | **Optional (Disabled by default)** | Preserved from existing implementation for power users; zero server cost to JARVIS. |

### Multi-Provider Registry Capacity

The new `SearchProviderRegistry` supports **6 registered built-in adapters** out of the box (exceeding the 2–5 provider target and extensible to arbitrary future providers without modifying `AgentOrchestrator`):
1. `firecrawl` (priority 10 — active, keyless or secret/BYOK)
2. `tavily` (priority 20 — opt-in, requires key)
3. `exa` (priority 30 — opt-in, requires key)
4. `custom_searxng` (priority 40 — opt-in, requires user HTTPS URL)
5. `wikimedia` (priority 50 — active fallback, keyless)
6. `duckduckgo_instant` (priority 60 — active fallback, keyless)

---

## 2. Live Verification — Firecrawl Search API v2 (2026-12-27)

Tested directly against official hosted endpoint `POST https://api.firecrawl.dev/v2/search`:

1. **Web Search (Keyless)**
   - Request: `{"query":"TypeScript","limit":2}`
   - Response: **HTTP/2 200**, `content-type: application/json; charset=utf-8`, `access-control-allow-origin: *`
   - Body shape: `{"success":true,"data":{"web":[{"url":"...","title":"...","description":"...","position":1}]},"id":"...","creditsUsed":2,"lane":"instant","maxCredits":null,"maxCreditsReached":false}`
2. **News Search (Keyless)**
   - Request: `{"query":"Bangladesh news","limit":2,"sources":["news"]}`
   - Response: **HTTP 200**
   - Body shape: `{"success":true,"data":{"news":[{"title":"...","url":"...","snippet":"...",...}]}}`

**Caveats observed & handled**:
- `description` and `snippet` fields may contain Markdown formatting, HTML entities, or stray tags → adapter strips Markdown/HTML, decodes entities, redacts secrets, enforces HTTPS-only URLs, and fences text inside `<UNTRUSTED_EXTERNAL_DATA>`.
- Keyless rate limits are enforced per caller IP; shared Cloudflare Worker egress IPs can be throttled under concurrent multi-user traffic. Production deployments should configure `FIRECRAWL_API_KEY` as a Worker Secret, and fallback to Wikimedia / DuckDuckGo remains active automatically.
- Keyless availability and free-tier quotas can change without notice — never assume Firecrawl is unlimited or permanently free.

---

## 3. External Knowledge Sources Evaluation (Non-APK Bundling)

No large datasets are downloaded or bundled into the Android APK or web bundle.

| Knowledge Source | API / Access | Cost & Auth | Rate Limits & Operational Limits | License / Attribution | Suitability for JARVIS |
|---|---|---|---|---|---|
| **Wikipedia / Wikimedia REST & Action API** | HTTPS JSON APIs | Free, no key | Polite rate limit; descriptive `User-Agent` recommended | CC BY-SA 4.0 (attribution required) | **Active** — Primary free encyclopedic, historical, scientific, and Bengali knowledge source. |
| **Wikidata Query Service** | SPARQL HTTPS endpoint (`query.wikidata.org/sparql`) | Free, no key | 60s query timeout, ~5 parallel queries/IP, descriptive `User-Agent` required | CC0 1.0 (public domain data) | **Recommended Future Adapter** — Excellent structured facts (birth dates, capitals, stats, entity links). Too heavy for default chat path unless cached. |
| **GDELT DOC API v2** | HTTPS JSON API (`api.gdeltproject.org/api/v2/doc/doc`) | Free, no key | 15-min update cadence, max 250 records/query, throttled (~1 req / 5s per IP) | Open data (cite GDELT) | **Candidate Future News Adapter** — Good global/multilingual news monitoring fallback, but strict per-IP throttling makes it unsuitable as the sole high-concurrency backend provider. |
| **GitHub Public REST API** | HTTPS JSON API (`api.github.com`) | Free tier | 60 req/hr unauth (Search: 10 req/min unauth); 5,000 req/hr with token | Per-repository license | **Candidate Future Tech-Docs Adapter** — Useful for checking open-source release notes/READMEs on explicit developer queries, not general web search. |
| **Common Crawl CDX API** | HTTPS index API (`index.commoncrawl.org`) | Free, no key | Heavy rate limiting (frequent `503 Slow Down`), raw WARC files are multi-TB | Common Crawl ToU; underlying web pages retain own copyright | **Not Recommended for Real-Time Chat** — Too slow and operationally complex for synchronous mobile queries; suitable only for offline batch research. |
| **Hugging Face Public Datasets** | HTTPS Hub / Datasets Server API | Free tier | Hub API & resolver rate limits; large downloads impractical on mobile | Per-dataset license (must verify individually) | **Not Recommended for Live Chat** — Useful only for curated offline reference tooling; never bundle in APK. |

# JARVIS Mobile — API and Provider Analysis

**Document Status:** Researched & Verified (December 2026 web verification via official/public summaries)  
**Policy Reminder:** Zero mandatory paid APIs, zero mandatory API keys for initial Agents, zero mandatory self-hosting, and **no unverified claims of permanent availability or commercial permission**.

---

## 1. Weather Provider — Open-Meteo

- **Official Docs:** `https://open-meteo.com/en/docs`
- **Geocoding Docs:** `https://open-meteo.com/en/docs/geocoding-api`

### Endpoints
| Purpose | Endpoint | API Key? | Hosting? |
| :--- | :--- | :--- | :--- |
| Current Weather & Forecast | `https://api.open-meteo.com/v1/forecast` | No (eligible free non-commercial use) | None |
| Location Geocoding | `https://geocoding-api.open-meteo.com/v1/search` | No (eligible free non-commercial use) | None |
| Commercial / Paid Endpoint | `https://customer-api.open-meteo.com/...` | Yes (`apikey` param) | None (hosted by Open-Meteo) |

### Verified Usage Limits & Restrictions `[VERIFIED via search_web]`
- **Free Tier Rate Limits (per IP / app, non-commercial only):**
  - `< 10,000` calls/day
  - `5,000` calls/hour
  - `600` calls/minute
  - Heavy queries (> 10 variables or > 2 weeks date range) can count fractionally as multiple calls.
- **Commercial-Use Restriction (CRITICAL FOR JARVIS):**
  - Free tier is strictly **non-commercial**: personal projects, non-profit apps **without ads or subscriptions**, home automation, public educational/academic use.
  - **Commercial use requires a paid plan** (or self-hosting the AGPLv3 open-source server). Commercial use explicitly includes apps with **display advertisements, paid subscriptions, or promotional business activities**.
  - `[LIMITATION / COMPLIANCE FLAG]` Because JARVIS Mobile already contains `src/components/ads/AdPlacementContainer.tsx` and an `"upgrade"` screen placeholder (`src/types/jarvis.ts:178`), **if ads or paid subscriptions are enabled in production**, JARVIS **must** upgrade to an Open-Meteo commercial plan (Standard ~1M calls/mo, Professional ~5M calls/mo, Enterprise 50M+ calls/mo; verify live EUR/USD pricing directly on `https://open-meteo.com/en/pricing` before purchase) OR switch to a commercially permissive provider.
- **Attribution Requirement (CC BY 4.0):**
  - Must display a visible text link next to rendered weather data: `Weather data by Open-Meteo.com` linking to `https://open-meteo.com/`.
- **Pricing Note:** Exact current dollar/euro pricing figures were not asserted here because plans should be checked live on `open-meteo.com/en/pricing` before purchasing.
- **CORS / Mobile WebView Compatibility:** `[ASSUMPTION — verify in Phase 7 device test]` Open-Meteo APIs are widely used directly from browser SPAs via standard `GET` HTTPS requests with no custom headers.
- **Reliability Assessment:** High for a free weather API, but no SLA on the free tier. Mitigate with `8000 ms` timeout, 1 retry, 15–60 min TTL cache, and stale-cache fallback.

### Geocoding Parameters Verified
- `name` (required): city or postal code (e.g. `Dhaka`, `Berlin, Germany`)
- `count` (optional, default `10`, max `100`)
- `format` (optional, `json` or `protobuf`)
- `language` (optional, default `en`)
- `countryCode` (optional ISO-3166-1 alpha-2)
- `apikey` (commercial plans only)

---

## 2. Web Search Alternatives — Honest Evaluation

**Key Finding `[VERIFIED]`:** There is **no** official, permanently reliable, unrestricted, commercial-safe, zero-API-key **general web search index API** for direct client-side mobile apps. Major search engines prohibit blind scraping and restrict API syndication.

| Alternative | API Key Required? | Self-Hosting Required? | Real General Web Search? | CORS / WebView Direct Suitability | Rate Limits / Reliability | Legal / ToS / Commercial Risk | Verdict |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Wikimedia API** (MediaWiki Action / REST API) | **No** | **No** | No (encyclopedic/Wikipedia/sister projects only) | **Good** (supports `origin=*` query param; requires descriptive `User-Agent` where configurable) | **Very High** uptime; enterprise Wikimedia infra; avoid aggressive bursts | **Low** — CC BY-SA attribution required; open public API | **RECOMMENDED** Phase 5 default keyless factual/encyclopedic adapter |
| **DuckDuckGo Instant Answer API** (`api.duckduckgo.com/?q=...&format=json`) | **No** | **No** | **No** — returns entity abstracts, definitions, `!bangs`, Wikipedia summaries; frequently returns empty `Results: []` for general queries | **Limited / Unreliable** — historically JSONP/flexible CORS, subject to sudden header changes & throttling | **Medium-Low** — no published SLA or rigid quota; automated bursts risk HTTP 202/throttling | Must retain branding; **no syndication** of organic web index; HTML scraping wrappers (`ddgs`) break frequently & violate typical ToS | **ACCEPTABLE (with caveats)** secondary keyless entity-summary adapter ONLY — never claim full web search |
| **Public SearXNG Instances** (`?q=...&format=json`) | **No** | **No** (third-party volunteers) | Yes (metasearch aggregation) | **Poor** — many disable JSON format and/or omit CORS headers | **Low-Medium** — frequent upstream Google/Bing CAPTCHAs, IP bans, sudden downtime | Privacy risk (instance operator can log queries); upstream scraping Terms risk | **DO NOT hardcode** public instances; allow **optional user-entered HTTPS URL** (disabled by default) |
| **Self-Hosted SearXNG** | **No** | **Yes** (Docker/Python) | Yes | Controlled by owner | High (subject to upstream IP limits) | Operator bears upstream ToS responsibility | **Violates no-mandatory-hosting constraint** — optional user BYO-instance only |
| **Openverse API** (`api.openverse.org/v1/images/`) | **No** (for low-volume anonymous) | **No** | Media only (CC images/audio) | Good | High | Openly licensed content; requires attribution | **Optional future** media-search Agent (not general web search) |
| **Marginalia Search** | Varies (heavy programmatic access needs coordination) | Optional | Partial (indie/text-heavy "old web" index, not live news) | Unverified for direct mobile WebView CORS | Moderate | Indie project; do not overload | **Watchlist / Unverified** for direct mobile client use |
| **Google / Bing HTML Scraping** | **No** | **No** | Yes | Blocked / CAPTCHA / CORS blocked | Very Low — breaks constantly | **High — violates ToS** | **REJECTED** |
| **Brave Search API** (comparison baseline) | **Yes** (requires **credit card** even for free credits) | **No** | **Yes** (independent web index) | Should be proxied or BYOK (never bundle shared key in APK!) | **High** — Search plan up to `50 req/s` | Official commercial API; **$5/mo free credit** (= 1,000 Search requests at `$5.00 / 1,000 req`), no rollover, prepaid after credit | **Best future OPTIONAL BYOK adapter** (not mandatory for Phase 5) |
| **Gemini Grounding / Provider-Native Search** | Uses user's existing AI provider key / Managed AI | **No** | Yes (via AI provider) | Uses existing `neuralController` | Tied to provider tier/billing | Paid/quota-limited per provider | **Future optional** provider-backed mode (keep separate from keyless Agent) |

---

## 3. Recommended Zero-Key Strategy for JARVIS Mobile

1. **Weather Agent (Phase 4):** Use **Open-Meteo** directly over HTTPS with mandatory CC BY 4.0 attribution and TTL caching. Track the commercial-use trigger (enabling ads or subscriptions requires upgrading to Open-Meteo's paid tier or switching providers).
2. **Web Search Agent (Phase 5):** Implement a **pluggable `SearchProviderAdapter` chain** rather than pretending one fragile endpoint solves everything:
   - **Enabled by default (zero key, zero hosting, legitimate APIs):**
     1. `WikimediaSearchAdapter` (encyclopedic facts, definitions, places, science, history — reliable & CC-licensed with attribution).
     2. `DuckDuckGoInstantAdapter` (quick entity abstracts & disambiguations — clearly surfaced as Instant Answer when available).
   - **Disabled by default (user opt-in):**
     3. `CustomSearxngAdapter` (user enters their own HTTPS instance URL; JARVIS warns that queries go to that server).
   - **Future optional BYOK (Phase 7+):**
     4. `BraveSearchAdapter` (user brings their own Brave Search API key stored encrypted in `SecureKeyStorePlugin`).
3. **Honest UX Messaging:** When a live news/current-events query returns no results from keyless Instant Answer/Wikimedia adapters, JARVIS must state clearly that **real-time general web search requires an optional search provider configuration** rather than silently fabricating or hallucinating links.

---

## 4. Local-Only Agents (Zero External APIs)

| Agent | External Dependency | Offline? | Key/License |
| :--- | :--- | :--- | :--- |
| Calculator (`local.calculator`) | None (pure TypeScript parser) | Yes | Project-owned code |
| Clock / Timer / Stopwatch (`local.clock`) | None (`Intl.DateTimeFormat`, `Date.now()`) | Yes | Standard JS/Android runtime |
| Unit Converter (`local.unit_converter`) | None (static SI factor tables) | Yes | Project-owned code |

---

## 5. Verification References

- Open-Meteo Docs: `https://open-meteo.com/en/docs`
- Open-Meteo Geocoding Docs: `https://open-meteo.com/en/docs/geocoding-api`
- Open-Meteo Terms / Pricing / License: `https://open-meteo.com/en/terms` · `https://open-meteo.com/en/pricing` · `https://open-meteo.com/en/license` (verified via live search summary on 2026-12-27; re-check live pricing prior to any commercial launch)
- SearXNG public instance reliability overview: `https://searx.space/`
- Openverse API: `https://api.openverse.org/v1/`
- Brave Search API pricing summary (verified via live search summary on 2026-12-27; re-check prior to implementing optional BYOK adapter)

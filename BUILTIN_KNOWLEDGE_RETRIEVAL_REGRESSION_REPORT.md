# Built-in Knowledge Retrieval Regression Report (`2026.12.28.2`)

## 1. Root Causes Fixed During Remediation

1. **Over-permissive fallback & weak body-match filtering** — previously allowed stopword-only everyday queries and single-word incidental body hits to inject unrelated reference chunks into LLM prompts.
2. **Bengali Unicode combining-mark bug (`\p{M}`)** — discovered by the regression test `"হ্যালো কেমন আছো"`. Normalization and tokenization used `/[\p{L}\p{N}]/u`, which stripped Bengali matras and viramas, turning:
   - `"হ্যালো কেমন আছো"` → `["হ", "য", "ল", "ক", "মন", "আছ"]` (falsely matching `রোবটিক্স(38)` and `iron(28)`)
   - `"বাংলাদেশের জনসংখ্যা কত"` → `["ব", "ল", "দ", "শ", "র", "জনস", "খ", "য", "কত"]`
   - `"কৃত্রিম বুদ্ধিমত্তা"` → `["ক", "ত", "র", "ম", "ব", "দ", "ধ", "মত", "ত"]`
   Fixing normalization, tokenization, and `CATEGORY_HINTS` word boundaries to `/[\p{L}\p{M}\p{N}]/u` preserves full Bengali words intact.
3. **Long-query incidental collisions** — `"What is Earth surface area and orbital period?"` matched `Periodic table` chunk 0 (`"periods"` + `"areas"`, 2/5 tokens, 0 title hits). Adding `minBodyMatches = tokens.length >= 4 ? Math.ceil(tokens.length * 0.5) : 2` eliminated `Periodic table` while keeping `Earth orbital_period: 365.256363004 days` (score `78`) and `Earth area: 510072000 km²` (score `66`).
4. **Historical fact gating** — `temporal_scope: "historical"` facts (such as Dhaka `country: Pakistan`, `1956-03-12` to `1971-03-26`) are excluded unless the query asks about history/past.

## 2. End-to-End `executeNeuralRequest()` Wire Probe Results

Mock-fetch captures verified the exact HTTP request body sent downstream in both **Managed AI** (`capabilities: { chat: true, reasoning: true }`, `maxInputChars: 12000`) and **Personal BYOK** (`groq` with active slot) modes using the exact fence marker `<UNTRUSTED_BUILTIN_KNOWLEDGE>`.

### Managed AI Mode

| Prompt | `<UNTRUSTED_BUILTIN_KNOWLEDGE>` | Request Bytes | Key Checks |
| --- | --- | ---: | --- |
| `"I want to go home now"` | `false` | 1,754 | Clean — zero injection |
| `"I had a bad day at work"` | `false` | 1,756 | Clean — zero injection |
| `"Good morning!"` | `false` | 1,746 | Clean — zero injection |
| `"হ্যালো কেমন আছো"` | `false` | 1,748 | Clean — zero injection |
| `"What is the population of Bangladesh?"` | `true` | 4,423 | `171466990`: **true**, `49537147`: **false**, `km²`: **true** |
| `"What is Earth surface area and orbital period?"` | `true` | 4,188 | `km²`: **true**, `days`: **true**, `Q712226`: **false**, `Q573`: **false**, `Periodic table`: **false** |
| `"What is the speed of light?"` | `true` | 3,831 | `299792458`: **true**, `220000`: **false** |
| `"Dhaka শহর এবং Pythagorean theorem কী?"` | `true` | 4,407 | `Pakistan`: **false** (historical gated), mixed EN/BN retrieved |

### Personal BYOK Mode

| Prompt | `<UNTRUSTED_BUILTIN_KNOWLEDGE>` | Request Bytes | Key Checks |
| --- | --- | ---: | --- |
| `"I want to go home now"` | `false` | 1,604 | Clean — zero injection |
| `"I had a bad day at work"` | `false` | 1,606 | Clean — zero injection |
| `"Good morning!"` | `false` | 1,596 | Clean — zero injection |
| `"হ্যালো কেমন আছো"` | `false` | 1,598 | Clean — zero injection |
| `"What is the population of Bangladesh?"` | `true` | 5,097 | `171466990`: **true**, `49537147`: **false**, `km²`: **true** |
| `"What is Earth surface area and orbital period?"` | `true` | 4,038 | `km²`: **true**, `days`: **true**, `Q712226`: **false**, `Q573`: **false**, `Periodic table`: **false** |
| `"What is the speed of light?"` | `true` | 3,681 | `299792458`: **true**, `220000`: **false** |
| `"Dhaka শহর এবং Pythagorean theorem কী?"` | `true` | 5,081 | `Pakistan`: **false** (historical gated), mixed EN/BN retrieved |

Note: Earlier Managed AI probe with `capabilities: { chat: true }` only failed on `"Dhaka শহর এবং Pythagorean theorem কী?"` because the request classifier correctly assigned `requiredCapability: "reasoning"` (keyword `theorem`). Adding `reasoning: true` to the mock pool resolved the test harness config.

## 3. Dynamic Token Budget Scaling

`resolveKnowledgeTokenBudget()` (from `/src/services/knowledge/builtin/contextBuilder.ts`):

| Configuration | Resolved Knowledge Token Budget |
| --- | ---: |
| Managed AI `maxInputChars: 4000` | **200** tokens |
| Managed AI `maxInputChars: 12000` | **600** tokens |
| Personal BYOK `modelContextWindowTokens: 8192` | **900** tokens (capped at `MAX_CONTEXT_TOKEN_BUDGET`) |
| Personal BYOK `modelContextWindowTokens: 128000` | **900** tokens (capped at `MAX_CONTEXT_TOKEN_BUDGET`) |

## 4. Regression Test Suite Results

- `node --import tsx --test --test-force-exit tests/builtinKnowledge.test.ts`: **8 / 8 passed** (0 failed).
- `node --import tsx --test --test-force-exit tests/*.test.ts`: **282 / 282 passed** across 49 suites (0 failed, 0 skipped, ~27.4s).

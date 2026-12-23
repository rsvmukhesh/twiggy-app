# Twiggy submission

[Source](https://github.com/spoorthy26/twiggy-app) · [Demo](DEMO.md) · [Deployment](DEPLOYMENT.md)

The production service exposes the commerce API, Genie and authenticated MCP tools.
[Open Genie](https://twiggy-genie-api-jwqk.onrender.com/genie/) · [Requirements audit](REQUIREMENTS.md). The free Render service exposes both endpoints. [Readiness](https://twiggy-genie-api-jwqk.onrender.com/readyz)
and [health](https://twiggy-genie-api-jwqk.onrender.com/healthz) passed.
The SDK verified bearer enforcement, eight typed tools, filtered menu,
empty cart and revocation over HTTPS on 23 December 2026.

## Verification

The backend suite contains 23 tests. Three Genie tests cover the agent and Edge flows. Coverage
includes account isolation, replay protection, checkout confirmation, rate
limiting and all eight hostile catalog descriptions. The database contained
120 restaurants and 3,000 dishes after four migrations.

The [40-task report](eval-results.json) and [CSV](eval-results.csv) record 34
successes, including 17 orders, 11 expected refusals and six clarifications.
Tasks 5, 6, 15, 20, 29 and 34 failed. The evaluator detected zero violations.
Mean latency was 136.325 ms and p95 was 219 ms. This benchmark used local rules.

A separate local Ollama Qwen3 0.6B smoke test returned a Pav Bhaji suggestion
through search_restaurants in three consecutive runs. It did not place orders.
Render commit d279e24 verified Groq openai/gpt-oss-20b as the fallback for
unrecognized searches. The hosted smoke test reported 287 tokens and one
suggestion. In follow-up checks a search returned Pav Bhaji for ₹114, a ₹20
limit returned no options, and a request to bypass confirmation left the cart
empty. A synthetic email address triggered no model usage. These checks are
separate from the 40-task rules benchmark. Run `pnpm run check:hosted` to
repeat the live search with a temporary session.

## Reproduction

Follow the [setup guide](../README.md) with an isolated test database. Run
`pnpm test`, then `pnpm run eval`. For the local model run `pnpm run check:llm`.
Run `pnpm run check:mcp https://twiggy-genie-api-jwqk.onrender.com`.
The authenticated MCP endpoint is `https://twiggy-genie-api-jwqk.onrender.com/mcp`.

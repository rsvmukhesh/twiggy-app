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

The latest GitHub Actions run passed all 40 supplied benchmark cases (100%),
with zero constraint violations and 2/2 supplemental checks. Mean latency was
70.825 ms and p95 was 125 ms. The benchmark used local rules with zero model tokens.
The Edge browser suite also passed 3/3 tests, including mobile registration and
login, profile updates, a complete order and confirmation flow, delivery tracking,
cancellation, cart edits and interrupted-stream recovery. The earlier checked-in
JSON/CSV report is retained as the 34/40 baseline; the latest detailed reports are
uploaded as artifacts by CI.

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

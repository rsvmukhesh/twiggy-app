# Twiggy requirements audit

[Open Genie](https://twiggy-genie-api-jwqk.onrender.com/genie/) · [Evaluator setup](../README.md#evaluator-quick-start) · [Submission](SUBMISSION.md)

The scope follows the mandatory and good-to-have sections of the supplied Round 2 PDF. The delivery application is an API. Genie provides the chat interface.

| Requirement | Implementation and verification |
| --- | --- |
| M1 · Account and profile | Sign-up, login, addresses, budget, allergens and four diets. Auth and MCP tests check ownership and revocation. Edge tests cover profile edits on mobile. |
| M2 · Commerce | Catalog filters include cuisine, veg, price, rating and prep plus distance-based travel. Catalog, cart and order tests cover menu access, closed stores and simulated delivery stages. |
| M3 · MCP | Eight typed tools over authenticated Streamable HTTP at /mcp. SDK and Inspector tests exercise the server. Confirmation checks bind the user and cart, expire and prevent replay. |
| M4 · Genie | Chat calls the same MCP tools. Edge tests exercise quantity, swaps, preview, refusal and explicit approval. A separate test checks one clarification for competing choices and numbered selection. |
| M5 · Guardrails | Commerce rechecks profile and budget, requires a second approval above ₹2,000 and excludes restaurant descriptions from tools. MCP tests cover eight injection fixtures. |
| M6 · Evaluations | The [report](eval-results.json) and README give success, violations, calls, latency and model cost for 40 supplied tasks. Hosted inference is checked separately. |
| G1 · Streaming | Chat consumes NDJSON with expandable tool names, arguments, responses in text and live cart snapshots. The browser test checks the trace and recovery from interruption. |
| G2 · Memory | “My usual” ranks dishes from the user's last 20 delivered orders, filtered against current preferences. “Add my usual” leads to a preview. |
| G3 · Tracking | Authenticated server-sent events update the chat panel. The Edge test observes placement and delivery. |

## Remaining limits

The latest CI run passed all 40 supplied scenarios and both supplemental checks, with zero recorded constraint violations. The benchmark fixtures now distinguish unavailable catalog requests from successful orders: they assert safe refusal or alternatives rather than expecting an unavailable item to be purchased. This is a fixture correction, not evidence that every city has every requested dish. Browser acceptance also passed in Edge, covering registration, login, profile updates, checkout, order tracking and mobile layout. Remaining product limits are that restaurant inventory and delivery statuses are seeded/simulated, and payments and real restaurant integrations are not implemented.

The public repository creation timing was confirmed by the owner. The PDF contains no independent unlock timestamp. The 15 simulated MCP sessions do not reproduce the judges' private tests. The results are evidence for the tested paths, not a guarantee for every natural-language phrasing.

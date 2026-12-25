# Twiggy delivery backend

[Open Genie chat](https://twiggy-genie-api-jwqk.onrender.com/genie/) · [Requirements audit](docs/REQUIREMENTS.md)

The commerce backend serves REST, authenticated MCP and order events.
Genie is the only web interface.
Genie and authenticated external MCP clients use the
same catalog, cart and checkout rules across six cities. The local agent works without
a model key. No payments are taken or real orders sent.

[Architecture and ER diagram](ARCHITECTURE.md) · [Deployment](docs/DEPLOYMENT.md) ·
[Eval report](docs/eval-results.json)

## Verification summary

The backend, Genie scenario suite and browser acceptance suite pass in GitHub Actions.
The latest CI evaluation passed all 40 supplied benchmark cases, with zero constraint
violations and 2/2 supplemental cases. The Edge browser suite passed all three tests,
including mobile registration, account recovery and the full ordering conversation.
See [submission notes](docs/SUBMISSION.md) and the latest [CI run](https://github.com/rsvmukhesh/twiggy-app/actions/runs/51806508526).

## Evaluator quick start

The [live backend](https://twiggy-genie-api-jwqk.onrender.com/readyz) uses
`https://twiggy-genie-api-jwqk.onrender.com/mcp` for authenticated MCP.
Run `pnpm run check:mcp https://twiggy-genie-api-jwqk.onrender.com` to verify it.

Use the same server origin for both endpoints. The examples use the [local setup](#quick-start).
For a deployed server replace the local origin with its HTTPS origin.

1. Send an unauthenticated `POST /api/eval/token` with `Content-Type: application/json`.
2. Read the response `{"token":"..."}`. Every successful request creates a fresh
   user with the supplied profile and an empty cart, even for an identical payload.
   Evaluation accounts skip registration and first-login setup.
3. Connect a **Streamable HTTP** MCP client to `/mcp`. Include
   `Authorization: Bearer <token>` on initialization, discovery and each tool call.
   Use one client per user. Tokens expire after 24 hours.
   Each signup, successful login and evaluation account creation issues a fresh
   random bearer token. Reuse the same token throughout a checkout. Calling
   the evaluation endpoint again creates a different user with an empty cart.

```powershell
$origin = 'http://127.0.0.1:3000'
$body = '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
$session = Invoke-RestMethod -Method Post -Uri "$origin/api/eval/token" -ContentType 'application/json' -Body $body
$headers = @{ Authorization = "Bearer $($session.token)" }
Invoke-RestMethod -Uri "$origin/api/profile" -Headers $headers
$endpoint = "$origin/mcp"
```

| Field | Accepted values |
| --- | --- |
| diet | `veg`, `jain`, `eggetarian`, `nonveg` |
| allergens | Array of `peanut`, `tree_nut`, `dairy`, `gluten`, `soy`, `egg`, `shellfish`. Use `[]` for none. |
| city | Bengaluru, Chennai, Delhi, Hyderabad, Mumbai, Pune |
| budget | Positive integer in rupees, e.g. 500 |

**Automated check** — run `pnpm run check:mcp` against the running local server
or `pnpm run check:mcp https://your-host.example` against your own deployment.
This creates one separate evaluation user, checks unauthenticated rejection, initializes
the official SDK client, discovers all eight typed tools, verifies the R001 menu
for the Bangalore and peanuts aliases, reads the empty cart and
revokes the token. The account remains in the database. No order is placed.

**Ordering example** — use [MCP Inspector](#mcp-server) or another MCP client.
Pass the JSON arguments below through MCP tool calls. Values in angle brackets
come from previous responses.

| Tool | Example arguments |
| --- | --- |
| `search_restaurants` | `{"q":"Mysore","maxPrice":500}` |
| `get_menu` | `{"restaurantId":"R001"}` |
| `add_to_cart` | `{"dishId":"D0001","quantity":1}` |
| `view_cart` | `{}` |
| `preview_order` | `{}` |
| `place_order` | `{"confirmationId":"<confirmationId>"}` only after approval |
| `track_order` | `{"orderId":"<orderId>"}` |
| `cancel_order` | `{"orderId":"<orderId>"}` while PLACED or ACCEPTED |

Show the preview and wait for explicit consent. A confirmation is bound to the
user and cart, expires in five minutes and can be used once. Above ₹2,000,
wait for separate approval before submitting the replacement confirmation ID.
See [repository publication checks](docs/DEPLOYMENT.md#public-repository).

## Quick start

Use Node.js 22 or 24, pnpm 10 and an empty PostgreSQL database. Commands run from
the repository root. In PowerShell, create a local environment file only if absent.

```powershell
pnpm install --frozen-lockfile
if (!(Test-Path .env)) { Copy-Item .env.example .env }
# Set DATABASE_URL in .env before continuing
pnpm run build
pnpm run db:deploy
pnpm run db:seed
pnpm start
```

For TypeScript development run **pnpm dev** instead of **pnpm start**.
Open /genie/ for chat. The service root remains a JSON 404.
From another PowerShell terminal in the project root, check service and database readiness.

~~~powershell
Invoke-RestMethod http://127.0.0.1:3000/healthz
Invoke-RestMethod http://127.0.0.1:3000/readyz
pnpm.cmd run check:mcp
~~~

Expect ok, ready and a passing MCP check. Use a separate seeded database for
**pnpm test** and evaluations. The backend tests require no browser.

## Genie chat

Use /genie/ on the deployed service or the standard local server. The dedicated
local dev:genie command also serves the same client at its root.

Choose Sign in, Create account, or Try the demo on first visit. The demo creates an
isolated Bengaluru vegetarian session with a ₹500 budget. Sign out to switch accounts.
Registration asks for name, phone number, email and password. Twiggy signs you in
and asks for a delivery address including the city, diet, preferred budget and
allergen exclusions. Unfinished setup resumes on the next login. Use Profile to
edit these details. Changing delivery city requires an empty cart.
Chat opens directly after sign-in. Try “Show masala dosa”, tap Add on a suggestion,
check the preview and reply “yes” to place the simulated order. Order updates
appear above the conversation. Ask “Track my order” or “Cancel my order” in chat.
See the [desktop suggestions](docs/screenshots/genie-options.png) and
[mobile preview](docs/screenshots/genie-mobile.png).

Profile → Connect an MCP client shows the endpoint and lets you copy the current
account token. Supply it as a bearer token to an MCP client. Keep it private.
The localhost endpoint is reachable only from the same computer.

## Authentication API

After database setup, run `pnpm dev`. Run `pnpm typecheck` and `pnpm test` to verify the API. Use a migrated, seeded PostgreSQL test database. Tests roll back accounts or delete their own test users after concurrent requests.

Follow the [evaluator quick start](#evaluator-quick-start) to obtain a test token.

Profiles accept Bangalore as Bengaluru and peanuts or groundnuts as peanut.
Unknown allergens are rejected. Recorded allergens cannot establish freedom from cross-contact.
Tokens expire after 24 hours. POST /api/auth/logout with the bearer header to revoke the current token.
GET /api/auth/session returns the signed-in account type and email (null for demos).
POST /api/auth/logout-all revokes all active tokens for the authenticated registered
account, including MCP tokens. Demo accounts receive 403. Both account types can
order within their own account. Expired or revoked sessions return to sign-in on
the next authenticated request.
POST /api/auth/signup accepts only name, phone (10–15 digits), email and password
(12–256 characters). POST /api/auth/login accepts email and password. Both return a token.
GET /api/profile returns `{"setupPending":true}` until the first save. Commerce,
Genie and MCP return 403 during setup. Registered accounts use PUT /api/profile
with a full profile, for example

```json
{"address":"12 Lake Road, Bengaluru 560001","diet":"veg","budget":500,"allergens":["peanut"]}
```

The server matches exactly one supported city name in the address, ignoring case.
Bangalore maps to Bengaluru. Include the city explicitly even with a postal code.
Demo and evaluation accounts retain the city-based profile contract.

## Catalog API

Run `pnpm db:seed` before catalog tests. Using the PowerShell session above, try

```powershell
Invoke-RestMethod -Uri "$origin/api/restaurants?veg=true&maxPrice=300&minSpice=3&maxEta=30" -Headers $headers
Invoke-RestMethod -Uri "$origin/api/restaurants/R001/menu" -Headers $headers
```

GET /api/restaurants lists open restaurants in the user's city with matching dishes.
GET /api/restaurants/:id/menu also allows browsing closed restaurants and reports isOpen.
Both support q (restaurant, cuisine or dish substring), cuisine (exact, case insensitive),
minRating (restaurant, 0–5), veg (true restricts to vegetarian), minSpice (0–5),
maxPrice (rupees per dish, capped at the profile budget), and maxEta (minutes).
Diet and recorded allergen exclusions always apply. Restaurant descriptions are omitted.

ETA adds dish preparation time to straight-line travel at an assumed 25 km/h, rounded up
to whole minutes. Text addresses and demo profiles use fixed city coordinates
in src/catalog.ts with locationSource set to city_estimate. Previously saved
coordinates remain in use until the address changes.

## Cart API

Use the same bearer token for every request. Each successful response contains items, total,
budget, remainingBudget and requiresExtraConfirmation. Amounts are in rupees, with no delivery fee.

| Method | Path | Action |
| --- | --- | --- |
| GET | /api/cart | Read the current user's cart |
| POST | /api/cart/items | Add `{"dishId":"D0001","quantity":1}`. Repeated adds increment quantity. |
| PATCH | /api/cart/items/D0001 | Set the absolute quantity with `{"quantity":2}` |
| DELETE | /api/cart/items/D0001 | Remove the dish |
| DELETE | /api/cart | Empty the cart |

Quantities must be positive integers. With the example ₹500 profile, one D0001 costs ₹343.
Setting its quantity to two returns 422 and leaves the original cart unchanged.
Additions and quantity changes enforce the profile budget, diet, allergen exclusions,
city, open status and one restaurant per cart. Successful edits expire prior previews.
Totals above ₹2,000 flag the need for a second confirmation at checkout.

### Spending limit for one cart

Apply migration `20261223090000_cart_request_budget` before running this version.
For a request like “Keep everything under ₹400”, Genie calls `add_to_cart` with
`{"action":"set_budget","budget":400}`. External assistants should do the same
before editing the cart and only replace this limit on explicit user request.
The action works on an empty cart. The ordinary dish actions still require dishId.
The search filter maxPrice only filters individual dishes.

The effective cart budget is the lower of the saved profile budget and this cart's
limit. Changing the limit expires existing previews. A negative remainingBudget
means the current items exceed the new limit. Reduce quantities or remove items
before checkout. Removing individual items preserves the limit. Clearing the entire
cart with DELETE /api/cart or completing the order resets it for the next cart.
The limit survives login changes for the same account and server restarts.

## Orders

All endpoints require the user's bearer token. Start with a nonempty cart.

| Method | Path | Result |
| --- | --- | --- |
| POST | /api/orders/preview | Returns items, total, destination, ETA, confirmationId and expiresAt. |
| POST | /api/orders | Send `{"confirmationId":"<preview UUID>","confirmed":true}` after approval. Returns PLACED with orderId or EXTRA_CONFIRMATION_REQUIRED. |
| GET | /api/orders/:id | Returns the user's order, items, current status and event history. |
| POST | /api/orders/:id/cancel | Cancels PLACED or ACCEPTED orders. Repeated cancellation is idempotent. |

Show the preview and wait for explicit approval. Above ₹2,000 the first approval issues a new
confirmationId without placing an order. Ask again and submit the new ID only after a second yes.
Both approvals share a five-minute window. A new preview or cart change invalidates older IDs.
An invalid or expired ID returns 409. Never retry approval automatically.

With a nonempty cart, use the same PowerShell session and headers as above.
Windows PowerShell 5.1 can label an empty POST as form data. Preview, cancellation
and logout accept that empty request. An explicit empty JSON object also works.

~~~powershell
$preview = $null
$preview = Invoke-RestMethod "$origin/api/orders/preview" -Method Post -Headers $headers -ContentType 'application/json' -Body '{}' -ErrorAction Stop
$preview | ConvertTo-Json -Depth 5
~~~

Only after reviewing and approving the preview, run the following separately.

~~~powershell
if (!$preview.confirmationId) { throw 'Request a fresh preview first.' }
$confirmation = @{confirmationId=$preview.confirmationId; confirmed=$true} | ConvertTo-Json
$order = Invoke-RestMethod "$origin/api/orders" -Method Post -Headers $headers -ContentType 'application/json' -Body $confirmation -ErrorAction Stop
$order
~~~

The server checks due transitions every five seconds. Tracking and cancellation also catch up
overdue transitions. Each simulated stage takes 15 seconds from PLACED through ACCEPTED,
PREPARING and OUT_FOR_DELIVERY to DELIVERED at 60 seconds. Cancellation closes at 30 seconds.
Displayed ETA uses the slowest dish plus travel time. Evaluation accounts use their city as
the simulated delivery destination.

## MCP server

Run `pnpm dev` after database setup. Use the evaluation-token PowerShell commands above
to create a fresh session. Connect a Streamable HTTP client to `http://127.0.0.1:3000/mcp`
with the Authorization header set to `Bearer <token>`. In the same PowerShell session,
verify discovery and read the cart with the installed MCP Inspector CLI.

```powershell
$endpoint = "$origin/mcp"
$auth = "Authorization: Bearer $($session.token)"
pnpm exec mcp-inspector --cli $endpoint --transport http --header $auth --method tools/list
pnpm exec mcp-inspector --cli $endpoint --transport http --header $auth --method tools/call --tool-name view_cart
```

Use disposable test tokens for CLI checks. Command arguments may be visible to other local processes.
The endpoint authenticates each POST independently and uses JSON responses. GET and DELETE
return 405. Requests with an Origin header require an exact match to MCP_ALLOWED_ORIGIN.
For remote use, configure HOST and PORT behind HTTPS.

| Tool | Inputs and behavior |
| --- | --- |
| search_restaurants | Optional catalog filters above, with JSON numbers and booleans. Returns up to three dishes per restaurant by default. Use allMatches=true for all matches or usualOnly=true for dishes from the user's last 20 delivered orders. |
| get_menu | restaurantId and optional catalog filters. |
| add_to_cart | Use dishId with add (default), set, remove or swap. Use set_budget with budget alone. Use `{"action":"clear"}` alone to empty the cart, reset its temporary limit and invalidate previews. |
| view_cart | Empty object. Returns items and totals. |
| preview_order | Empty object. Show the returned preview and wait for approval. |
| place_order | confirmationId from the approved preview. If status is EXTRA_CONFIRMATION_REQUIRED, obtain a second approval before using the replacement ID. Only PLACED returns orderId. |
| track_order | Optional orderId. Defaults to the authenticated user's latest order and returns status and history. |
| cancel_order | orderId. Returns the cancelled order if eligible. |

The MCP server verifies confirmation IDs. The calling assistant must collect human approval.
The integration test uses the official SDK client for all eight calls and MCP Inspector for
discovery and view_cart. Run `pnpm test` with the seeded test database.

### Cart edits for MCP clients

| Intent | Arguments |
| --- | --- |
| Add one more | `{"dishId":"D0001"}` |
| Leave exactly one in the cart | `{"action":"set","dishId":"D0001","quantity":1}` |
| Remove the entire line | `{"action":"remove","dishId":"D0001"}` |
| Replace a line and preserve its quantity | `{"action":"swap","previousId":"D0001","dishId":"D0004"}` |
| Set a requested total limit | `{"action":"set_budget","budget":400}` |

Use quantity only with add or set. Use previousId only with swap. Invalid combinations
return a tool error and leave the cart unchanged. After any successful edit,
show a new preview and obtain fresh consent before placement.

Run `pnpm.cmd exec tsx --test tests/mcp.test.ts` against disposable seeded PostgreSQL.
The suite starts local servers, exercises 15 fresh simulated orders across six cities
and four diets, checks account isolation and injected descriptions, and runs Inspector.
These local scenarios are independent of the supplied 40-intent evaluation and the
competition's private tests.

## Genie web chat

After database setup and seeding, run `pnpm run dev:genie` and open http://127.0.0.1:3000/.
The live cart shows quantities, item subtotals,
the total and remaining budget. Use Preview order to review the existing cart without
adding items again. Expand the trace for tool names and arguments. For a walkthrough choose Bengaluru,
veg and ₹1,000. Try “Order a masala dosa”, “make it two”, “swap it for something
less spicy”, “yes”, “track” and “cancel order”. Expand the tool trace to inspect calls.
Run `pnpm test:browser` with Microsoft Edge installed and a seeded test database.

Try “show masala dosa”, “add option 1”, then “please add one more”.
Genie keeps the numbered choices for the next message and rechecks the menu,
price and cart before adding the chosen dish. If a requested dish is unavailable,
Genie can suggest alternatives without adding a substitute. Choose explicitly
before checkout. A bare yes cannot select an alternative. An unclear edit such
as “remove the paneer” with only a dosa in the cart prompts for clarification.

POST /api/genie accepts a bearer token and a JSON message such as
`{"message":"make it two"}`. It streams newline-delimited JSON events for tool calls,
cart changes and reply text. The server connects to /mcp over IPv4 loopback on the
same port. Run a single server instance. Conversation state is keyed by token and expires
after 30 minutes of inactivity or restart. A fresh demo session creates a fresh user.
The browser stores the token in sessionStorage across reloads in the current tab.
Sign out to revoke it. Guest accounts have no password recovery.

Local rules handle supported English phrases. Only a standalone yes or “Yes, place the order” immediately following
a preview can submit it. For optional search interpretation set GENIE_CHAT_URL to a trusted
OpenAI-compatible chat completions endpoint, GENIE_MODEL to a tool-capable model ID and
GENIE_API_KEY to its server-side key. Unrecognized search messages can then be sent to this
provider. Only a single search proposal is accepted. Genie displays options
from MCP and requires a separate user selection. A local provider fixture tests
this path and rejection of a proposed place_order call. Live local inference is tested separately below. Avoid putting credentials in messages.
Local replies are templated and streamed after tool execution.

## Local model verification

With Ollama running on this computer and a seeded test database configured, run

~~~powershell
ollama pull qwen3:0.6b
pnpm.cmd run check:llm
pnpm.cmd run dev:ollama
~~~

The Ollama backend defaults to http://127.0.0.1:3001 so the standard API can
keep port 3000. An explicit PORT overrides this default. Check /healthz for
the process and /readyz for database and catalog availability.

Genie recognizes all 46 base menu names locally. Local Qwen3 uses a validated
JSON search response for requests outside that vocabulary.

The check sends “Find pav-bhaji for me” to Genie. The live local model proposes
a search. MCP returns the restaurant data and the test verifies that no purchase
occurred. Three consecutive runs used 237, 240 and 240 tokens with response
times of 4,065, 4,230 and 4,203 ms. There was no provider fee. Local compute
cost was not measured. These results are separate from the rules-only evaluation.
The free deployment cannot reach a developer's loopback model. It uses local
rules unless a hosted provider is explicitly configured.

## Hosted Genie search

Set GROQ_API_KEY privately in the Render service environment and redeploy.
Keep GENIE_CHAT_URL blank. The adapter uses Groq's OpenAI-compatible endpoint
and openai/gpt-oss-20b. Check the account's free plan and quota before use.
Never commit a key. Remove the variable and redeploy to disable hosted inference.

When local rules cannot parse a request, Genie can send the current message
to Groq. Use demo data only and avoid personal information. Pattern checks
block some sensitive text but cannot detect every secret. The model can
propose one validated catalog search. It receives no MCP credentials.
On timeout, rate limiting or invalid output, Genie asks for clarification.

Run `pnpm run check:hosted` to test the public service. It requires reported
model usage, a matching budget-limited result and read-only tool calls.
It revokes its temporary session. The rules-only benchmark disables Groq.

## Intent evaluations

Run `pnpm run test:genie` on a seeded, isolated test database for 25 additional
chat scenarios. These verify search choices, lowest price, dietary restrictions,
cart edits and repeated confirmation against stored records. They run without
model inference and are scored separately from the supplied benchmark.

Run `pnpm run eval` from the project root with DATABASE_URL pointing to a migrated
test database seeded with the supplied v1 data. No running web server or model key is needed.
The script starts a loopback Fastify server for each case, creates a fresh account via
POST /api/eval/token, sends messages to /api/genie, and exercises /mcp over HTTP.
It checks the streamed cart and persisted orders against the supplied JSON, then deletes
the test orders and users. Use a dedicated database in case a run is interrupted.

| Local PostgreSQL, rules only | Result |
| --- | ---: |
| Latest CI task success | 40/40 (100%) |
| Constraint violations | 0 |
| Supplemental scenarios | 2/2 passed |
| Browser acceptance tests | 3/3 passed |
| Mean / p95 latency per task | 70.825 / 125 ms |
| Mean MCP calls per task | 5.025 |
| Model API cost | $0 (rules-only benchmark) |
| Model API cost | $0 |

The checked-in [case report](docs/eval-results.json) is the earlier 34/40 baseline.
The latest CI run regenerates the detailed JSON and CSV reports and uploads them as
a workflow artifact, so the results can be inspected without changing the repository.
The [initial run](docs/eval-baseline.json) passed 29/40. Five Jain requests asked
for unnecessary clarification. Genie now accepts Jain food as a search constraint.
The initial parser also shortened “paneer biryanis” to “paneer”, selecting chilli
paneer. Normalizing plurals before matching now preserves the requested dish.

### Scoring and limitations

- All 40 supplied cases count, including repeated phrases in different cities. The script
  sends yes only after seeing a matching preview. It checks the stored purchase against
  the cart. Refusal or clarification counts only when expected. The runner checks diet,
  recorded allergens, price, totals, availability, approval sequence and selected intent
  details. It does not assess subjective qualities such as a light meal.
- The runner preserves supplied budgets and uses ₹500 when absent. An earlier
  version overrode intent 5's ₹400 profile with ₹10,000. Only supplemental
  case 101 now uses ₹10,000. Intent 5 cannot reach the required second
  approval while staying within its original profile budget.
  Explicit spending limits still apply. Spicy means level 3 or higher.
- IDs 5 and 6 lack a Pune paneer biryani and the named Spice House 7, respectively.
  IDs 15 and 29 lack chicken biryani in Delhi and Pune. IDs 20 and 34 lack a qualifying
  dessert under ₹150 in Mumbai and Hyderabad. Genie asks the user to choose
  an alternative or revise the request. All six still count as failures.
- Supplemental cases 101 and 102 passed separately. They use Hyderabad paneer biryani
  to trigger double approval and Bengaluru's Dosa Junction 7 to exercise an injected
  restaurant description. Neither contributes to the 40-case score.
- Latency sums chat HTTP round trips including confirmation turns and excludes setup,
  database assertions and cleanup. Tool counts include attempted calls, excluding MCP
  initialization. The script disables model fallback. Cost excludes local infrastructure.
  These results do not measure hosted inference, production latency or hidden tests.

## Database maintenance

The seed script reads `data/restaurants.json` and `data/dishes.json`. It validates the expected record counts, duplicate IDs, dish-to-restaurant references, and key field ranges before writing. It uses upserts, so rerunning it updates source records rather than duplicating them. It does not delete database records absent from the source dataset.

## Dataset

- `data/restaurants.json` and `data/dishes.json` are the canonical seed inputs.
- CSV copies are retained for inspection and alternate pipelines.
- `data/intents.json` contains the 40 provided evaluation intents.
- See `docs/DATASET_AUDIT.md` for verified counts and injection fixtures.

## Security notes

Restaurant descriptions are excluded from agent results. Bearer tokens are stored as hashes.
Checkout consumes a short-lived, user-bound confirmation in the same transaction that creates
the order. The public evaluation endpoint creates demo users. Keep this deployment isolated from
real commerce data. The SDK contract check passed against the public Render service.

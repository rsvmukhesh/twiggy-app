# Twiggy — Build, Implementation and Deployment Walkthrough

> A practical end-to-end guide to how Twiggy was built, hardened, tested, configured and deployed. This document is intended to help reviewers and presenters understand the project and explain the engineering decisions behind it.

## 1. Live application and source code

- **Live application:** [Twiggy Genie](https://twiggy-app.onrender.com/genie/)
- **Live service root:** [twiggy-app.onrender.com](https://twiggy-app.onrender.com/)  
  The root path currently returns a JSON 404 because the application exposes its user interface at `/genie/`; this is expected.
- **Health endpoint:** [`/healthz`](https://twiggy-app.onrender.com/healthz)
- **Readiness endpoint:** [`/readyz`](https://twiggy-app.onrender.com/readyz)
- **Authenticated MCP endpoint:** `https://twiggy-app.onrender.com/mcp`
- **GitHub repository:** [rsvmukhesh/twiggy-app](https://github.com/rsvmukhesh/twiggy-app)
- **Implementation branch:** `work/product-hardening`
- **Pull request:** [PR #1 — product hardening](https://github.com/rsvmukhesh/twiggy-app/pull/1)

The deployed application is a demonstration and simulation. It does not take payments or send real orders to restaurants or delivery providers.

## 2. What we set out to build

Twiggy is a restaurant discovery and food-ordering demonstration with a conversational interface called **Genie**. It combines:

1. A Node.js and TypeScript commerce backend.
2. A PostgreSQL catalogue and user/order data store.
3. A browser-based chat interface.
4. An authenticated Model Context Protocol (MCP) server exposing typed commerce tools.
5. A guarded cart and checkout flow with explicit confirmation.
6. Automated tests and intent-based evaluations.

Genie and external MCP clients use the same catalogue, cart and checkout rules. The local rules-based assistant works without a model API key. An optional hosted model integration can help interpret unrecognized search requests, but it is not allowed to directly place orders.

## 3. Application architecture

At a high level, the request flow is:

```text
User
 |
 v
Genie web interface (/genie/)
 |
 v
Genie message API (/api/genie) -----> optional search interpretation provider
 |
 v
Authenticated MCP tools (/mcp)
 |
 v
Commerce and validation rules
 |
 +---- Restaurant and dish catalogue
 +---- User profile and preferences
 +---- Cart and spending limit
 +---- Order preview and confirmation
 |
 v
PostgreSQL database (Neon)
```

The REST API and MCP tools share the same underlying application rules and database. Authentication is token-based. MCP requests require a bearer token, and each account can access only its own profile, cart and orders.

### Main technology choices

| Layer | Technology | Purpose |
| --- | --- | --- |
| Runtime | Node.js 22 | Runs the application |
| Language | TypeScript | Typed backend implementation |
| API | Fastify 5 | REST endpoints and streaming handler |
| Database | PostgreSQL on Neon | Persistent application data |
| ORM | Prisma 6 | Schema, migrations and database access |
| Package manager | pnpm 10 | Reproducible dependency installation |
| Agent integration | MCP SDK | Typed tools over Streamable HTTP |
| Web interface | HTML, CSS and JavaScript | Genie chat experience |
| Automated checks | Node test runner, Playwright Core, GitHub Actions | Backend, browser and CI verification |
| Hosting | Render | Public Node web service |

## 4. Core product capabilities

### Accounts and profiles

Users can register, sign in, use a demo session, and configure a delivery profile. The profile includes a supported city, diet, budget and allergen exclusions. Authentication tokens are revocable and expire after 24 hours.

### Restaurant and menu discovery

The catalogue supports six cities: Bengaluru, Chennai, Delhi, Hyderabad, Mumbai and Pune. Search and filtering include restaurant or dish text, cuisine, rating, vegetarian options, spice level, price and estimated preparation/travel time.

### Cart and budget controls

Users can add, set, remove or swap dishes. The backend validates the user's diet, allergen exclusions, city, restaurant availability and spending limit. A cart can have a temporary spending limit that cannot exceed the saved profile budget.

### Order preview and confirmation

Checkout is deliberately confirmation-based:

1. The user requests an order preview.
2. Twiggy returns the cart, total, destination, estimated time and a short-lived confirmation ID.
3. The user reviews the preview and explicitly approves it.
4. The server validates the confirmation against the user and cart before creating the simulated order.
5. For totals above ₹2,000, a second explicit approval is required.

Confirmation IDs expire and cannot be replayed. A cart change invalidates an earlier preview.

### MCP integration

The authenticated MCP server exposes eight typed tools:

- `search_restaurants`
- `get_menu`
- `add_to_cart`
- `view_cart`
- `preview_order`
- `place_order`
- `track_order`
- `cancel_order`

This allows an MCP-compatible client to use the same commerce operations as Genie without bypassing authentication, budget checks or order confirmation.

### Order lifecycle

Order progression is simulated. The application supports placement, acceptance, preparation, delivery and cancellation rules. Restaurant inventory, delivery status and order fulfilment are not connected to live providers.

## 5. Data model and database preparation

PostgreSQL is hosted by Neon. Prisma defines the database schema and manages versioned migrations.

The database setup was performed in this order:

1. Created/selected the Neon project and its `production` branch.
2. Selected the `neondb` database and `neondb_owner` role.
3. Enabled Neon's connection pooling and copied the pooled connection string.
4. Stored the connection string as a GitHub repository Actions secret named `DATABASE_URL`. The same secret was added privately to Render for runtime access. Credentials are intentionally not recorded in this document.
5. Ran the Prisma migrations through a manually triggered GitHub Actions workflow.
6. Generated the Prisma Client in the workflow before running the seed script.
7. Seeded the catalogue from the repository's canonical JSON data files.

### Verified database result

The successful seed output reported:

| Item | Verified count |
| --- | ---: |
| Restaurants | 120 |
| Dishes | 3,000 |
| Prisma migrations applied | 4 |

The seed script validates the source dataset and uses upserts. Re-running it updates matching source records rather than blindly inserting duplicates; it does not delete records that are absent from the source files.

## 6. Build and implementation workflow

The project was developed and refined in the repository, with work isolated on the `work/product-hardening` branch rather than directly changing the main product branch.

The build and verification process was:

1. **Inspect the application and requirements.** Review the existing API, Genie interface, database schema, seed data, scripts and submission requirements.
2. **Implement the core commerce flow.** Keep restaurant discovery, menu access, profiles, carts, checkout and order operations behind shared backend rules.
3. **Add the Genie conversational interface.** Connect chat messages to validated MCP tool operations and show the user the current cart and order state.
4. **Add authentication and checkout safeguards.** Enforce user isolation, bearer-token checks, spending limits, explicit approval, expiry and replay protection.
5. **Harden the API and browser surface.** Add response security headers and tighten the Genie page's Content Security Policy.
6. **Improve browser behaviour.** Fix the mobile resize behaviour so the chat feed continues following the latest message when appropriate.
7. **Add automated coverage.** Run backend tests, Genie scenario tests, browser acceptance tests and the supplied intent evaluation in CI.
8. **Review the results and update documentation.** Preserve the baseline report and publish the latest CI evaluation artefacts.

### Local development commands

For a developer with a compatible Node.js environment, the usual setup from the repository root is:

```bash
pnpm install --frozen-lockfile
# Configure DATABASE_URL in a local .env file
pnpm run build
pnpm run db:deploy
pnpm run db:seed
pnpm start
```

Open `http://localhost:3000/genie/` to use the chat interface. The service root `/` is not the Genie page and returns a JSON 404.

Useful checks include:

```bash
pnpm test
pnpm run test:genie
pnpm run test:browser
pnpm run eval
pnpm run check:mcp
```

Use an isolated test database for tests and evaluations that write data.

## 7. Automated testing and evaluation

GitHub Actions runs the backend verification workflow. The verification pipeline installs dependencies, builds and type-checks the project, applies migrations to a disposable PostgreSQL service, seeds test data, runs backend and Genie tests, installs Microsoft Edge for browser tests, runs the evaluation and uploads its JSON/CSV reports.

The latest full verification recorded during this work passed:

| Check | Result |
| --- | ---: |
| Supplied benchmark scenarios | 40/40 passed |
| Constraint violations | 0 |
| Supplemental scenarios | 2/2 passed |
| Edge browser acceptance tests | 3/3 passed |
| Mean latency per task | 70.825 ms |
| p95 latency per task | 125 ms |
| Mean MCP calls per task | 5.025 |
| Model API cost for rules-only benchmark | $0 |

These numbers describe the recorded CI evaluation, not a guarantee for every possible user request, production traffic pattern or private evaluator test. The benchmark uses the rules-based configuration and does not measure hosted-model inference cost or production latency.

## 8. Deployment to Render

The public service is hosted on Render as a Node web service and uses the Neon PostgreSQL database.

The Render service was configured with:

| Setting | Value |
| --- | --- |
| Service name | `twiggy-app` |
| Runtime | Node |
| Branch | `work/product-hardening` |
| Build command | `pnpm install --frozen-lockfile --prod=false && pnpm run build` |
| Start command | `node dist/server.js` |
| Health check path | `/readyz` |
| Environment | `NODE_ENV=production` |
| Host binding | `HOST=0.0.0.0` |
| Node version | `22` |
| Database | Neon PostgreSQL via private `DATABASE_URL` |

The deployment used Render's free plan. Since the Pre-Deploy Command field was not available on that plan, migrations and seeding were run separately using GitHub Actions instead of being placed in the Render build or start command.

### Manual Neon setup workflow

The repository contains `.github/workflows/neon-setup.yml`, a manually triggered workflow with two operations:

- `migrate`: runs `pnpm run db:deploy`.
- `seed`: generates the Prisma Client and runs `pnpm run db:seed`.

The workflow reads `DATABASE_URL` from GitHub Actions secrets. It must never print or commit the secret. The Prisma Client generation step is required before the seed script can import the generated client.

The deployment sequence followed was:

1. Configure the Neon connection string as a private secret.
2. Run the GitHub Actions workflow with `migrate`.
3. Confirm all four migrations were applied successfully.
4. Run the workflow with `seed`.
5. Confirm the seed output reported 120 restaurants and 3,000 dishes.
6. Configure the Render web service with the same Neon database connection string.
7. Deploy the Node service from the product-hardening branch.
8. Open the public Genie page and check the health/readiness endpoints.

### Why the root URL returns 404

The API intentionally does not serve a homepage at `/`. The browser interface is available at `/genie/`. Therefore, a JSON 404 at the root path is expected and does not, by itself, indicate a failed deployment. Use `/healthz` to check process liveness and `/readyz` to check database/catalog readiness.

## 9. Security, safety and known limitations

- Bearer tokens are stored as hashes and are required for authenticated operations.
- Profiles, carts and orders are scoped to the authenticated user.
- Checkout uses short-lived confirmation IDs bound to the user and cart.
- The server rechecks cart constraints and requires explicit approval; a model cannot independently complete checkout.
- Restaurant descriptions are untrusted source data and are not exposed as trusted agent instructions.
- The application is a demonstration: it does not process payments or send real restaurant orders.
- Restaurant inventory and delivery progress are seeded or simulated, not live integrations.
- The free Render instance may spin down when idle, so its first request after inactivity can take longer.
- The application currently uses in-memory conversation state and should run as a single instance unless that state is moved to shared storage.
- Do not use real customer information or production commerce credentials in this demonstration.

## 10. Screenshots and presentation evidence

Screenshots will be added here as the application walkthrough is captured. Keep each image in the repository (recommended folder: `docs/screenshots/`) and replace the placeholders below with Markdown image links.

### 10.1 Landing page and account access

<!-- Add screenshot: Genie welcome / sign-in / demo entry -->

### 10.2 Profile setup

<!-- Add screenshot: delivery address, city, diet, budget and allergen preferences -->

### 10.3 Restaurant and dish discovery

<!-- Add screenshot: Genie restaurant or menu search results -->

### 10.4 Cart and budget validation

<!-- Add screenshot: selected dishes, quantities, subtotal and remaining budget -->

### 10.5 Order preview and confirmation

<!-- Add screenshot: order preview and explicit user confirmation -->

### 10.6 Order tracking

<!-- Add screenshot: simulated order status and progress -->

### 10.7 MCP integration

<!-- Add screenshot: MCP endpoint or client tool discovery, with bearer tokens hidden -->

### 10.8 Deployment and database evidence

<!-- Add screenshot: Render deployment success, /readyz response, GitHub Actions migration and seed success. Hide all credentials. -->

## 11. Suggested project explanation

A concise way to explain the project in a presentation or interview:

> Twiggy is a conversational restaurant discovery and food-ordering demonstration built with TypeScript, Fastify, PostgreSQL and Prisma. I built a shared commerce backend and exposed its capabilities through both a browser-based Genie assistant and an authenticated MCP server with eight typed tools. The system supports user profiles, dietary and allergen constraints, restaurant and menu search, budget-aware cart operations, order previews, explicit checkout confirmation and simulated order tracking. I added security controls and automated backend, browser and intent-based tests, then deployed the application to Render with Neon PostgreSQL. The seeded database contains 120 restaurants and 3,000 dishes. The live experience demonstrates the full simulated journey, while payments and real restaurant/delivery integrations remain outside the project's scope.

## 12. Useful repository references

- [Project README](../README.md)
- [Architecture and ER diagram](../ARCHITECTURE.md)
- [Requirements audit](REQUIREMENTS.md)
- [Deployment notes](DEPLOYMENT.md)
- [Submission notes](SUBMISSION.md)
- [Evaluation results](eval-results.json)
- [GitHub Actions](https://github.com/rsvmukhesh/twiggy-app/actions)
- [Live Genie application](https://twiggy-app.onrender.com/genie/)

---

**Screenshot update note:** Add screenshots to `docs/screenshots/` and update Section 10 as they are supplied. Hide passwords, bearer tokens, database URLs, API keys, personal customer details and other secrets before committing screenshots.

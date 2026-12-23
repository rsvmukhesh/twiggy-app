# Twiggy architecture

The default entry point src/server.ts starts only the backend. The compiled service
requires no web assets. scripts/serve-genie.ts is a separate development entry point
for the optional chat client and is excluded from the production TypeScript build.

One Node process hosts the commerce API, MCP transport and Genie. They share PostgreSQL
and TypeScript services. Genie still goes through MCP so its behavior exercises the same
interface that an external assistant uses.

```mermaid
flowchart LR
  Browser["Genie chat"] -->|Account, cart snapshot and order updates| API
  Browser -->|POST /api/genie| Agent
  Agent -->|NDJSON events| Browser
  External["MCP client"] -->|Bearer POST /mcp| MCP
  subgraph Node["Fastify process"]
    API["REST routes"] --> Services
    Agent["Genie rules"] -->|Loopback MCP client| MCP["Stateless MCP server"]
    MCP --> Services["Catalog, cart and checkout"]
    Timer["5 second timer"] --> Services
  end
  Agent -. Optional search interpretation .-> Model["Chat completions"]
  Services --> Prisma --> DB[(PostgreSQL)]
  API -->|Accounts and tokens| Prisma
```

| Requirement | Implementation | Verification |
| --- | --- | --- |
| M1 | src/api.ts validates profiles, hashes passwords with scrypt and resolves each token to a user. | tests/auth.test.ts |
| M2 | src/catalog.ts, cart.ts and orders.ts implement filtering, updates, lifecycle and cancellation. | tests/catalog.test.ts, cart.test.ts and orders.test.ts |
| M3 | src/mcp.ts registers eight typed tools, authenticates each request and rejects unapproved origins. | tests/mcp.test.ts uses the SDK and Inspector |
| M4, G1 | public/ renders streamed tool events, text and cart changes from src/genie.ts. | tests/genie.test.ts |
| M5 | Shared compatibility checks run during search, edits and checkout. The server checks totals and approval stage. Catalog queries omit descriptions. | Cart, MCP, order and browser tests |
| M6 | scripts/eval.ts checks real chat responses and database rows. | docs/eval-results.json |

## Approval sequence

```mermaid
sequenceDiagram
  actor User
  participant Genie
  participant MCP
  participant DB as PostgreSQL
  Genie->>MCP: preview_order
  MCP->>DB: Lock user, validate cart and save approval
  MCP-->>Genie: Summary and five-minute ID
  Genie-->>User: Display summary and request approval
  User->>Genie: yes
  Genie->>MCP: place_order with ID
  MCP->>DB: Revalidate and consume ID under lock
  opt Total above ₹2,000
    MCP-->>Genie: New ID with original deadline
    Genie-->>User: Request a second approval
    User->>Genie: yes
    Genie->>MCP: place_order with new ID
    MCP->>DB: Revalidate and consume second ID
  end
  MCP->>DB: Commit order, item snapshots, event and checked-out cart
  MCP-->>Genie: PLACED and order ID
```

The final consumption and order writes share one transaction. Concurrent submissions
serialize on the user row. Editing the cart invalidates prior approvals, including when
an edit restores a previous quantity. A snapshot covers the user profile, delivery address,
cart ID, cart spending limit, prices and items. A changed snapshot requires a new preview. External assistants
must collect consent themselves. Possession of an ID alone cannot prove that a human replied.

## Database relationships

The optional Cart.requestBudget lives in PostgreSQL. Genie and external clients
use the set_budget action of add_to_cart to record a user-specified total.
The commerce service serializes budget changes and edits on the user row.
Checkout rechecks the profile and cart limits even if a client skips Genie.
Clients remain responsible for accurately conveying the user's stated limit
and any later change. Other conversational filters such as ETA expire with the chat.

```mermaid
erDiagram
  User ||--o{ ApiToken : holds
  User ||--o{ Address : saves
  User ||--o{ Cart : owns
  User ||--o{ OrderConfirmation : authorizes
  User ||--o{ Order : places
  Address o|--o{ Order : receives
  Restaurant ||--o{ Dish : offers
  Restaurant ||--o{ Order : fulfills
  Cart ||--o{ CartItem : contains
  Dish ||--o{ CartItem : identifies
  Cart ||--o{ OrderConfirmation : binds
  Order ||--|{ OrderItem : snapshots
  Dish ||--o{ OrderItem : identifies
  Order ||--|{ OrderEvent : records
```

[Prisma schema](prisma/schema.prisma) defines the fields, indexes and deletion rules.
The unique pair of cart ID and dish ID prevents duplicate lines. Order items retain the
dish name and unit price at checkout. Tracking locks the order row and adds any overdue
events. Cancelled orders remain terminal. Restarting the process loses pending chat state
while persisted orders and carts survive.

## Genie decisions

Genie handles supported English requests locally. An optional model can propose one
search for an unrecognized request. The server validates the proposal and calls MCP.
Only the current MCP results supply dish IDs, prices and ETAs. A numbered list lasts
one turn. On selection Genie checks the menu and spending limit again, edits the cart
through MCP and requests a new preview. A missing or ambiguous cart target prompts
one question. Approval requires a separate affirmative reply to the current preview.

## Boundaries

- The catalog has 20 restaurants per city. Filtering candidate dishes in memory is reasonable
  at this size. Larger catalogs would need pagination and database-side filtering.
- A single process keeps conversation state by token for 30 minutes of inactivity. Horizontal
  scaling would require shared conversation storage and concurrency control.
- ETA uses a distance estimate, parallel dish preparation and no traffic feed. The simulator
  runs on an accelerated clock. Allergen decisions depend on the supplied labels.
- “My usual” uses up to 20 delivered orders through MCP. Chat receives order updates
  through the authenticated events stream. A live Ollama search was verified locally. Hosted inference remains unverified.
  Voice, group orders and weather suggestions are outside the implemented scope.

# Project evaluation guide

## Three-minute demonstration

1. Open [Genie](https://twiggy-genie-api-jwqk.onrender.com/genie/) and choose Try the demo. Run pnpm run check:mcp https://twiggy-genie-api-jwqk.onrender.com.
2. Use Inspector with a Bengaluru vegetarian profile, peanut exclusion and ₹5,000 budget.
3. Show get_menu for R001. Add D0001, view the cart and preview. Change quantity to seven.
   The old approval is invalid. Display the updated ₹2,401 preview.
4. Confirm once and show EXTRA_CONFIRMATION_REQUIRED. After a second explicit approval,
   submit the new ID. Track and cancel before preparation starts at 30 seconds.
5. Show the evaluation report, discuss the six unmatched cases and demonstrate
   pnpm run check:llm with a seeded test database and local Ollama.

## Verification record

| ID | Feature and input | Expected | Observed | Status |
| --- | --- | --- | --- | --- |
| QA01 | Two identical evaluation profiles | Separate users | Distinct IDs | Pass |
| QA02 | Travel over one degree at the equator | 267 minutes | 267 minutes | Pass |
| QA03 | Egg dish with egg allergy | Excluded | Excluded | Pass |
| QA04 | R001 menu with matching filters | D0001 available | D0001 returned | Pass |
| QA05 | Concurrent D0001 additions | One line, quantity two | ₹686, quantity two | Pass |
| QA06 | Two simultaneous placements | One order | HTTP 200 and 409 | Pass |
| QA07 | Inspector discovery and SDK checkout | Eight tools, two approvals for ₹2,401 | Eight tools, placed then cancelled | Pass |
| QA08 | Browser edit, confirmation, tracking, budget | Rejection above cap and unchanged cart | Verified in Edge | Pass |
| QA09 | Forty supplied intents | Fulfill each task | 34 passed, six unavailable | Partial |
| QA10 | Hosted MCP through public HTTPS | External client connects | SDK verified eight tools, menu, cart and revocation | Pass |

## Viva questions

**Why does the confirmation ID live in code?** A model can misinterpret a message.
PostgreSQL records who owns the approval, which cart it covers, when it expires
and whether it was used. A transaction enforces those facts for every client.

**How does Genie decide whether to ask or act?** It reads the cart through MCP.
A quantity edit requires a single identifiable item. Missing context prompts a
question. A purchase requires a standalone yes following the displayed preview.

**Which evaluation changed your design?** “Order 10 paneer biryanis” initially
matched only paneer. Normalizing plurals preserves the full dish name. Pune had
no match, so Genie asks for an alternative. A separate Hyderabad run verifies the
high-value flow without changing the original score.

**How are injected descriptions handled?** The seed preserves the source. Query
projections exclude descriptions from the agent and tool results. Code rechecks
the profile independently of any restaurant content.

**Why use MCP when REST exists?** REST supports direct app operations. MCP provides
discoverable typed tools for assistants. Both share the same order and safety logic.

**What does 85% mean?** Seventeen simulated purchases, eleven expected refusals
and six clarifications passed. Zero detected constraint violations applies only to the
checks run. Hidden tasks remain unverified. Live model results are measured separately.

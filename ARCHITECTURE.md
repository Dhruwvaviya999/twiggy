# Architecture

One NestJS app serves the REST API and the MCP endpoint, and the web app is a set of static files. Locally one Node process serves all of it. On Vercel the static files come from the CDN and the NestJS app runs as one function, under the same URL.

```mermaid
flowchart LR
  subgraph clients [Clients]
    W[Web app, Next.js static export]
    X[Cursor, Claude Desktop, Inspector]
  end
  subgraph node [NestJS, one process]
    R[REST controllers]
    G[Genie: AI SDK loop + order gate]
    M["/mcp, MCP SDK v2"]
    S[Services: users, catalog, cart, orders]
  end
  L[LLM: Gemini, Groq or Anthropic]
  P[(Postgres)]
  W -->|session cookie| R
  W -->|chat, SSE| G
  G <-->|prompts, no restaurant descriptions| L
  G -->|HTTP + the user's bearer token| M
  X -->|HTTP + bearer token| M
  R --> S
  M --> S
  S --> P
```

Genie has no private path into the services. It opens an ordinary MCP client connection to `/mcp` with the logged-in user's token, so a rule that holds for Cursor holds for Genie.

## Where things live

| Path in `apps/api/src` | Job |
|---|---|
| `domain/` | Pure rules with no database: allergens, diet, distance and ETA, opening hours, order lifecycle, limits stated in text |
| `users/`, `catalog/`, `cart/`, `orders/` | Services with every business rule, plus thin REST controllers |
| `mcp/` | Tool schemas and descriptions, mapped one to one onto services |
| `genie/` | The agent loop, the order gate, the yes/no parser, the prompt |
| `common/` | Auth guard, rate limits, one error shape, the injectable `Ctx` (database and clock) |

## Hosting

The same code runs in two ways. `main.ts` listens on a port, for local use or any Node host (`render.yaml` is included). `vercel.ts` hands requests to the app as a Vercel Function, set up in `vercel.json`. Nothing important lives in memory, so any instance can answer any request:

- Carts, confirmations, orders, chats and the per-chat lock are in Postgres.
- Order status is computed from timestamps, so no timer has to keep running.
- Vercel ends a request after 5 minutes. The live order stream then reconnects by itself and gets the current state first.

## Data model

- `users`: diet, normalised allergens, default budget, address with coordinates
- `tokens`: SHA-256 of each bearer token, kind (session, mcp, eval) and expiry
- `restaurants`, `dishes`: the dataset. The free-text column is named `untrusted_description` and no query selects it
- `carts`, `cart_items`: one cart per user, one restaurant per cart, plus limits stated for this order
- `confirmations`: what `preview_order` issues and `place_order` consumes
- `orders`, `order_items`: price snapshots and one timestamp per stage. There is no status column
- `chats`: conversation, transcript and gate state, all server-side

## Auth

A token is 32 random bytes, and only its hash is stored. The web app holds one in an HttpOnly, SameSite=Lax cookie. MCP clients send one as a bearer header, and `/mcp` ignores cookies, so another website cannot use a visitor's session there. The user is always looked up from the token. No tool or route accepts a user id, and unknown arguments are rejected rather than ignored, so a misspelt `allergies` is an error and not a user without allergies. Only a web login can edit the profile or create tokens. The tokens given to assistants, including the ones from `/api/eval/token`, cannot.

## Confirmation flow

```mermaid
sequenceDiagram
  participant U as User
  participant A as Assistant
  participant S as Server
  A->>S: preview_order
  S->>S: check diet, allergens, hours, city, stated budget
  S-->>A: confirmation_id, total, warnings
  A->>U: shows the preview and asks
  U->>A: yes
  A->>S: place_order(confirmation_id)
  S->>S: lock cart, consume id, check everything again, compare hash
  S-->>A: order placed
```

A confirmation id is random and stored with the user, the total, and a hash of dishes, quantities, prices and address.

- **Single use:** one `UPDATE ... WHERE consumed_at IS NULL` claims it inside the order transaction. `orders.confirmation_id` is also unique, as a second lock. A test fires 8 concurrent calls and gets 1 order.
- **Any cart change kills it**, even one that is undone, because every cart write also invalidates open confirmations.
- **A refused attempt does not use it up:** the transaction rolls back.
- **No races:** cart edits, previews and orders all take the same row lock on the user's cart.
- **Above ₹2,000** `place_order` also needs `confirmed_total` equal to the previewed total.

## The LLM is replaceable

`genie/llm.ts` turns several models into one. If a model is overloaded, rate limited, missing or silent for 12 seconds before its first word, the same call goes to the next: three Gemini models, then any other provider that has a key. A model that just failed is tried last for the next minute. A bad request does not move on, because it would fail everywhere. Safety does not depend on which model answers.

Search keeps a city's catalogue in memory for 60 seconds. Menu, add, preview and place always read the live rows, so a stale search result cannot turn into a wrong order.

## Guardrails, and what enforces them

| Risk | Enforced by |
|---|---|
| Allergen or diet violation | `blockReason`, called by search, menu, add, preview and place. Missing data, an untracked allergy or a telling dish name all block |
| Limits the model forgets to pass | Genie's runtime reads budget, allergens and diet from the user's own words and adds them to tool calls. They can tighten the profile, never loosen it |
| A limit mentioned after the preview | Any new allergy, diet or budget drops the preview, so the order needs a new one that is checked against it |
| Model raises the budget by itself | The gate rejects it unless the user wrote that number, or accepted the total shown to them. A yes to ₹544 does not cover ₹600 |
| Ordering without a yes | `genie/gate.ts`: the preview must be from an earlier turn, and the latest message must be an explicit yes to a reply that showed the total and whose last question was about placing the order. A yes to "₹343. Want dessert too?" does not count. The yes parser is an allow-list, so "yes but make it two" does not pass |
| A misheard word placing an order | With a preview open, speech only fills the message box, and the user presses Send. That still holds after a message fails to send. What is sent goes through the same yes check as typing |
| Injection in restaurant data | Descriptions never leave the database. Names must match a short, strict pattern at seed time |
| Closed restaurant | `is_open: false` is refused at add, preview and place. Outside opening hours a cart can be filled, with a note, but preview and place refuse it. Asia/Kolkata time, with an injectable clock |
| Frozen orders after a restart | Status is computed from stored timestamps, so nothing needs to be running |

## Limits, stated honestly

- **Over MCP we cannot prove that the assistant asked its user.** The server sees tool calls, not the conversation. An outside assistant could call `preview_order` and then `place_order` straight away. The confirmation id guarantees that what is ordered is exactly what was previewed, once, and safe. It does not prove consent. The tool descriptions say this and tell assistants to ask. Only Genie enforces the yes, because there we run the loop. For the same reason an outside assistant can raise a budget it stated earlier; the tool error tells it to ask the user first.
- **Allergen safety is only as good as the restaurant's labels.** We block when unsure, but a wrong label that contradicts nothing would get through. Cross-contamination is not in the data.
- **Text parsing helps but is not complete.** An allergy described in unusual words during chat may be missed by the code and depend on the model. Allergies saved in the profile never do. When a phrase is unclear, the code leans towards avoiding too much.
- **An allergy stated for one order cannot be taken back over MCP.** It lasts until the order is placed or the cart has been empty for 30 minutes. That is deliberate: otherwise an assistant could drop it on its own.
- **Delivery time is an estimate** from straight-line distance at a fixed speed.
- **Rate limits are in memory**, so each server instance counts for itself and starts again from zero.

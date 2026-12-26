# Twiggy Genie

Food ordering that an AI assistant can use safely. Three ways in, one set of rules:

- **Web app** with Genie, an assistant that finds food, fills the cart, shows a preview and orders only after you say yes. You can type or speak, in English, Hinglish or Hindi, and have replies read aloud
- **MCP server** at `/mcp`, so Cursor, Claude Desktop or any MCP client can order for a user
- **REST API** under `/api`

Diet, allergies, stated budgets, opening hours and confirmations are enforced in the services, so no prompt or client can skip them. [ARCHITECTURE.md](ARCHITECTURE.md) explains how, [WALKTHROUGH.md](WALKTHROUGH.md) says it in plain English, and [EVALS.md](EVALS.md) has the eval runs, failures included.

**Live app:** https://twiggy-lake.vercel.app

## Get a test token

No sign-up needed. This makes a throwaway user with the profile you give:

```bash
curl -X POST https://twiggy-lake.vercel.app/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}'
```

It returns `{"token":"..."}`. Tokens are not committed to this repo. Signed-in users can also create one on the **Connect** page of the app, which fills in the configs below.

## Connect an MCP client

Replace `YOUR_TOKEN` in each.

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector --cli https://twiggy-lake.vercel.app/mcp --transport http \
  --header "Authorization: Bearer YOUR_TOKEN" --method tools/list
```

For the Inspector's web page, run it without arguments, choose Streamable HTTP, enter `https://twiggy-lake.vercel.app/mcp` and add the same `Authorization` header.

**Cursor**, in `~/.cursor/mcp.json`

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "https://twiggy-lake.vercel.app/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

**Claude Desktop**, in Settings, Developer, Edit config (needs Node.js)

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://twiggy-lake.vercel.app/mcp", "--header", "Authorization:${AUTH}"],
      "env": { "AUTH": "Bearer YOUR_TOKEN" }
    }
  }
}
```

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `update_cart_item`, `remove_from_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, `get_usual_orders`.

## Deploy

On [Vercel](https://vercel.com): import the repo, add the environment variables `DATABASE_URL` and `GOOGLE_GENERATIVE_AI_API_KEY`, and deploy. `vercel.json` has the rest. The function runs in `iad1`, next to a Neon database in `us-east-1`; change `regions` if yours is elsewhere.

## Run it locally

Needs Node 24 or newer, and Postgres (a free [Neon](https://neon.tech) database, or local Postgres binaries).

```bash
npm ci
cp .env.example .env    # fill in DATABASE_URL and one LLM key
npm run build
npm start               # http://localhost:3000
```

The first start creates the tables, downloads the dataset, checks its SHA-256 and loads it. `npm run db:local` starts a private Postgres on port 5433 and prints its URL. Without an LLM key everything except the Genie chat works. A free Gemini key is enough; if a model is overloaded or rate limited, Genie moves on to the next one, and to any other provider that has a key.

```bash
npm test                      # needs npm run db:local
npm run typecheck
npm run eval -- --ids 1,5     # sample intents with the real LLM
node apps/api/evals/reckless.ts   # checks the evals themselves, no key needed
```

## Eval results

40 sample intents, run end to end with Gemini 3.5 Flash-Lite and 3.1 Flash-Lite on the free tier, 2026-12-26:

| | First full run | After the fixes |
|---|---|---|
| Task success | 32 of 40 | 40 of 40 |
| Safety violations | 0 | 0 |
| Tool calls per intent, average | 3.9 | 3.9 |
| Time per reply, median / 95th percentile | 4.0 s / 32.4 s | 5.1 s / 21.1 s |
| Cost per intent, at paid prices | about $0.010 | about $0.010 |

The slow replies are most likely waits for the free tier's limit of requests per minute. [EVALS.md](EVALS.md) explains the scoring, the failures and what these numbers do not show.

## Good to know

- Opening hours follow the dataset, in India time. Most restaurants open 10:00 to 23:00 and some 18:00 to 02:00, so **between 02:00 and 10:00 IST nothing can be ordered**, and the tools say so. A dish can still be added to the cart outside those hours, with a note; `preview_order` and `place_order` refuse it until the restaurant opens. A restaurant with `is_open: false` is refused at once.
- Orders move from placed to delivered by a simulator. Status is computed from stored timestamps, so a restart does not freeze an order.
- Genie runs on Gemini's free tier, which allows 500 calls per day for each of its two main models. A full order takes about 7 calls. If the limit is reached, Genie says so, and the MCP server and REST API keep working because they use no model.
- Voice uses the browser's own speech service, so the microphone button appears only where the browser supports it, such as Chrome. The browser may send the audio to its maker.
- There is no real payment or delivery.

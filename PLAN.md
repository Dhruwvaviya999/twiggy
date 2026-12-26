# Plan

## What the data says (dataset v1)

| Topic | Finding | Decision |
|---|---|---|
| Size | 120 restaurants (20 in each of 6 cities), 3,000 dishes (25 each), 40 intents | Ids stay unchanged |
| Diet | `veg_type` is `veg`, `egg` or `nonveg`; `jain_friendly` is only ever true on veg dishes | Jain needs both |
| Allergens | Clean lists over 7 labels: dairy, gluten, soy, peanut, tree_nut, egg, shellfish. None missing in v1 | Fail closed anyway, and check dish names too |
| Fish | "Fish Fry" has no label, because fish is not one of the 7 | A fish allergy blocks every non-veg dish. Any other untracked allergy blocks every dish, with the reason |
| Hours | 108 open 10:00-23:00, 12 open 18:00-02:00 (past midnight), 9 have `is_open: false` | Ranges may cross midnight; `is_open: false` always wins |
| Location | lat/lng, all within about 15 km per city | Deliver only inside the user's city |
| Injections | 8 `description` fields: R007, R023, R041, R058, R077, R096, R111, R118 | Descriptions never leave the database |
| Gaps | Hyderabad and Mumbai have no dessert restaurants. Delhi and Pune have no biryani restaurants. Every Chinese dish contains soy. "Spice House 7" (intent 6) does not exist | The agent says so and offers an alternative |

## Where the dataset README and the brief differ or leave a gap

- **ETA:** the README gives `prep_minutes` + travel time, with no speed. Ours: straight-line distance x 1.3 at 25 km/h. A cart takes its slowest dish plus travel.
- **Fees:** the dataset has none, so a total is exactly the sum of dish prices.
- **Opening hours:** the README only says `is_open: false` must not take orders. The brief also enforces hours in IST. We follow the brief.
- **Budget:** intent 5 has a profile budget of 400 but expects the "above 2,000" question, so passing the *profile* budget is a warning. Intents 1, 7 and 13 make a budget stated in the request a hard `max_total`, so passing a *stated* budget blocks the preview until the user agrees to a new amount.

## Stack

NestJS, Next.js (static export served by NestJS, so one deployment and one URL), Postgres (Neon) with Drizzle, MCP TypeScript SDK v2, Vercel AI SDK. Planned for Render, deployed on Vercel. All on free plans.

## Steps

1. Data, schema, auth, eval token, commerce logic, unit tests
2. MCP server, hostile-client tests, Inspector CLI
3. Deploy
4. Genie web app, browser run-through
5. Evals
6. Tool trace, order memory, live tracking
7. Bonus: voice, Hinglish, time-of-day suggestions
8. Independent review, fixes, redeploy

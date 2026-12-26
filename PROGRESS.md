# Progress

Updated 2026-12-26.

| Step | State |
|---|---|
| 1. Data, schema, auth, eval token, commerce logic | Done, tested |
| 2. MCP server | Done: hostile-client tests pass, Inspector CLI lists and calls tools |
| 3. Deploy | Live at https://twiggy-lake.vercel.app. A full order over MCP, sign-up, the order stream and the guardrails were checked there |
| 4. Genie web app | Built. Full order driven in Chrome with the real LLM |
| 5. Evals | Done. First full run 32 of 40, after fixes 40 of 40, 0 violations in both. 12 intents run again on the latest code, all passed. See `EVALS.md` |
| 6. Trace, order memory, live tracking | Built |
| 7. Bonus | Voice in and out, Hinglish and Hindi, time-of-day suggestions. Voice was tested in Chrome with a simulated microphone. Group cart not built |
| 8. Independent review | Code reviewed: 14 findings, 13 fixed with tests, 1 kept on purpose (a stated allergy cannot be withdrawn over MCP). Live MCP server attacked too: allergen, budget, ₹2,000, reused and stale confirmations, 8 orders at once, injections, all refused. A second review checked the brief against the repo and the live site: 9 findings, all fixed with tests or, for the web page, checked in Chrome |

## Next
1. Try it in the Cursor and Claude Desktop apps themselves (their README configs work from the command line)
2. Try voice with a real microphone

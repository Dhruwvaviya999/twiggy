# Progress

Updated 2026-12-26.

| Step | State |
|---|---|
| 1. Data, schema, auth, eval token, commerce logic | Done, tested |
| 2. MCP server | Done: hostile-client tests pass, Inspector CLI lists and calls tools |
| 3. Deploy | **Waiting** for the first push and a Vercel project. Neon works. `vercel.json` is ready, and the function it builds was tested locally. `render.yaml` is the fallback |
| 4. Genie web app | Built. Full order driven in Chrome with the real LLM |
| 5. Evals | Done. First full run 32 of 40, after fixes 40 of 40, 0 violations in both. See `EVALS.md` |
| 6. Trace, order memory, live tracking | Built |
| 7. Bonus | Hinglish yes/no and time-of-day suggestions done. Voice waits until the app is live. Group cart not started |
| 8. Independent review | Code reviewed: 14 findings, 13 fixed with tests, 1 kept on purpose (a stated allergy cannot be withdrawn over MCP). Live URL check after the deploy |

## Next
1. Push, deploy on Vercel, check the live URL
2. Put the live URL into `README.md`
3. Voice

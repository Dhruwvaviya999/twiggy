# Progress

Updated 2026-12-26.

| Step | State |
|---|---|
| 1. Data, schema, auth, eval token, commerce logic | Done, tested |
| 2. MCP server | Done: hostile-client tests pass, Inspector CLI lists and calls tools |
| 3. Deploy | **Waiting** for GitHub login, a Neon URL and a Render account. `render.yaml` is ready |
| 4. Genie web app | Built. Full order driven in Chrome with a scripted model, not yet with a real LLM |
| 5. Evals | Script and judge ready, checked with `evals/reckless.ts`. **Not run with a real LLM: no key yet** |
| 6. Trace, order memory, live tracking | Built |
| 7. Bonus | Hinglish yes/no and time-of-day suggestions done. Voice and group cart not started |
| 8. Independent review | Not started |

## Next
1. Fill `.env`, run `gh auth login`, make the first commit with the owner's identity, create the public repo, deploy on Render
2. `npm run eval`, save the first run, fix real causes, run again, write `EVALS.md`
3. `README.md` (live URL, MCP configs, eval results) and `WALKTHROUGH.md` (needs a real eval failure)
4. Voice, then the independent review

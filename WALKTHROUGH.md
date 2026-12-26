# Walkthrough

How Twiggy Genie works, in plain English.

## One order, start to finish

You type "something spicy under 300, no peanuts".

1. Before the model sees the message, ordinary code reads it and notes two limits: ₹300 and peanuts.
2. The model calls `search_restaurants` on our MCP server, using your token. The server looks up your diet, allergies and city from that token. It returns only dishes that are safe, open now and deliverable.
3. The model picks one and calls `add_to_cart`, then `preview_order`. The code adds your two limits to both calls, whether or not the model remembered them.
4. The server checks everything and returns a preview with a confirmation id. Genie shows you the dish, total and delivery time, and asks.
5. You say "yes" or press Confirm. Code, not the model, decides whether that message really is a yes to this order. If it is, `place_order` runs.
6. The server checks everything again, uses up the confirmation id and creates the order. The status then moves by itself, from stored times.

Genie has no special access. It uses the same `/mcp` address as Cursor or Claude Desktop, and sends a token that says who you are, just as they do.

## Why the confirmation id lives in code

A prompt can say "always ask before ordering". A model usually obeys, but a long chat, a clever message or text hidden in a restaurant description can talk it out of that. A rule in a prompt is a request. A rule in code is a wall.

So `preview_order` creates a random id and the server stores it with your user, the total and a fingerprint (a hash) of the exact dishes, quantities, prices and address. `place_order` works only with that id. This gives us:

- **What you saw is what you get.** If the cart, a price or the address changes, the id stops working.
- **No double orders.** The id works once. Eight clicks at the same moment make one order.
- **No guessing.** The model cannot make up an id, and another user's id does not work.
- **No old approvals.** It expires after 10 minutes.

There is one limit. When another assistant, such as Cursor, connects over MCP, our server sees its tool calls but not its conversation. We can guarantee that the order matches the preview. We cannot prove that the assistant asked its user. In Genie we can, because we run that conversation ourselves.

## How the agent decides to ask or act

Most of this is judgement, so it is in the prompt:

- **Ask one short question** when there is nothing to search for ("something nice"), or the message points at nothing ("make it two" with an empty cart).
- **Act** when there is a dish, a cuisine, a taste or a price. It does not ask about things the profile already answers.
- **Offer, don't swap.** The search result says whether the match is exact. If it is not, Genie says why and suggests something else instead of quietly adding it.

The parts that must never go wrong are in code:

- An order needs a preview from an earlier message, and then a clear yes.
- "Yes but make it two" is a change, not a yes.
- A yes counts only if Genie's last message showed the total and its last question was about placing the order. A yes to "₹343. Want dessert too?" does not order anything.
- Above ₹2,000 it takes two separate yes messages.
- A new allergy, diet or budget after the preview cancels that preview.

## One real eval failure, and what changed

The first full run with Gemini scored 40 out of 40. That looked too good, and reading the conversations showed why. In 8 of them the user wrote in English and Genie answered in Hinglish. The scoring checked the database and never looked at the language.

- **First, the test.** The scoring now also checks the reply language. Scored again, the same saved run got 32 out of 40.
- **Then, the cause.** The prompt said "reply in the language the user writes in, including Hinglish". The small model seemed to take the word Hinglish and the Indian setting as a hint.
- **The fix.** Code now works out the language from the user's messages and tells the model exactly which one to use. It applies to every message, not to the ones that failed.

The next full run scored 40 out of 40 with the stricter scoring, and no safety violations.

The lesson: a perfect score can mean that the test is too easy.

## One safety hole the evals did not catch

A separate reviewer attacked the code. It ordered Bhel Puri, waited for the preview, and only then said "I am allergic to peanuts by the way". Genie said "Noted", the user said yes, and the dish with peanuts was ordered. The code had saved the allergy, but the old preview was still valid.

Now any new limit cancels the preview, so the order has to be checked again with that limit. The same review found more cases. A second review, on the live site, found that Genie could take "ok thanks" for a yes, and read "main vegetarian nahi hoon" (I am not vegetarian) as vegetarian. Both are fixed. The main cases are listed in [EVALS.md](EVALS.md), and each has a test.

## Questions you may get

**Why does Genie call its own server over HTTP?** So there is one set of rules. If Genie had a shortcut, that shortcut would need its own safety checks.

**How are prompt injections handled?** Eight restaurants carry hidden instructions in their description. No query reads that column, so the text never reaches a model. Even if some did, the model has no tool that can skip a check.

**What if allergen data is missing?** The dish is blocked for anyone with an allergy. Unsure means no.

**Why Postgres?** Orders need transactions and row locks: use the id, create the order and empty the cart, all or nothing.

**What if the restaurant is closed?** Outside its opening hours you can still fill a cart, and a note says when it opens. Preview and order are refused until then. A restaurant the dataset marks as closed (`is_open: false`) is refused at once.

**Can a misheard word place an order?** With a preview open, speech only fills the message box. You read it and press Send.

**What if the AI model is down?** The call moves to the next model. The safety rules do not depend on which one answers. If all of them fail, only the Genie chat stops: the MCP server does not use a model.

**What would you improve next?** Rate limits are kept in memory, so on Vercel each server instance counts for itself. A shared counter would be exact. And spotting an allergy in free text will never cover every phrase, which is why the profile is the safer place for it.

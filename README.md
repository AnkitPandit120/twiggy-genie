# Twiggy Genie

Twiggy Genie is a simulated food-delivery app for AccioJob’s India AI Open AI Engineer Build round. It serves the competition’s 120 restaurants and 3,000 dishes through a commerce API, an authenticated MCP server, and a browser chat with a live cart.

[Live app](https://twiggy-genie.spyfolio-trey.workers.dev/) · [MCP endpoint](https://twiggy-genie.spyfolio-trey.workers.dev/mcp)

## Run locally

Requires Node.js 22.18 or later and npm.

```sh
npm ci
node -e 'console.log("SESSION_SECRET="+require("node:crypto").randomBytes(32).toString("hex"))' > .dev.vars
npm run dev
```

Open [the local app](http://127.0.0.1:8787). Start with an example prompt for an isolated demo account, or open **Sign in → Sign up** to test a persistent account with an email alias and a password of at least ten characters. The public demo needs no shared login or email confirmation. It expires after one hour. Use a made-up delivery address, as checkout is a simulation.

Try “Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I’m vegetarian.” Follow with “make it two,” “preview cart,” or “yes.” An edit stays blocked if it exceeds a budget you explicitly gave Genie. In a fresh Bengaluru demo, “order a dosa” is a quick way to preview a dish without an explicit price cap. Each order shows up in **Recent orders** and can be tracked or canceled through chat.

## Connect MCP

In the app, choose **Connect MCP** to issue a one-hour bearer token for your current account and copy the client configuration. The server uses Streamable HTTP at `/mcp`. Clients that take a custom endpoint and headers can use `Authorization: Bearer YOUR_TOKEN`.

Automated evaluators can create an independent user profile:

```sh
BASE_URL=http://127.0.0.1:8787
curl -fsS "$BASE_URL/api/eval/token" -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

The response is `{"token":"..."}`. In MCP Inspector, select **Streamable HTTP**, enter `$BASE_URL/mcp`, add the bearer header, and connect. Run `search_restaurants` or `get_menu` with `{"restaurant_id":"R001"}` to see the catalogue. The automated smoke check uses the official MCP SDK client against the same endpoint.

| Tool | Key inputs |
| --- | --- |
| `search_restaurants` | Optional cuisine, diet, excluded allergens, city, maximum dish price and ETA, minimum rating, spice range, restaurant or dish query, pagination |
| `get_menu` | `restaurant_id` |
| `add_to_cart` | `dish_id`, optional `quantity` |
| `view_cart` | None |
| `preview_order` | None, returns the total, destination and expiring `confirmation_id` |
| `place_order` | `confirmation_id`. Above ₹2,000, ask for the total again and pass the new ID and `accepted_total`. |
| `track_order`, `cancel_order` | `order_id` |

The same operations are available as authenticated `POST /api/tools/<tool_name>` JSON endpoints. The web app also uses `/api/profile`, `/api/cart`, `/api/orders` and a streamed `POST /api/chat` endpoint.

## Tests and evaluations

With the worker running:

```sh
npm test
DETERMINISTIC_EVAL=true npm run eval
```

Set `BASE_URL` to exercise a deployed worker. Set `REPORT_PATH` to save the individual eval results as JSON. The inference-cost flag describes a run with Workers AI disabled. The script reports a failing exit status when an intent does not meet its expected outcome.

| Metric | Local run | Public Worker run |
| --- | ---: | ---: |
| Task success | 35 / 40 | 35 / 40 |
| Detected constraint violations | 0 | 0 |
| Average tool calls per case, including follow-ups | 2.83 | 2.83 |
| Average initial response latency | 23.27 ms | 506.88 ms |
| Model inference cost | $0.00 | $0.00 |

The supplied catalogue has no matching paneer biryani in Pune (case 5), no chicken biryani in Delhi or Pune (cases 15 and 29), and no eligible dessert under ₹150 in Mumbai or Hyderabad (cases 20 and 34). Genie asks for a different dish or preference in those cases. The eval continues to count them as misses. The smoke check separately exercises a ₹3,430 checkout and verifies that a second acknowledgment is required.

## Feature status

- Persistent accounts, editable delivery profiles and isolated carts and orders.
- Catalogue filters, exact dataset IDs, per-dish ETA, order tracking and cancellation.
- Eight typed MCP tools with one-time checkout confirmation and a second acknowledgement above ₹2,000.
- Streaming tool-call events, multi-turn chat, a live cart, and periodic order status updates in the browser.
- Optional Workers AI language parsing for less structured requests. The default deployment uses the deterministic parser. To enable Workers AI, change `ENABLE_AI` in `cloudflare.config.ts` and deploy on an account where Workers AI is enabled. The optional inference path has not been verified against a live account.
- The interface is English. It does not handle payments, drivers, voice or group orders.

## Deploy

Authenticate the Cloudflare CLI with `npx cf auth login`. Use a free Workers account with a `workers.dev` subdomain and SQLite Durable Objects. Put a fresh production secret into a private temporary file in Cloudflare’s `KEY=value` format, then run `npm run deploy -- --secrets-file /absolute/path/to/secret.env`. Never commit that file. Open the resulting URL in a signed-out browser and rerun the smoke and eval checks against it before submitting.

## AI usage log

- OpenAI Codex drafted the architecture and implemented the initial catalogue, Durable Object commerce state, MCP tooling, web chat and tests. Codex also ran the SDK smoke tests, browser checkout and fixture evaluation locally and documented the observed failures.
- The catalogue and expected intents are from AccioJob’s Round 2 dataset. The default Genie path uses rules to extract search and cart actions. Its optional language-parser fallback uses Cloudflare Workers AI with Meta Llama 3.3.
- Before the walkthrough, trace a turn from `runAgent` to `preview` and `place`, then inspect an unmatched eval case. Review is needed before signing the competition’s submission attestation.

See [ARCHITECTURE.md](ARCHITECTURE.md) for system boundaries, data ownership, and checkout behavior.

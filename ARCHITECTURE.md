# Twiggy Genie architecture

```mermaid
flowchart LR
    Browser["Genie browser"] -->|"HTTP + NDJSON"| Worker["Vercel Function"]
    MCP["External MCP client"] -->|"Streamable HTTP + bearer token"| Worker
    Worker --> Agent["Chat intent parsing"]
    Agent --> Tools["Shared commerce tool definitions"]
    Worker --> Tools
    Tools --> Catalogue["Competition catalogue (JSON)"]
    Tools --> Shop["Private Vercel Blob, one object per user"]
    Shop --> State["Profile, cart, preview, chat context"]
    Shop --> Orders["Order snapshots"]
    Agent -. optional .-> AI["Vercel AI Gateway intent extraction"]
```

## Entry points and ownership

`src/index.js` handles same-origin browser sessions, bearer-token authentication, request validation and streaming chat. `src/tools.js` registers eight MCP tools with the official TypeScript SDK. Genie calls those same tool definitions in process. Trusted cart edits such as setting a quantity or swapping one item atomically use the commerce service directly. It rechecks the same constraints on all edits.

A signed token selects a private Blob record. Browser sessions use an HTTP-only cookie and MCP uses a bearer token. The evaluation endpoint creates a new demo record for each call. Demo records stop serving requests after 65 minutes and are deleted by Blob after one day. Persistent accounts are keyed by a digest of the normalized email address. The private store holds a password verifier and random salt.

| Data | Storage | Contents |
| --- | --- | --- |
| Catalogue | Immutable competition JSON | Restaurant IDs, open flags, geo coordinates, dishes, prices and constraints |
| Profile | Private per-user JSON record | City, address, optional coordinates, diet, allergens and default budget |
| Cart | Private per-user JSON record | One restaurant, immutable dish IDs, quantities, total and revision |
| Confirmation | Private per-user JSON record | Random preview ID, cart revision, stage and five-minute expiration |
| Orders | Private per-user JSON record | Dish, price and quantity snapshots, location, timestamp and cancellation status |
| Chat context | Private per-user JSON record | Pending confirmation, requested constraints and latest order ID |

## Checkout and safety

1. Search limits results using the authenticated profile plus request filters. ETA is the dish’s prep estimate plus rounded travel time using great-circle distance and a nominal speed of 30 km/h. Without address coordinates, ETA uses the city centre.
2. Addition checks open status, delivery city, diet and allergens again. Genie passes turn-level budget and ETA limits into edits. Explicit budget caps block edits that exceed them. The profile’s default budget is a warning at preview for specific dishes. Browse-style requests use that default to rank eligible options.
3. Preview records the cart revision and a random confirmation ID. Cart edits and profile changes invalidate the ID.
4. For a total above ₹2,000, the first approval advances checkout to an amount-confirmation stage and rotates the ID. The next call must provide that ID and the approved total. Genie requires a second affirmative user message first.
5. The order insert, cart reset and confirmation consumption are stored in one conditional write. The write succeeds only if the Blob ETag matches the last read. If another request has updated the record, the handler retries against fresh data. A consumed ID cannot create a second order.
6. The simulator projects five states from elapsed time and supports cancellation before preparation. The browser polls order status while an active delivery is in progress.

Restaurant descriptions are removed at the catalogue boundary, before reaching search results, tool outputs or the model. Menu results are typed data. The optional language model receives only the user’s utterance and can propose search filters. It has no checkout or write permissions. Genie’s affirmative checks use the user’s actual message.

## Trade-offs

- One private JSON object per user keeps checkout writes atomic through ETag matching. Concurrent writes may retry. Cross-user reporting would need a separate pipeline.
- The dataset supplies static open flags and synthetic allergen metadata. The app honors the flags and adds obvious missing ingredient names such as peanut, egg and paneer. It is a simulation and does not establish real food safety.
- Signed tokens expire without a per-token revocation table. The web logout clears the cookie. The browser and external client may issue separate tokens of limited duration.
- The state machine is deterministic by default, which makes checkout predictable and runs without model billing. Language coverage is narrower than an open-ended LLM. A shopper can set explicit preferences in the profile and use the provided prompts.
- The restaurant menu and available dishes come from the official snapshot. Missing combinations are surfaced to the user. The app does not substitute a different dish silently.

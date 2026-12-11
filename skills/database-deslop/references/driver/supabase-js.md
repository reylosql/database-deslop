# `supabase-js` stack pack

*Verified: 2026-12-11 (`@supabase/supabase-js` 2.x over PostgREST; Postgres)*

Load this pack only when the repository uses `@supabase/supabase-js` or calls PostgREST directly. RLS policies for these clients are in [../access-and-tenancy.md](../access-and-tenancy.md#supabase-and-postgrest).

## 1. No interactive transactions (#23)

Every `.from(...)` call is its own HTTP request and its own transaction. Sequential `await`s that assume atomicity commit one by one:

```ts
// BAD: the second insert can fail after the first committed
await supabase.from("orders").insert(order);
await supabase.from("order_items").insert(items);
```

- **Fix:** put the multi-write unit in a Postgres function and call it with `supabase.rpc(...)`, which runs in one transaction.

## 2. Writes that succeed silently (#22, #24)

- **`.upsert()` is `INSERT ... ON CONFLICT DO UPDATE`.** On its conflict path it needs an `UPDATE` policy and grant, or it fails with an RLS error.
- **RLS-filtered writes report success.** An `update` or `delete` whose rows RLS hides returns no error and changes nothing. Where absence matters, request `{ count: "exact" }` or `.select()` and check the result.

## 3. Values and limits (#7, #34)

- **`int8` and `numeric` arrive as JSON numbers**, so 64-bit ids past `2^53` and high-precision decimals lose digits. Return them as text (`id::text` in a view or RPC) where precision matters. `timestamptz` arrives as a string.
- **Unbounded selects are silently capped** by the project's max-rows setting (1,000 by default). A list without `.range()` or `.limit()` returns a truncated page with no error.

## 4. Which client runs the query (#17)

- **The anon or user client** runs under RLS as `authenticated`. **The service-role client** bypasses RLS entirely. Check every server path that uses the service-role key for its own tenant scoping, and that the key never reaches the browser.
- **Find:** `createClient(` calls with `SUPABASE_SERVICE_ROLE_KEY`, and the routes that import them.

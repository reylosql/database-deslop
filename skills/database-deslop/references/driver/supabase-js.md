# `supabase-js` stack pack

*Verified: 2026-12-11 (`@supabase/supabase-js` 2.x over PostgREST; Postgres)*

Load this pack when the repository uses `@supabase/supabase-js` or calls PostgREST directly. RLS policies for these clients are covered under [Supabase and PostgREST](../access-and-tenancy.md#supabase-and-postgrest).

## 1. No interactive transactions (#23)

Every `.from(...)` call is its own HTTP request and its own transaction, so a sequence of `await`s commits one write at a time:

```ts
// The second insert can fail after the first has committed
await supabase.from("orders").insert(order);
await supabase.from("order_items").insert(items);
```

Put writes that belong together in a Postgres function, and call it with `supabase.rpc(...)`, which runs in one transaction.

## 2. Writes that succeed silently (#22, #24)

`.upsert()` is `INSERT ... ON CONFLICT DO UPDATE`, so on its conflict path it needs an `UPDATE` policy and grant, or it fails with an RLS error. An `update` or `delete` whose rows RLS hides returns no error and changes nothing; where that matters, request `{ count: "exact" }` or `.select()` and check the result.

## 3. Values and limits (#7, #34)

`int8` and `numeric` arrive as JSON numbers, so 64-bit ids past `2^53` and high-precision decimals lose digits; return them as text (`id::text` in a view or an RPC) where precision matters. `timestamptz` arrives as a string.

The project's max-rows setting, 1,000 by default, caps every select. A list without `.range()` or `.limit()` returns a truncated page with no error.

## 4. Which client runs the query (#17)

The anon or user client runs under RLS as `authenticated`, and the service-role client bypasses RLS entirely. Every server path that uses the service-role key needs its own tenant scoping, and the key must never reach the browser.

- **Find:** `createClient(` calls with `SUPABASE_SERVICE_ROLE_KEY`, and the routes that import them.

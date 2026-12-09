-- Read-only SQLite database diagnostic.
-- NOTE: PRAGMA foreign_keys and PRAGMA busy_timeout are PER-CONNECTION settings!
-- Reading them from a separate CLI diagnostic connection does NOT tell you what
-- your Node driver (better-sqlite3, node:sqlite, @libsql/client) sets at runtime.
-- Inspect application startup code for per-connection pragmas instead.

select sqlite_version() as sqlite_version;
pragma journal_mode;
pragma foreign_key_check;

/**
 * Drops Switchboard's tables so the end-to-end run starts from a clean floor.
 * The unit tests leave waiting calls behind, and one of them would ring the
 * test's desk before the test places its own call. The app recreates and
 * seeds the tables on its first request.
 */
import pg from "pg";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("Set DATABASE_URL to a throwaway Postgres database to run the end-to-end tests.");

const pool = new pg.Pool({ connectionString: url });
const { rows } = await pool.query<{ tablename: string }>(
  "select tablename from pg_tables where schemaname = current_schema() and tablename like 'sb\\_%'",
);
if (rows.length) await pool.query(`drop table ${rows.map((r) => `"${r.tablename}"`).join(", ")} cascade`);
await pool.end();

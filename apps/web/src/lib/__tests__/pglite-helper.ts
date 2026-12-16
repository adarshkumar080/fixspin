import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

const MIGRATIONS_DIR = path.resolve(process.cwd(), "../../supabase/migrations");

/**
 * Boots an isolated in-memory PostgreSQL instance via PGlite, installs minimal
 * Supabase `auth` schema shims (`auth.users`, `auth.uid()`), and applies real
 * FixSpin SQL migrations up to `upToPrefix`.
 */
export async function bootTestPostgres(migrationFiles: string[]): Promise<PGlite> {
  const db = new PGlite();

  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS extensions;

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN BYPASSRLS;
      END IF;
    END;
    $$;

    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

    CREATE TABLE IF NOT EXISTS auth.users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text,
      raw_user_meta_data jsonb DEFAULT '{}'::jsonb
    );

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS uuid
    LANGUAGE sql
    STABLE
    AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
  `);

  for (const file of migrationFiles) {
    const sqlPath = path.join(MIGRATIONS_DIR, file);
    const sql = fs.readFileSync(sqlPath, "utf8");
    await db.exec(sql);
  }

  // Ensure authenticated role has table/execute privileges as in Supabase default grants
  await db.exec(`
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
    REVOKE ALL ON public.device_identifiers FROM anon, authenticated;
    GRANT SELECT (id, device_id, identifier_type, key_version, last4, created_at)
      ON public.device_identifiers TO authenticated;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated;
  `);

  return db;
}

export async function createTestUser(
  db: PGlite,
  args: { id: string; email: string; displayName: string; role?: string }
): Promise<void> {
  await db.query(
    `INSERT INTO auth.users (id, email, raw_user_meta_data)
     VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (id) DO NOTHING`,
    [args.id, args.email, JSON.stringify({ display_name: args.displayName })]
  );
  if (args.role && args.role !== "customer") {
    await db.query(`UPDATE public.profiles SET role = $1 WHERE id = $2`, [
      args.role,
      args.id
    ]);
  }
}

export async function asAuthenticatedUser<T>(
  db: PGlite,
  userId: string,
  fn: (tx: PGlite) => Promise<T>
): Promise<T> {
  await db.exec("BEGIN");
  try {
    await db.exec(`SET LOCAL ROLE authenticated`);
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId]);
    await db.query(`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`);
    const result = await fn(db);
    await db.exec("COMMIT");
    return result;
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
}

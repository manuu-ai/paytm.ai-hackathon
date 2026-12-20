import { readdirSync, readFileSync } from 'fs';
import { config } from './config';
import { pool, tx } from './db';
import { holdoutGroup } from './domain/experiments';

const MIGRATIONS_DIR = new URL('./migrations/', import.meta.url);

export async function migrate() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const applied = new Set(
    (await pool.query('SELECT version FROM schema_migrations')).rows.map((r) => String(r.version)),
  );

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(new URL(file, MIGRATIONS_DIR), 'utf8');
    await tx(async (c) => {
      await c.query(sql);
      await c.query('INSERT INTO schema_migrations(version) VALUES($1)', [file]);
    });
    console.log(`applied migration ${file}`);
  }

  if (config.demoMode) {
    const users = [
      ['u_aarav', 'Aarav Kumar', '+91 98••• ••210', 'en', 'Bengaluru'],
      ['u_priya', 'Priya Sharma', '+91 99••• ••874', 'hi', 'Delhi'],
      ['u_lakshmi', 'Lakshmi Gowda', '+91 97••• ••532', 'kn', 'Mysuru'],
      ['u_rohan', 'Rohan Mehta', '+91 96••• ••118', 'en', 'Mumbai'],
    ];
    for (const u of users) {
      const group = holdoutGroup(u[0]);
      await pool.query(
        'INSERT INTO users(id,name,phone_masked,language,city,experiment_group) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING',
        [...u, group],
      );
      // Keep a manual ops assignment. Otherwise restore the stable 10% bucket (Lakshmi is the seeded holdout).
      await pool.query(
        `UPDATE users SET experiment_group=$2
         WHERE id=$1
           AND experiment_group IS DISTINCT FROM $2
           AND NOT EXISTS (SELECT 1 FROM audit_log WHERE action='experiment.assigned' AND entity_id=$1)`,
        [u[0], group],
      );
      const has = await pool.query("SELECT 1 FROM consents WHERE user_id=$1 AND purpose='personalised_offers'", [u[0]]);
      if (!has.rowCount) await pool.query("INSERT INTO consents(user_id,purpose,granted) VALUES($1,'personalised_offers',$2)", [u[0], u[0] !== 'u_rohan']);
    }
  }
}

if (import.meta.main) {
  await migrate();
  console.log('migrated and seeded');
  await pool.end();
}

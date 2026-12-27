// Creates or updates every table the services need. Every statement is
// idempotent, so running it again on an up-to-date database changes nothing.
//   DATABASE_URL=... npm run db:migrate
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const FILES = [
  'apps/auth-service/db/schema.sql',
  'apps/file-service/db/schema.sql',
  'apps/file-service/db/migration_phase3.sql',
  'apps/file-service/db/migration_phase4.sql',
  'apps/file-service/db/migration_phase5.sql',
];

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const client = new Client({
    connectionString: url,
    ssl: url.includes('sslmode=require') ? { rejectUnauthorized: false } : false,
  });
  await client.connect();
  try {
    await client.query('BEGIN'); // all or nothing: never a half-migrated database
    for (const file of FILES) {
      await client.query(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));
      console.log(`applied ${file}`);
    }
    await client.query('COMMIT');
  } finally {
    await client.end();
  }
}

main().catch(err => {
  console.error(`migration failed: ${err.message}`);
  process.exit(1);
});

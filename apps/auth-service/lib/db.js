const { Pool } = require('pg');
const { createLogger } = require('@cloudstore/logger');

const logger = createLogger('auth-service');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes('sslmode=require')
    ? { rejectUnauthorized: false } : false,
});

// The server may drop an idle connection at any time (restart, pooler timeout).
// The pool replaces it, but an 'error' event nobody listens to kills the process.
pool.on('error', err => logger.warn({ err }, 'idle postgres connection lost'));

module.exports = { pool };

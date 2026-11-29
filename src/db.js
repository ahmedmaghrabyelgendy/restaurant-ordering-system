// SQLite setup: Node's built-in node:sqlite (DatabaseSync) — zero native
// dependencies, zero downloads. Opens (and creates) data/lazzeh.db and
// applies schema.sql. WAL mode + foreign keys on.
// (better-sqlite3 was the first choice, but its install fails in this
// environment: node-gyp cannot download the Node headers tarball, so the
// native build aborts. node:sqlite is the same synchronous API shape.)
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'lazzeh.db');
const SCHEMA_PATH = path.join(__dirname, '..', 'schema.sql');

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec(fs.readFileSync(SCHEMA_PATH, 'utf8'));

// Runs fn inside a transaction; rolls back on error.
function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
}

module.exports = db;
module.exports.transaction = transaction;

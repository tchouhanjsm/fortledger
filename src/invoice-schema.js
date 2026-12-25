// Proforma invoices are immutable snapshots linked to one booking.
// The same booking may have only one active proforma in this alpha release.
// Tax invoices deliberately remain disabled pending statutory validation.
export function ensureInvoiceSchema(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS invoice_sequence (
      id INTEGER PRIMARY KEY CHECK(id=1),
      last_number INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO invoice_sequence(id,last_number) VALUES(1,0);
    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY,
      booking_id INTEGER NOT NULL REFERENCES bookings(id),
      kind TEXT NOT NULL DEFAULT 'proforma' CHECK(kind='proforma'),
      number TEXT NOT NULL UNIQUE,
      snapshot TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(booking_id,kind)
    );
    CREATE INDEX IF NOT EXISTS idx_invoices_booking ON invoices(booking_id);
  `);
}

export function ensureDirectDraftSchema(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS direct_proforma_drafts (
      id INTEGER PRIMARY KEY,
      version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
      body TEXT NOT NULL CHECK(json_valid(body)),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  db.prepare('SELECT id,version,body,updated_at FROM direct_proforma_drafts LIMIT 0').all();
}
export function ensureDirectDraftRequestSchema(db){
  db.exec(`CREATE TABLE IF NOT EXISTS direct_proforma_draft_requests (
    request_id TEXT PRIMARY KEY NOT NULL,
    draft_id INTEGER NOT NULL UNIQUE REFERENCES direct_proforma_drafts(id),
    actor_id INTEGER NOT NULL,
    fingerprint TEXT NOT NULL
  )`);
  db.prepare('SELECT request_id,draft_id,actor_id,fingerprint FROM direct_proforma_draft_requests LIMIT 0').all();
  if(db.pragma('foreign_key_check(direct_proforma_draft_requests)').length)
    throw new Error('Direct proforma draft request references are inconsistent; restore a verified backup before saving drafts');
}

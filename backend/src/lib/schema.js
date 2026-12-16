const prisma = require('./prisma');

// Creates/updates the tables and columns the app needs. Safe to run on every
// boot (IF NOT EXISTS everywhere). Never use `prisma db push` for this database.
async function ensureSchema() {
  // Ensure nexus_receipts table exists (safe to run every boot)
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_receipts (
      id             TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "userId"       TEXT        NOT NULL REFERENCES nexus_users(id) ON DELETE CASCADE,
      "storeName"    TEXT        NOT NULL,
      category       TEXT        NOT NULL,
      "totalAmount"  FLOAT8      NOT NULL,
      items          JSONB       NOT NULL DEFAULT '[]',
      "pointsEarned" INTEGER     NOT NULL DEFAULT 0,
      "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  console.log('   DB: nexus_receipts table ready');

  // First/last name on users (safe to run every boot)
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_users
      ADD COLUMN IF NOT EXISTS "firstName" TEXT,
      ADD COLUMN IF NOT EXISTS "lastName"  TEXT;
  `);
  // Backfill older accounts: split the existing full name at the first space
  await prisma.$executeRawUnsafe(`
    UPDATE nexus_users
       SET "firstName" = split_part(trim(name), ' ', 1),
           "lastName"  = trim(substr(trim(name), length(split_part(trim(name), ' ', 1)) + 1))
     WHERE "firstName" IS NULL;
  `);
  console.log('   DB: nexus_users name columns ready');

  // Email verification (safe to run every boot)
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_users
      ADD COLUMN IF NOT EXISTS "emailVerified" BOOLEAN NOT NULL DEFAULT false;
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_verification_codes (
      id           TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "userId"     TEXT        NOT NULL REFERENCES nexus_users(id) ON DELETE CASCADE,
      type         TEXT        NOT NULL,
      "codeHash"   TEXT        NOT NULL,
      "expiresAt"  TIMESTAMPTZ NOT NULL,
      attempts     INTEGER     NOT NULL DEFAULT 0,
      "lastSentAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE ("userId", type)
    );
  `);
  console.log('   DB: email verification ready');

  // Stores that send receipts (Store Simulator). apiKeyHash = SHA-256 of the
  // store key; the plain key is shown once by scripts/create-store.js.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_stores (
      id           TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      name         TEXT        NOT NULL,
      category     TEXT        NOT NULL,
      "apiKeyHash" TEXT        NOT NULL UNIQUE,
      "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  // Which store sent a receipt (NULL for older/self-created receipts).
  // The FK is added by name only if missing, so it never stacks up on reboots.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_receipts ADD COLUMN IF NOT EXISTS "storeId" TEXT;
  `);
  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'nexus_receipts_storeId_fkey'
           AND conrelid = 'nexus_receipts'::regclass
      ) THEN
        ALTER TABLE nexus_receipts
          ADD CONSTRAINT "nexus_receipts_storeId_fkey"
          FOREIGN KEY ("storeId") REFERENCES nexus_stores(id) ON DELETE SET NULL;
      END IF;
    END $$;
  `);
  console.log('   DB: nexus_stores table ready');

  // Every stats/archive query filters receipts by user and date range.
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_receipts_user_created_idx
      ON nexus_receipts ("userId", "createdAt" DESC);
  `);
  console.log('   DB: nexus_receipts (userId, createdAt) index ready');

  // Full receipt lines from stores: [{ name, qty, unitPrice }]. NULL for older
  // receipts, which only have the "Milk x2" strings in items.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_receipts ADD COLUMN IF NOT EXISTS "lineItems" JSONB;
  `);
  console.log('   DB: nexus_receipts lineItems column ready');

  // Own receipts (Phase 13): source 'user' = added by the user (no points,
  // editable); 'store' = everything else. note is the user's description.
  // addedAt is when the row was written (server clock), for the per-day cap;
  // createdAt holds the purchase date. Existing rows get 'store' and now().
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_receipts ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'store';
  `);
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_receipts ADD COLUMN IF NOT EXISTS note TEXT;
  `);
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_receipts ADD COLUMN IF NOT EXISTS "addedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW();
  `);
  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'nexus_receipts_source_check'
           AND conrelid = 'nexus_receipts'::regclass
      ) THEN
        ALTER TABLE nexus_receipts
          ADD CONSTRAINT nexus_receipts_source_check CHECK (source IN ('store', 'user'));
      END IF;
    END $$;
  `);
  console.log('   DB: nexus_receipts source/note/addedAt columns ready');

  // AI insight cache: one row per user, overwritten. Used only while inputHash
  // equals the hash of today's numbers and the row is under 24 h old.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_ai_insights (
      "userId"       TEXT        PRIMARY KEY REFERENCES nexus_users(id) ON DELETE CASCADE,
      "inputHash"    TEXT        NOT NULL,
      summary        TEXT        NOT NULL,
      tip            TEXT        NOT NULL,
      model          TEXT        NOT NULL,
      "inputTokens"  INTEGER     NOT NULL DEFAULT 0,
      "outputTokens" INTEGER     NOT NULL DEFAULT 0,
      "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  console.log('   DB: nexus_ai_insights table ready');

  // Daily AI use per user and kind ('chat' | 'report' | 'report_email' | 'insight') on the
  // UTC day: the daily caps and the tokens paid.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_ai_usage (
      "userId"       TEXT    NOT NULL REFERENCES nexus_users(id) ON DELETE CASCADE,
      day            DATE    NOT NULL,
      kind           TEXT    NOT NULL,
      count          INTEGER NOT NULL DEFAULT 0,
      "inputTokens"  INTEGER NOT NULL DEFAULT 0,
      "outputTokens" INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY ("userId", day, kind)
    );
  `);
  console.log('   DB: nexus_ai_usage table ready');

  // AI text of spending reports (numbers are never stored). rangeKey is
  // '<fromUtcIso>/<toUtcIso>'.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_ai_reports (
      "userId"       TEXT        NOT NULL REFERENCES nexus_users(id) ON DELETE CASCADE,
      "rangeKey"     TEXT        NOT NULL,
      "inputHash"    TEXT        NOT NULL,
      headline       TEXT        NOT NULL,
      narrative      TEXT        NOT NULL,
      tips           JSONB       NOT NULL DEFAULT '[]'::jsonb,
      model          TEXT        NOT NULL,
      "inputTokens"  INTEGER     NOT NULL DEFAULT 0,
      "outputTokens" INTEGER     NOT NULL DEFAULT 0,
      "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("userId", "rangeKey")
    );
  `);
  console.log('   DB: nexus_ai_reports table ready');

  // Budget alert and weekly summary settings. tzOffsetMinutes is the phone's
  // offset (minutes east of UTC), saved with a budget or a setting.
  // weeklySummarySentWeek is internal: the 'YYYY-MM-DD' Sunday of the last week
  // emailed (or skipped). Neither of the last two is ever returned by the API.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_users
      ADD COLUMN IF NOT EXISTS "budgetAlertEmails"     BOOLEAN NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS "weeklySummaryEmails"   BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "tzOffsetMinutes"       INTEGER NOT NULL DEFAULT 180,
      ADD COLUMN IF NOT EXISTS "weeklySummarySentWeek" TEXT;
  `);
  console.log('   DB: nexus_users budget/alert columns ready');

  // One monthly budget per user per category (the same amount every month).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_budgets (
      "userId"       TEXT        NOT NULL REFERENCES nexus_users(id) ON DELETE CASCADE,
      category       TEXT        NOT NULL,
      "monthlyLimit" FLOAT8      NOT NULL CHECK ("monthlyLimit" > 0),
      "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("userId", category)
    );
  `);
  console.log('   DB: nexus_budgets table ready');

  // Budget alerts already sent. The primary key is the "fire once" rule: each
  // level fires at most once per category per month ('YYYY-MM', user's zone).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_budget_alerts (
      "userId"       TEXT        NOT NULL REFERENCES nexus_users(id) ON DELETE CASCADE,
      category       TEXT        NOT NULL,
      month          TEXT        NOT NULL,
      level          SMALLINT    NOT NULL CHECK (level IN (80, 100)),
      spent          FLOAT8      NOT NULL,
      "monthlyLimit" FLOAT8      NOT NULL,
      "receiptId"    TEXT,
      emailed        BOOLEAN     NOT NULL DEFAULT false,
      "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("userId", category, month, level)
    );
  `);
  console.log('   DB: nexus_budget_alerts table ready');

  // Two-step sign-in (opt-in, off for everyone by default). Only turned on with
  // a verified email; an email change turns it off again.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_users
      ADD COLUMN IF NOT EXISTS "loginTwoFactor" BOOLEAN NOT NULL DEFAULT false;
  `);
  console.log('   DB: nexus_users loginTwoFactor column ready');

  // Session version: every session token carries it ("tv"), and a password
  // change, 2FA on, an email change or "sign out everywhere" adds 1, so every
  // older token stops working. Existing users start at 0, like tokens without it.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_users
      ADD COLUMN IF NOT EXISTS "tokenVersion" INTEGER NOT NULL DEFAULT 0;
  `);
  console.log('   DB: nexus_users tokenVersion column ready');

  // Accounts created by "Continue with Google" have no password the user knows
  // (the column holds the hash of random bytes): passwordSet is false until
  // they set one with Forgot password. Every existing row has a real password.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_users
      ADD COLUMN IF NOT EXISTS "passwordSet" BOOLEAN NOT NULL DEFAULT true;
  `);
  console.log('   DB: nexus_users passwordSet column ready');

  // The language of the user's emails (Phase 14): 'en' or 'ar'. Every
  // existing row gets 'en', what it gets today. The CHECK is added by name
  // only when missing, so it never stacks up on restarts.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_users
      ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'en';
  `);
  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'nexus_users_language_check'
           AND conrelid = 'nexus_users'::regclass
      ) THEN
        ALTER TABLE nexus_users
          ADD CONSTRAINT nexus_users_language_check CHECK (language IN ('en', 'ar'));
      END IF;
    END $$;
  `);
  console.log('   DB: nexus_users language column ready');

  // Outside sign-in identities (Google now, Apple later): one row per user and
  // provider. subject is the provider's stable user id ("sub"); it and email
  // are personal data and are never returned or logged.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_auth_identities (
      id           TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "userId"     TEXT        NOT NULL REFERENCES nexus_users(id) ON DELETE CASCADE,
      provider     TEXT        NOT NULL CHECK (provider IN ('google', 'apple')),
      subject      TEXT        NOT NULL,
      email        TEXT,
      "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "lastUsedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT nexus_auth_identities_provider_subject_key UNIQUE (provider, subject),
      CONSTRAINT nexus_auth_identities_user_provider_key    UNIQUE ("userId", provider)
    );
  `);
  console.log('   DB: nexus_auth_identities table ready');

  // The address an email code was sent to, so it only verifies that address.
  // NULL for sign-in codes and for codes from before this column.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_verification_codes ADD COLUMN IF NOT EXISTS email TEXT;
  `);
  console.log('   DB: nexus_verification_codes email column ready');

  // Case-insensitive email lookups (login, "already registered"). Not unique on
  // purpose: older rows may differ only in case.
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_users_email_lower_idx ON nexus_users (lower(email));
  `);
  console.log('   DB: nexus_users lower(email) index ready');

  await ensurePosSchema();
}

// Nexus POS (Phase 16). New tables only; nothing above changes. Units: money
// in integer fils, quantities in thousandths (qtyMilli), tax in basis points.
async function ensurePosSchema() {
  // The Nexus team. keyHash = SHA-256 of the admin key (scripts/create-admin.js).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_platform_admins (
      id          TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      name        TEXT        NOT NULL,
      "keyHash"   TEXT        NOT NULL UNIQUE,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // A business on the POS. storeId links it to the nexus_stores row that
  // brands its receipts (Phase 17). code is the random sign-in business code.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_businesses (
      id                 TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      code               TEXT        NOT NULL,
      name               TEXT        NOT NULL,
      type               TEXT        NOT NULL CHECK (type IN ('retail', 'restaurant', 'services')),
      category           TEXT        NOT NULL,
      specialty          TEXT,
      status             TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended')),
      "storeId"          TEXT        NOT NULL UNIQUE REFERENCES nexus_stores(id) ON DELETE RESTRICT,
      "taxRateBp"        INTEGER     NOT NULL DEFAULT 1600 CHECK ("taxRateBp" BETWEEN 0 AND 10000),
      "pricesIncludeTax" BOOLEAN     NOT NULL DEFAULT true,
      "statusChangedAt"  TIMESTAMPTZ,
      "statusChangedBy"  TEXT        REFERENCES nexus_platform_admins(id) ON DELETE SET NULL,
      "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT nexus_businesses_code_key UNIQUE (code)
    );
  `);
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_businesses_status_created_idx
      ON nexus_businesses (status, "createdAt" DESC);
  `);

  // Owners and cashiers. username is unique per business; only owners have an
  // email (not unique: one person may own several businesses).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_business_staff (
      id              TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "businessId"    TEXT        NOT NULL REFERENCES nexus_businesses(id) ON DELETE CASCADE,
      role            TEXT        NOT NULL CHECK (role IN ('owner', 'cashier')),
      username        TEXT        NOT NULL,
      email           TEXT,
      password        TEXT        NOT NULL,
      "firstName"     TEXT        NOT NULL,
      "lastName"      TEXT        NOT NULL,
      language        TEXT        NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'ar')),
      "emailVerified" BOOLEAN     NOT NULL DEFAULT false,
      active          BOOLEAN     NOT NULL DEFAULT true,
      "tokenVersion"  INTEGER     NOT NULL DEFAULT 0,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT nexus_business_staff_username_key UNIQUE ("businessId", username),
      CONSTRAINT nexus_business_staff_id_business_key UNIQUE (id, "businessId"),
      CONSTRAINT nexus_business_staff_email_role_check CHECK ((role = 'owner') = (email IS NOT NULL))
    );
  `);
  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS nexus_business_staff_one_owner_key
      ON nexus_business_staff ("businessId") WHERE role = 'owner';
  `);

  // Owner email codes: the same shape as nexus_verification_codes, keyed by staff.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_staff_codes (
      id           TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "staffId"    TEXT        NOT NULL REFERENCES nexus_business_staff(id) ON DELETE CASCADE,
      type         TEXT        NOT NULL,
      "codeHash"   TEXT        NOT NULL,
      "expiresAt"  TIMESTAMPTZ NOT NULL,
      attempts     INTEGER     NOT NULL DEFAULT 0,
      "lastSentAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      email        TEXT,
      UNIQUE ("staffId", type)
    );
  `);

  // The catalogue. stockMilli is the cached sum of the item's ledger rows and
  // is only written in the same statement as a ledger row.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_catalog_items (
      id              TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "businessId"    TEXT        NOT NULL REFERENCES nexus_businesses(id) ON DELETE CASCADE,
      kind            TEXT        NOT NULL DEFAULT 'product' CHECK (kind IN ('product', 'menu_item', 'service')),
      name            TEXT        NOT NULL,
      category        TEXT,
      "priceFils"     INTEGER     NOT NULL CHECK ("priceFils" BETWEEN 0 AND 100000000),
      "taxRateBp"     INTEGER     CHECK ("taxRateBp" BETWEEN 0 AND 10000),
      barcode         TEXT,
      "trackStock"    BOOLEAN     NOT NULL DEFAULT true,
      "serialTracked" BOOLEAN     NOT NULL DEFAULT false,
      "stockMilli"    INTEGER     NOT NULL DEFAULT 0,
      active          BOOLEAN     NOT NULL DEFAULT true,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT nexus_catalog_items_id_business_key UNIQUE (id, "businessId"),
      CONSTRAINT nexus_catalog_items_serial_check CHECK (NOT "serialTracked" OR ("trackStock" AND kind = 'product'))
    );
  `);
  // A barcode is unique within a business (and serves the exact lookup).
  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS nexus_catalog_items_barcode_key
      ON nexus_catalog_items ("businessId", barcode) WHERE barcode IS NOT NULL;
  `);
  // Keyset paging of GET /api/pos/items: ORDER BY name, id per business and archive flag.
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_catalog_items_page_idx
      ON nexus_catalog_items ("businessId", active, name, id);
  `);
  // Catalogue search (ILIKE '%q%'). Without pg_trgm search still works, only slower.
  try {
    await prisma.$executeRawUnsafe('CREATE EXTENSION IF NOT EXISTS pg_trgm');
    await prisma.$executeRawUnsafe(`
      CREATE INDEX IF NOT EXISTS nexus_catalog_items_name_trgm_idx
        ON nexus_catalog_items USING gin (name gin_trgm_ops);
    `);
    await prisma.$executeRawUnsafe(`
      CREATE INDEX IF NOT EXISTS nexus_catalog_items_category_trgm_idx
        ON nexus_catalog_items USING gin (category gin_trgm_ops);
    `);
  } catch {
    console.log('   DB: pg_trgm not available, catalogue search runs without trigram indexes');
  }

  // Serial numbers of serial-tracked items, unique per business in any status.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_item_serials (
      id           TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "businessId" TEXT        NOT NULL,
      "itemId"     TEXT        NOT NULL,
      serial       TEXT        NOT NULL,
      status       TEXT        NOT NULL DEFAULT 'in_stock' CHECK (status IN ('in_stock', 'sold', 'removed')),
      "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT nexus_item_serials_item_fkey FOREIGN KEY ("itemId", "businessId")
        REFERENCES nexus_catalog_items (id, "businessId") ON DELETE CASCADE,
      CONSTRAINT nexus_item_serials_serial_key UNIQUE ("businessId", serial),
      CONSTRAINT nexus_item_serials_id_business_key UNIQUE (id, "businessId")
    );
  `);
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_item_serials_item_status_idx ON nexus_item_serials ("itemId", status);
  `);

  // The append-only stock ledger. Composite FKs keep every row inside one business.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_stock_movements (
      id           TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "businessId" TEXT        NOT NULL,
      "itemId"     TEXT        NOT NULL,
      kind         TEXT        NOT NULL CHECK (kind IN ('restock', 'adjustment', 'sale', 'refund', 'recipe_use')),
      "qtyMilli"   INTEGER     NOT NULL CHECK ("qtyMilli" <> 0),
      "serialId"   TEXT,
      "staffId"    TEXT        NOT NULL,
      note         TEXT        CHECK (note IS NULL OR char_length(note) <= 200),
      "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT nexus_stock_movements_item_fkey FOREIGN KEY ("itemId", "businessId")
        REFERENCES nexus_catalog_items (id, "businessId") ON DELETE CASCADE,
      CONSTRAINT nexus_stock_movements_serial_fkey FOREIGN KEY ("serialId", "businessId")
        REFERENCES nexus_item_serials (id, "businessId") ON DELETE CASCADE,
      CONSTRAINT nexus_stock_movements_staff_fkey FOREIGN KEY ("staffId", "businessId")
        REFERENCES nexus_business_staff (id, "businessId") ON DELETE CASCADE
    );
  `);
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_stock_movements_item_created_idx
      ON nexus_stock_movements ("itemId", "createdAt" DESC);
  `);
  // Ledger rows are never changed (DELETE only through the business cascade).
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION nexus_stock_movements_no_update() RETURNS trigger
      LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'nexus_stock_movements is append-only';
    END $$;
  `);
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE TRIGGER nexus_stock_movements_no_update
      BEFORE UPDATE ON nexus_stock_movements
      FOR EACH ROW EXECUTE FUNCTION nexus_stock_movements_no_update();
  `);

  // Phase 17 (POS checkout). The specialty is copied onto the receipt at sale
  // time, like storeName. Old receipts stay NULL.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_receipts ADD COLUMN IF NOT EXISTS "storeSpecialty" TEXT;
  `);
  // Bill numbers 1, 2, 3... per business; raised inside the pay statement,
  // which locks the business row.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_businesses ADD COLUMN IF NOT EXISTS "lastBillNo" INTEGER NOT NULL DEFAULT 0;
  `);

  // Bills. The FKs that point at rows a business delete also cascades to are DEFERRABLE, so the
  // cascade order doesn't matter (items and staff are never deleted otherwise). status 'open' and the refund values are reserved for Phases 18-19;
  // Phase 17 writes only 'paid' and 'cancelled'. claimCodeHash is the SHA-256
  // of the claim code (never the code itself).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_bills (
      id                 TEXT        PRIMARY KEY,
      "businessId"       TEXT        NOT NULL REFERENCES nexus_businesses(id) ON DELETE CASCADE,
      "clientId"         TEXT        NOT NULL,
      number             INTEGER     NOT NULL,
      "staffId"          TEXT        NOT NULL,
      status             TEXT        NOT NULL CHECK (status IN ('open', 'paid', 'cancelled', 'refunded', 'partly_refunded')),
      "customerId"       TEXT        REFERENCES nexus_users(id) ON DELETE SET NULL,
      "receiptId"        TEXT        REFERENCES nexus_receipts(id) ON DELETE SET NULL,
      "pricesIncludeTax" BOOLEAN     NOT NULL,
      "subtotalFils"     INTEGER     NOT NULL CHECK ("subtotalFils" >= 0),
      "taxFils"          INTEGER     NOT NULL CHECK ("taxFils" >= 0),
      "discountFils"     INTEGER     NOT NULL DEFAULT 0 CHECK ("discountFils" >= 0),
      "totalFils"        INTEGER     NOT NULL CHECK ("totalFils" >= 0 AND "totalFils" <= 100000000),
      "paymentMethod"    TEXT        CHECK ("paymentMethod" IN ('cash', 'card')),
      "tenderedFils"     INTEGER,
      "changeFils"       INTEGER,
      "claimCodeHash"    TEXT,
      "claimedAt"        TIMESTAMPTZ,
      "emailCopy"        BOOLEAN     NOT NULL DEFAULT false,
      "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT nexus_bills_staff_fkey FOREIGN KEY ("staffId", "businessId")
        REFERENCES nexus_business_staff (id, "businessId") DEFERRABLE INITIALLY DEFERRED,
      CONSTRAINT nexus_bills_client_key UNIQUE ("businessId", "clientId"),
      CONSTRAINT nexus_bills_number_key UNIQUE ("businessId", number),
      CONSTRAINT nexus_bills_id_business_key UNIQUE (id, "businessId"),
      CONSTRAINT nexus_bills_receipt_key UNIQUE ("receiptId"),
      CONSTRAINT nexus_bills_claim_key UNIQUE ("claimCodeHash"),
      CONSTRAINT nexus_bills_payment_check CHECK (status IN ('open', 'cancelled') OR "paymentMethod" IS NOT NULL),
      CONSTRAINT nexus_bills_cancel_check CHECK (status <> 'cancelled' OR "paymentMethod" IS NULL)
    );
  `);
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_bills_business_created_idx
      ON nexus_bills ("businessId", "createdAt" DESC, id);
  `);
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_bills_staff_created_idx
      ON nexus_bills ("businessId", "staffId", "createdAt" DESC, id);
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_bill_lines (
      id               TEXT    PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "businessId"     TEXT    NOT NULL,
      "billId"         TEXT    NOT NULL,
      position         INTEGER NOT NULL,
      kind             TEXT    NOT NULL DEFAULT 'item' CHECK (kind IN ('item', 'credit')),
      "itemId"         TEXT,
      name             TEXT    NOT NULL,
      "qtyMilli"       INTEGER NOT NULL CHECK ("qtyMilli" > 0),
      "maxQtyMilli"    INTEGER NOT NULL,
      "unitPriceFils"  INTEGER NOT NULL,
      "taxRateBp"      INTEGER NOT NULL,
      "lineTotalFils"  INTEGER NOT NULL,
      "serialId"       TEXT,
      voided           BOOLEAN NOT NULL DEFAULT false,
      CONSTRAINT nexus_bill_lines_bill_fkey FOREIGN KEY ("billId", "businessId")
        REFERENCES nexus_bills (id, "businessId") ON DELETE CASCADE,
      CONSTRAINT nexus_bill_lines_item_fkey FOREIGN KEY ("itemId", "businessId")
        REFERENCES nexus_catalog_items (id, "businessId") DEFERRABLE INITIALLY DEFERRED,
      CONSTRAINT nexus_bill_lines_serial_fkey FOREIGN KEY ("serialId", "businessId")
        REFERENCES nexus_item_serials (id, "businessId") DEFERRABLE INITIALLY DEFERRED,
      CONSTRAINT nexus_bill_lines_position_key UNIQUE ("billId", position),
      CONSTRAINT nexus_bill_lines_item_check CHECK (kind <> 'item' OR "itemId" IS NOT NULL),
      CONSTRAINT nexus_bill_lines_max_check CHECK ("maxQtyMilli" >= "qtyMilli")
    );
  `);
  // Each sale movement points at its bill (Phase 19 refunds). Adding a column
  // is not an UPDATE, so the append-only trigger doesn't fire.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_stock_movements ADD COLUMN IF NOT EXISTS "billId" TEXT;
  `);
  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'nexus_stock_movements_bill_fkey' AND conrelid = 'nexus_stock_movements'::regclass
      ) THEN
        ALTER TABLE nexus_stock_movements
          ADD CONSTRAINT nexus_stock_movements_bill_fkey FOREIGN KEY ("billId", "businessId")
          REFERENCES nexus_bills (id, "businessId") DEFERRABLE INITIALLY DEFERRED;
      END IF;
    END $$;
  `);
  // Phase 18 (per-business loyalty). The earn rule sits on the business; rewards, one balance per
  // business and customer, and an append-only points ledger are new tables. No existing row changes.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_businesses
      ADD COLUMN IF NOT EXISTS "loyaltyEarnPoints" INTEGER NOT NULL DEFAULT 1 CHECK ("loyaltyEarnPoints" BETWEEN 0 AND 1000),
      ADD COLUMN IF NOT EXISTS "loyaltyEarnPerJd"  INTEGER NOT NULL DEFAULT 1 CHECK ("loyaltyEarnPerJd" BETWEEN 1 AND 1000);
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_rewards (
      id           TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "businessId" TEXT        NOT NULL REFERENCES nexus_businesses(id) ON DELETE CASCADE,
      kind         TEXT        NOT NULL,
      "pointsCost" INTEGER     NOT NULL CHECK ("pointsCost" BETWEEN 1 AND 1000000),
      "valueFils"  INTEGER     CHECK ("valueFils" BETWEEN 1 AND 100000000),
      "itemId"     TEXT,
      active       BOOLEAN     NOT NULL DEFAULT true,
      "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT nexus_rewards_id_business_key UNIQUE (id, "businessId"),
      CONSTRAINT nexus_rewards_item_fkey FOREIGN KEY ("itemId", "businessId")
        REFERENCES nexus_catalog_items (id, "businessId") DEFERRABLE INITIALLY DEFERRED,
      CONSTRAINT nexus_rewards_kind_check CHECK (
        (kind = 'credit' AND "valueFils" IS NOT NULL AND "itemId" IS NULL)
        OR (kind = 'item' AND "itemId" IS NOT NULL AND "valueFils" IS NULL))
    );
  `);
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_rewards_business_idx ON nexus_rewards ("businessId", active, "pointsCost");
  `);
  // balance is the cached sum of the account's entries, written only in the same statement as an entry.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_loyalty_accounts (
      "businessId" TEXT        NOT NULL REFERENCES nexus_businesses(id) ON DELETE CASCADE,
      "userId"     TEXT        NOT NULL REFERENCES nexus_users(id) ON DELETE CASCADE,
      balance      INTEGER     NOT NULL DEFAULT 0 CHECK (balance >= 0),
      "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("businessId", "userId")
    );
  `);
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_loyalty_accounts_user_idx ON nexus_loyalty_accounts ("userId", "updatedAt" DESC);
  `);
  // No FK here is ON DELETE SET NULL (S58): that would be an UPDATE, and the trigger below refuses updates.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_loyalty_entries (
      id           TEXT        PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "businessId" TEXT        NOT NULL,
      "userId"     TEXT        NOT NULL,
      kind         TEXT        NOT NULL CHECK (kind IN ('earn', 'redeem', 'refund')),
      points       INTEGER     NOT NULL CHECK (points <> 0),
      "billId"     TEXT,
      "rewardId"   TEXT,
      "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT nexus_loyalty_entries_account_fkey FOREIGN KEY ("businessId", "userId")
        REFERENCES nexus_loyalty_accounts ("businessId", "userId") ON DELETE CASCADE,
      CONSTRAINT nexus_loyalty_entries_bill_fkey FOREIGN KEY ("billId", "businessId")
        REFERENCES nexus_bills (id, "businessId") DEFERRABLE INITIALLY DEFERRED,
      CONSTRAINT nexus_loyalty_entries_reward_fkey FOREIGN KEY ("rewardId", "businessId")
        REFERENCES nexus_rewards (id, "businessId") DEFERRABLE INITIALLY DEFERRED
    );
  `);
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_loyalty_entries_business_created_idx
      ON nexus_loyalty_entries ("businessId", "createdAt" DESC);
  `);
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_loyalty_entries_bill_idx ON nexus_loyalty_entries ("billId");
  `);
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION nexus_loyalty_entries_no_update() RETURNS trigger
      LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'nexus_loyalty_entries is append-only';
    END $$;
  `);
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE TRIGGER nexus_loyalty_entries_no_update
      BEFORE UPDATE ON nexus_loyalty_entries
      FOR EACH ROW EXECUTE FUNCTION nexus_loyalty_entries_no_update();
  `);
  // The reward, the customer's approval and the points on a bill. Old rows hold NULL / 0 and pass every CHECK.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_bills
      ADD COLUMN IF NOT EXISTS "rewardId"       TEXT,
      ADD COLUMN IF NOT EXISTS "loyaltySpent"   INTEGER NOT NULL DEFAULT 0 CHECK ("loyaltySpent" >= 0),
      ADD COLUMN IF NOT EXISTS "loyaltyEarned"  INTEGER NOT NULL DEFAULT 0 CHECK ("loyaltyEarned" >= 0),
      ADD COLUMN IF NOT EXISTS approval         TEXT CHECK (approval IN ('pending', 'approved', 'declined')),
      ADD COLUMN IF NOT EXISTS "approvalUntil"  TIMESTAMPTZ;
  `);
  const billChecks = {
    nexus_bills_reward_fkey: `FOREIGN KEY ("rewardId", "businessId") REFERENCES nexus_rewards (id, "businessId") DEFERRABLE INITIALLY DEFERRED`,
    nexus_bills_reward_check: `CHECK (("rewardId" IS NULL) = (approval IS NULL) AND (approval IS NULL) = ("approvalUntil" IS NULL)
      AND ("rewardId" IS NULL) = ("loyaltySpent" = 0))`,
    nexus_bills_open_check: `CHECK (status <> 'open' OR approval IS NOT NULL)`,
    nexus_bills_paid_reward_check: `CHECK (status <> 'paid' OR approval IS NULL OR approval = 'approved')`,
  };
  for (const [name, def] of Object.entries(billChecks)) {
    await prisma.$executeRawUnsafe(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${name}' AND conrelid = 'nexus_bills'::regclass) THEN
          ALTER TABLE nexus_bills ADD CONSTRAINT ${name} ${def};
        END IF;
      END $$;
    `);
  }
  // Two partial indexes for open bills: the S56 check and the app's request list.
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_bills_open_customer_idx ON nexus_bills ("businessId", "customerId") WHERE status = 'open';
  `);
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_bills_open_user_idx ON nexus_bills ("customerId") WHERE status = 'open';
  `);
  // Phase 19 (refunds, low-stock level). Additive; old rows hold 0 / NULL and pass every CHECK.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_bills ADD COLUMN IF NOT EXISTS "refundedFils" INTEGER NOT NULL DEFAULT 0;
  `);
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_bill_lines ADD COLUMN IF NOT EXISTS "refundedQtyMilli" INTEGER NOT NULL DEFAULT 0;
  `);
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_receipts ADD COLUMN IF NOT EXISTS "refundedAmount" DOUBLE PRECISION NOT NULL DEFAULT 0;
  `);
  // Extra 4: reminder dates (a plain day, no time zone). NULL = none set.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_receipts
      ADD COLUMN IF NOT EXISTS "returnBy" DATE,
      ADD COLUMN IF NOT EXISTS "warrantyUntil" DATE;
  `);
  // Extra 4: the points history of one user at one shop (the existing indexes don't start with the user).
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_loyalty_entries_user_business_created_idx
      ON nexus_loyalty_entries ("userId", "businessId", "createdAt" DESC);
  `);
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_catalog_items ADD COLUMN IF NOT EXISTS "lowStockMilli" INTEGER;
  `);
  // Phase 24: Open Food Facts photo URL; NULL = none. The host allowlist lives in parseItem (S110).
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_catalog_items ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;
  `);
  // Extra 2: the owner's quick-button flag. Every existing item stays a non-favourite.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_catalog_items ADD COLUMN IF NOT EXISTS favourite BOOLEAN NOT NULL DEFAULT false;
  `);
  // No FK on nexus_bill_refunds may be ON DELETE SET NULL, staffId included (S68): that would be an UPDATE,
  // and the trigger below refuses updates. A DELETE only happens through the business or bill cascade.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_bill_refunds (
      id                 TEXT        PRIMARY KEY,
      "businessId"       TEXT        NOT NULL REFERENCES nexus_businesses(id) ON DELETE CASCADE,
      "billId"           TEXT        NOT NULL,
      "clientId"         TEXT        NOT NULL,
      "staffId"          TEXT        NOT NULL,
      "amountFils"       INTEGER     NOT NULL CHECK ("amountFils" BETWEEN 0 AND 100000000),
      "loyaltyDelta"     INTEGER     NOT NULL DEFAULT 0,
      "nexusPointsTaken" INTEGER     NOT NULL DEFAULT 0 CHECK ("nexusPointsTaken" >= 0),
      "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT nexus_bill_refunds_bill_fkey FOREIGN KEY ("billId", "businessId")
        REFERENCES nexus_bills (id, "businessId") ON DELETE CASCADE,
      CONSTRAINT nexus_bill_refunds_staff_fkey FOREIGN KEY ("staffId", "businessId")
        REFERENCES nexus_business_staff (id, "businessId") DEFERRABLE INITIALLY DEFERRED,
      CONSTRAINT nexus_bill_refunds_client_key UNIQUE ("businessId", "clientId"),
      CONSTRAINT nexus_bill_refunds_id_bill_business_key UNIQUE (id, "billId", "businessId")
    );
  `);
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_bill_refunds_business_created_idx ON nexus_bill_refunds ("businessId", "createdAt" DESC);
  `);
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_bill_refunds_bill_idx ON nexus_bill_refunds ("billId");
  `);
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION nexus_bill_refunds_no_update() RETURNS trigger
      LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'nexus_bill_refunds is append-only';
    END $$;
  `);
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE TRIGGER nexus_bill_refunds_no_update
      BEFORE UPDATE ON nexus_bill_refunds
      FOR EACH ROW EXECUTE FUNCTION nexus_bill_refunds_no_update();
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_bill_refund_lines (
      "refundId"   TEXT    NOT NULL,
      "businessId" TEXT    NOT NULL,
      "billId"     TEXT    NOT NULL,
      position     INTEGER NOT NULL,
      "qtyMilli"   INTEGER NOT NULL CHECK ("qtyMilli" > 0),
      PRIMARY KEY ("refundId", position),
      CONSTRAINT nexus_bill_refund_lines_refund_fkey FOREIGN KEY ("refundId", "billId", "businessId")
        REFERENCES nexus_bill_refunds (id, "billId", "businessId") ON DELETE CASCADE,
      CONSTRAINT nexus_bill_refund_lines_line_fkey FOREIGN KEY ("billId", position)
        REFERENCES nexus_bill_lines ("billId", position) ON DELETE CASCADE
    );
  `);
  // Extra 2: refund reason; NULL for refunds made before it. Adding a column is not an UPDATE, so the trigger stays.
  await prisma.$executeRawUnsafe(`
    ALTER TABLE nexus_bill_refunds ADD COLUMN IF NOT EXISTS reason TEXT;
  `);
  const phase19Checks = [
    ['nexus_bills', 'nexus_bills_refunded_check', `CHECK ("refundedFils" BETWEEN 0 AND "totalFils")`],
    ['nexus_bills', 'nexus_bills_refund_status_check', `CHECK ("refundedFils" = 0 OR status IN ('partly_refunded', 'refunded'))`],
    ['nexus_bill_lines', 'nexus_bill_lines_refunded_check', `CHECK ("refundedQtyMilli" BETWEEN 0 AND "qtyMilli")`],
    ['nexus_receipts', 'nexus_receipts_refunded_check', `CHECK ("refundedAmount" >= 0 AND "refundedAmount" <= "totalAmount" + 0.0005)`],
    ['nexus_bill_refunds', 'nexus_bill_refunds_reason_check', `CHECK (reason IS NULL OR reason IN ('damaged', 'wrong_item', 'changed_mind', 'other'))`],
    ['nexus_catalog_items', 'nexus_catalog_items_low_check', `CHECK ("lowStockMilli" IS NULL OR "lowStockMilli" BETWEEN 0 AND 1000000000)`],
  ];
  for (const [table, name, def] of phase19Checks) {
    await prisma.$executeRawUnsafe(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${name}' AND conrelid = '${table}'::regclass) THEN
          ALTER TABLE ${table} ADD CONSTRAINT ${name} ${def};
        END IF;
      END $$;
    `);
  }
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_catalog_items_low_idx ON nexus_catalog_items ("businessId", "stockMilli")
      WHERE "lowStockMilli" IS NOT NULL AND active AND "trackStock";
  `);
  // Phase 20: recipes. Both items live in one business (composite FKs); the kinds are checked by the save statement.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_recipe_lines (
      "businessId"  TEXT        NOT NULL REFERENCES nexus_businesses(id) ON DELETE CASCADE,
      "menuItemId"  TEXT        NOT NULL,
      "stockItemId" TEXT        NOT NULL,
      "qtyMilli"    INTEGER     NOT NULL CHECK ("qtyMilli" BETWEEN 1 AND 100000000),
      "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("menuItemId", "stockItemId"),
      CONSTRAINT nexus_recipe_lines_menu_fkey FOREIGN KEY ("menuItemId", "businessId")
        REFERENCES nexus_catalog_items (id, "businessId") ON DELETE CASCADE,
      CONSTRAINT nexus_recipe_lines_stock_fkey FOREIGN KEY ("stockItemId", "businessId")
        REFERENCES nexus_catalog_items (id, "businessId") ON DELETE CASCADE,
      CONSTRAINT nexus_recipe_lines_self_check CHECK ("menuItemId" <> "stockItemId")
    );
  `);
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS nexus_recipe_lines_stock_idx ON nexus_recipe_lines ("stockItemId");
  `);
  // A menu item never holds stock (its recipe does). The UPDATE clears any stray row so the ADD can't stop the server.
  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint
                      WHERE conname = 'nexus_catalog_items_menu_stock_check'
                        AND conrelid = 'nexus_catalog_items'::regclass) THEN
        UPDATE nexus_catalog_items SET "trackStock" = false WHERE kind = 'menu_item' AND "trackStock";
        ALTER TABLE nexus_catalog_items
          ADD CONSTRAINT nexus_catalog_items_menu_stock_check CHECK (kind <> 'menu_item' OR NOT "trackStock");
      END IF;
    END $$;
  `);
  // A service never holds stock. Same guarded pattern as the menu CHECK above.
  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint
                      WHERE conname = 'nexus_catalog_items_service_stock_check'
                        AND conrelid = 'nexus_catalog_items'::regclass) THEN
        UPDATE nexus_catalog_items SET "trackStock" = false WHERE kind = 'service' AND "trackStock";
        ALTER TABLE nexus_catalog_items
          ADD CONSTRAINT nexus_catalog_items_service_stock_check CHECK (kind <> 'service' OR NOT "trackStock");
      END IF;
    END $$;
  `);
  // Phase 22: daily business AI use per business and kind ('biz_chat' | 'biz_report') on the UTC day.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_business_ai_usage (
      "businessId"   TEXT    NOT NULL REFERENCES nexus_businesses(id) ON DELETE CASCADE,
      day            DATE    NOT NULL,
      kind           TEXT    NOT NULL,
      count          INTEGER NOT NULL DEFAULT 0,
      "inputTokens"  INTEGER NOT NULL DEFAULT 0,
      "outputTokens" INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY ("businessId", day, kind)
    );
  `);
  // Extra 3 (additive). nexus_bills."discountFils" is the points-reward credit; the sale discount has its own names.
  await prisma.$executeRawUnsafe(`ALTER TABLE nexus_businesses ADD COLUMN IF NOT EXISTS "cashierDiscountMaxBp" INTEGER NOT NULL DEFAULT 0;`);
  await prisma.$executeRawUnsafe(`ALTER TABLE nexus_bills ADD COLUMN IF NOT EXISTS "saleDiscountFils" INTEGER NOT NULL DEFAULT 0;`);
  await prisma.$executeRawUnsafe(`ALTER TABLE nexus_bill_lines ADD COLUMN IF NOT EXISTS "itemDiscountFils" INTEGER NOT NULL DEFAULT 0;`);
  await prisma.$executeRawUnsafe(`ALTER TABLE nexus_bill_lines ADD COLUMN IF NOT EXISTS "billDiscountFils" INTEGER NOT NULL DEFAULT 0;`);
  // Like refunds: staffId is a DEFERRABLE FK with no SET NULL, and a trigger refuses UPDATE (S150).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS nexus_cash_counts (
      id                 TEXT        PRIMARY KEY,
      "businessId"       TEXT        NOT NULL REFERENCES nexus_businesses(id) ON DELETE CASCADE,
      "clientId"         TEXT        NOT NULL,
      number             INTEGER     NOT NULL,
      "staffId"          TEXT        NOT NULL,
      "sinceAt"          TIMESTAMPTZ NOT NULL,
      "openingFils"      INTEGER     NOT NULL CHECK ("openingFils" BETWEEN 0 AND 100000000),
      "countedFils"      INTEGER     NOT NULL CHECK ("countedFils" BETWEEN 0 AND 100000000),
      "salesFils"        BIGINT      NOT NULL,
      "refundFils"       BIGINT      NOT NULL,
      "salesTotalFils"   BIGINT      NOT NULL,
      "refundTotalFils"  BIGINT      NOT NULL,
      "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT nexus_cash_counts_staff_fkey FOREIGN KEY ("staffId", "businessId")
        REFERENCES nexus_business_staff (id, "businessId") DEFERRABLE INITIALLY DEFERRED,
      CONSTRAINT nexus_cash_counts_client_key UNIQUE ("businessId", "clientId"),
      CONSTRAINT nexus_cash_counts_number_key UNIQUE ("businessId", number)
    );
  `);
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION nexus_cash_counts_no_update() RETURNS trigger
      LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'nexus_cash_counts is append-only';
    END $$;
  `);
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE TRIGGER nexus_cash_counts_no_update
      BEFORE UPDATE ON nexus_cash_counts
      FOR EACH ROW EXECUTE FUNCTION nexus_cash_counts_no_update();
  `);
  const extra3Checks = [
    ['nexus_businesses', 'nexus_businesses_cashier_discount_check', `CHECK ("cashierDiscountMaxBp" BETWEEN 0 AND 10000)`],
    ['nexus_bills', 'nexus_bills_sale_discount_check', `CHECK ("saleDiscountFils" BETWEEN 0 AND "subtotalFils")`],
    ['nexus_bill_lines', 'nexus_bill_lines_discount_check', `CHECK ("itemDiscountFils" >= 0 AND "billDiscountFils" >= 0
      AND (kind <> 'item' OR "itemDiscountFils" + "billDiscountFils" <= "lineTotalFils"))`],
  ];
  for (const [table, name, def] of extra3Checks) {
    await prisma.$executeRawUnsafe(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${name}' AND conrelid = '${table}'::regclass) THEN
          ALTER TABLE ${table} ADD CONSTRAINT ${name} ${def};
        END IF;
      END $$;
    `);
  }
  console.log('   DB: POS tables ready');
}

module.exports = { ensureSchema };

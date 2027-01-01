export interface SampleSchema {
  id: string;
  name: string;
  description: string;
  short: string;
  ddl: string;
}

export const SAMPLE_SCHEMAS: SampleSchema[] = [
  {
    id: "ecommerce",
    name: "E-Commerce Star Schema",
    description: "Orders fact with customer, product, date and store dimensions.",
    short: "Star schema",
    ddl: `-- E-Commerce star schema: one fact, four dimensions
CREATE TABLE dim_customer (
  customer_id   INTEGER PRIMARY KEY,
  customer_name VARCHAR(120) NOT NULL,
  email         VARCHAR(200),
  country       VARCHAR(2),
  city          VARCHAR(80),
  segment       VARCHAR(20) COMMENT 'consumer, small_business or enterprise',
  signup_date   DATE
);

CREATE TABLE dim_product (
  product_id   INTEGER PRIMARY KEY,
  product_name VARCHAR(150) NOT NULL,
  category     VARCHAR(50),
  brand        VARCHAR(50),
  unit_price   DECIMAL(10,2),
  is_active    BOOLEAN
);

CREATE TABLE dim_store (
  store_id   INTEGER PRIMARY KEY,
  store_name VARCHAR(100),
  channel    VARCHAR(20) COMMENT 'web, app or retail',
  region     VARCHAR(30)
);

CREATE TABLE dim_date (
  date_key    DATE PRIMARY KEY,
  year        INTEGER,
  quarter     INTEGER,
  month       INTEGER,
  day_of_week VARCHAR(10),
  is_weekend  BOOLEAN
);

CREATE TABLE fact_orders (
  order_id     INTEGER PRIMARY KEY,
  order_date   DATE NOT NULL REFERENCES dim_date(date_key),
  customer_id  INTEGER NOT NULL REFERENCES dim_customer(customer_id),
  product_id   INTEGER NOT NULL REFERENCES dim_product(product_id),
  store_id     INTEGER REFERENCES dim_store(store_id),
  quantity     INTEGER,
  amount       DECIMAL(12,2) COMMENT 'Net order value after discount',
  discount     DECIMAL(10,2),
  status       VARCHAR(20) COMMENT 'placed, shipped, delivered, returned, cancelled',
  created_at   TIMESTAMP
);`,
  },
  {
    id: "saas",
    name: "SaaS Events",
    description: "Accounts, users, subscriptions and a product events stream.",
    short: "Product events",
    ddl: `-- SaaS product analytics: accounts, users, plans and event stream
CREATE TABLE accounts (
  account_id   INTEGER PRIMARY KEY,
  account_name VARCHAR(120) NOT NULL,
  industry     VARCHAR(50),
  country      VARCHAR(2),
  created_at   TIMESTAMP
);

CREATE TABLE users (
  user_id     INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(account_id),
  email       VARCHAR(200),
  role        VARCHAR(20) COMMENT 'admin, member or viewer',
  signup_at   TIMESTAMP,
  last_seen_at TIMESTAMP
);

CREATE TABLE subscriptions (
  subscription_id INTEGER PRIMARY KEY,
  account_id      INTEGER NOT NULL REFERENCES accounts(account_id),
  plan            VARCHAR(20) COMMENT 'free, starter, pro or enterprise',
  mrr             DECIMAL(10,2),
  status          VARCHAR(20) COMMENT 'trialing, active, past_due, canceled',
  started_at      DATE,
  canceled_at     DATE
);

CREATE TABLE events (
  event_id    BIGINT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(user_id),
  event_name  VARCHAR(50) COMMENT 'login, page_view, feature_used, invite_sent, export, upgrade_clicked',
  event_at    TIMESTAMP NOT NULL,
  platform    VARCHAR(20),
  session_id  VARCHAR(40),
  properties  JSON
);`,
  },
  {
    id: "fintech",
    name: "FinTech Ledger",
    description: "Double-entry ledger with customers, accounts, transactions and entries.",
    short: "Double-entry",
    ddl: `-- FinTech double-entry ledger
CREATE TABLE customers (
  customer_id   INTEGER PRIMARY KEY,
  full_name     VARCHAR(120) NOT NULL,
  email         VARCHAR(200),
  country       VARCHAR(2),
  kyc_status    VARCHAR(20) COMMENT 'pending, verified, rejected',
  risk_score    INTEGER,
  created_at    TIMESTAMP
);

CREATE TABLE ledger_accounts (
  account_id    INTEGER PRIMARY KEY,
  customer_id   INTEGER REFERENCES customers(customer_id),
  account_type  VARCHAR(20) COMMENT 'checking, savings, credit, wallet',
  currency      VARCHAR(3),
  opened_at     DATE,
  balance       DECIMAL(14,2)
);

CREATE TABLE transactions (
  transaction_id INTEGER PRIMARY KEY,
  account_id     INTEGER NOT NULL REFERENCES ledger_accounts(account_id),
  txn_type       VARCHAR(20) COMMENT 'deposit, withdrawal, transfer, card_payment, fee, refund',
  amount         DECIMAL(14,2) NOT NULL,
  currency       VARCHAR(3),
  status         VARCHAR(20) COMMENT 'pending, posted, reversed, failed',
  merchant       VARCHAR(80),
  created_at     TIMESTAMP NOT NULL
);

CREATE TABLE ledger_entries (
  entry_id       INTEGER PRIMARY KEY,
  transaction_id INTEGER NOT NULL REFERENCES transactions(transaction_id),
  account_id     INTEGER NOT NULL REFERENCES ledger_accounts(account_id),
  direction      VARCHAR(6) COMMENT 'debit or credit',
  amount         DECIMAL(14,2) NOT NULL,
  posted_at      TIMESTAMP
);`,
  },
  {
    id: "logistics",
    name: "Logistics TMS",
    description: "Carriers, facilities, loads, shipments, EDI 214 status events, freight invoices and a live tracking table.",
    short: "TMS and EDI",
    ddl: `-- Logistics / TMS: loads planned on carriers, shipments on loads,
-- EDI 214 status events and carrier freight invoices
CREATE TABLE carriers (
  carrier_id    INTEGER PRIMARY KEY,
  carrier_name  VARCHAR(100) NOT NULL,
  scac          VARCHAR(4) NOT NULL,
  mode          VARCHAR(12) COMMENT 'TL, LTL, parcel or intermodal',
  is_active     BOOLEAN
);

CREATE TABLE facilities (
  facility_id   INTEGER PRIMARY KEY,
  facility_name VARCHAR(100),
  facility_type VARCHAR(12) COMMENT 'plant, dc, store, port or cross_dock',
  city          VARCHAR(80),
  country       VARCHAR(2)
);

CREATE TABLE loads (
  load_id            INTEGER PRIMARY KEY,
  carrier_id         INTEGER NOT NULL REFERENCES carriers(carrier_id),
  origin_facility_id INTEGER NOT NULL REFERENCES facilities(facility_id),
  dest_facility_id   INTEGER NOT NULL REFERENCES facilities(facility_id),
  equipment_type     VARCHAR(12) COMMENT 'dry_van, reefer, flatbed or container',
  load_status        VARCHAR(12) COMMENT 'tendered, accepted, in_transit, delivered or cancelled',
  planned_pickup_at  TIMESTAMP NOT NULL,
  planned_delivery_at TIMESTAMP,
  total_weight_kg    DECIMAL(10,1),
  distance_km        DECIMAL(8,1)
);

CREATE TABLE shipments (
  shipment_id    INTEGER PRIMARY KEY,
  load_id        INTEGER REFERENCES loads(load_id),
  order_ref      VARCHAR(20) NOT NULL,
  pallet_count   INTEGER,
  weight_kg      DECIMAL(10,1),
  freight_charge DECIMAL(12,2),
  created_at     TIMESTAMP NOT NULL
);

CREATE TABLE shipment_events (
  event_id        INTEGER PRIMARY KEY,
  shipment_id     INTEGER NOT NULL REFERENCES shipments(shipment_id),
  edi_status_code VARCHAR(2) COMMENT 'X3, AF, X6, X1 or D1',
  reason_code     VARCHAR(2) COMMENT 'NS, AG, BG, AH or AM',
  event_at        TIMESTAMP NOT NULL,
  city            VARCHAR(80)
);

CREATE TABLE freight_invoices (
  invoice_id         INTEGER PRIMARY KEY,
  load_id            INTEGER NOT NULL REFERENCES loads(load_id),
  carrier_id         INTEGER NOT NULL REFERENCES carriers(carrier_id),
  invoice_date       DATE NOT NULL,
  linehaul_amount    DECIMAL(12,2),
  fuel_surcharge     DECIMAL(10,2),
  accessorial_amount DECIMAL(10,2),
  total_amount       DECIMAL(12,2),
  audit_status       VARCHAR(10) COMMENT 'pending, approved, disputed or paid'
);

CREATE TABLE shipment_tracking (
  shipment_id      INTEGER PRIMARY KEY REFERENCES shipments(shipment_id),
  order_ref        VARCHAR(20),
  carrier_name     VARCHAR(100),
  equipment_type   VARCHAR(12) COMMENT 'dry_van, reefer, flatbed or container',
  last_status_code VARCHAR(2) COMMENT 'X3, AF, X6, X1 or D1',
  last_city        VARCHAR(80),
  last_event_at    TIMESTAMP NOT NULL,
  is_delivered     BOOLEAN
);`,
  },
];

/** A deliberately messy orders file for the profiler. */
export function dirtyOrdersCSV(): string {
  const rnd = mulberry32(7);
  const countries = ["IN", "in", "US", "United States", "GB", "DE", " IN", "SG", ""];
  const statuses = ["delivered", "shipped", "Delivered", "cancelled", "returned", "placed", "N/A"];
  const lines = ["order_id,customer_email,order_date,country,quantity,amount,status,coupon_code"];
  const start = Date.UTC(2026, 9, 1);
  let id = 1000;
  for (let i = 0; i < 420; i++) {
    id++;
    let day = Math.floor(rnd() * 90);
    // a sudden 9-day gap in the middle of November
    if (day >= 40 && day < 49) day += 9;
    const d = new Date(start + day * 86400000).toISOString().slice(0, 10);
    const email = rnd() < 0.06 ? "" : `user${Math.floor(rnd() * 160)}@${rnd() < 0.5 ? "gmail.com" : "example.com"}`;
    let qty: string = String(1 + Math.floor(rnd() * 4));
    if (rnd() < 0.02) qty = "-1";
    let amount: string = (rnd() * 4000 + 99).toFixed(2);
    if (rnd() < 0.03) amount = "N/A";
    if (rnd() < 0.01) amount = "250000.00";
    const country = countries[Math.floor(rnd() * countries.length)];
    const status = statuses[Math.floor(rnd() * statuses.length)];
    const coupon = rnd() < 0.85 ? "" : `SAVE${[10, 15, 20][Math.floor(rnd() * 3)]}`;
    const dateOut = rnd() < 0.02 ? d.split("-").reverse().join("/") : d; // mixed date formats
    lines.push([id, email, dateOut, country.includes(" ") ? `"${country}"` : country, qty, amount, status, coupon].join(","));
    if (rnd() < 0.03) lines.push([id, email, d, country, qty, amount, status, coupon].join(",")); // duplicate key
  }
  return lines.join("\n");
}

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

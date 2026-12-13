import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { OrderDetails } from '../orderDetails.js'
import type { Order, OrderStatus, Settlement } from '../stellar/escrow.js'

export type Role = 'buyer' | 'farmer' | 'arbiter'
export type IndexedOrder = Order & { role: Role }

/** Orders in these states can never change again, so they never need re-reading. */
const TERMINAL: OrderStatus[] = ['Released', 'Refunded', 'Resolved']

/** An order seen from its farmer; `settledToFarmer` is set only for a settled dispute whose split is known. */
export type FarmerOrder = Order & { settledToFarmer: string | null }

const CONTRACT_KEY = 'contract_id'

/**
 * A local, rebuildable copy of every order, so "which orders am I part of?" doesn't need a
 * chain scan. The contract stays the source of truth: delete the database and the indexer
 * rebuilds it. The one exception is the order details (crop, quantity, notes), which exist only
 * here. Uses Node's built-in SQLite, so there is no native module to install.
 */
export class OrderIndex {
  private db: DatabaseSync

  constructor(path = ':memory:') {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS orders (
        id      INTEGER PRIMARY KEY,
        buyer   TEXT NOT NULL,
        farmer  TEXT NOT NULL,
        arbiter TEXT NOT NULL,
        status  TEXT NOT NULL,
        json    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS orders_buyer   ON orders (buyer);
      CREATE INDEX IF NOT EXISTS orders_farmer  ON orders (farmer);
      CREATE INDEX IF NOT EXISTS orders_arbiter ON orders (arbiter);
      CREATE TABLE IF NOT EXISTS settlements (
        order_id      INTEGER PRIMARY KEY,
        farmer_amount TEXT NOT NULL,
        buyer_amount  TEXT NOT NULL
      );
      -- Not a cache, so keyed by contract and never dropped: order ids restart on every deployment.
      CREATE TABLE IF NOT EXISTS order_details (
        contract_id TEXT NOT NULL,
        order_id    INTEGER NOT NULL,
        json        TEXT NOT NULL,
        PRIMARY KEY (contract_id, order_id)
      );
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `)
  }

  /**
   * Ties the index to one contract. Order ids restart at 1 on every deployment, so rows from
   * another contract would be listed as if they were this one's: they are dropped, and the
   * indexer rebuilds from the chain. An index from before this was recorded is rebuilt too.
   * Returns how many orders were dropped.
   */
  useContract(contractId: string): number {
    if (this.getMeta(CONTRACT_KEY) === contractId) return 0
    const dropped = this.count()
    this.db.exec('BEGIN')
    try {
      this.db.exec('DELETE FROM orders; DELETE FROM settlements; DELETE FROM meta')
      this.setMeta(CONTRACT_KEY, contractId)
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
    return dropped
  }

  /** Inserts the order, or replaces it with its newer state. */
  upsert(order: Order): void {
    this.db
      .prepare(
        `INSERT INTO orders (id, buyer, farmer, arbiter, status, json) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET status = excluded.status, json = excluded.json`,
      )
      .run(Number(order.id), order.buyer, order.farmer, order.arbiter, order.status, JSON.stringify(order))
  }

  /** Records how a dispute was paid out. Seeing the same event again changes nothing. */
  recordSettlement(settlement: Settlement): void {
    this.db
      .prepare(
        `INSERT INTO settlements (order_id, farmer_amount, buyer_amount) VALUES (?, ?, ?)
         ON CONFLICT (order_id) DO UPDATE SET farmer_amount = excluded.farmer_amount, buyer_amount = excluded.buyer_amount`,
      )
      .run(Number(settlement.orderId), settlement.farmerAmount, settlement.buyerAmount)
  }

  /** Every order this account is the farmer of, newest first, with how its dispute was split if known. */
  farmerOrders(farmer: string): FarmerOrder[] {
    const rows = this.db
      .prepare(
        `SELECT o.json AS json, s.farmer_amount AS farmerAmount FROM orders o
         LEFT JOIN settlements s ON s.order_id = o.id WHERE o.farmer = ? ORDER BY o.id DESC`,
      )
      .all(farmer) as { json: string; farmerAmount: string | null }[]
    return rows.map((row) => ({ ...(JSON.parse(row.json) as Order), settledToFarmer: row.farmerAmount }))
  }

  /** Stores what an order is for. Written once: later calls for the same order change nothing. */
  saveDetails(contractId: string, orderId: string, details: OrderDetails): void {
    this.db
      .prepare('INSERT OR IGNORE INTO order_details (contract_id, order_id, json) VALUES (?, ?, ?)')
      .run(contractId, Number(orderId), JSON.stringify(details))
  }

  details(contractId: string, orderId: string): OrderDetails | undefined {
    const row = this.db
      .prepare('SELECT json FROM order_details WHERE contract_id = ? AND order_id = ?')
      .get(contractId, Number(orderId)) as { json: string } | undefined
    return row && (JSON.parse(row.json) as OrderDetails)
  }

  get(id: number): Order | undefined {
    const row = this.db.prepare('SELECT json FROM orders WHERE id = ?').get(id) as { json: string } | undefined
    return row && (JSON.parse(row.json) as Order)
  }

  /** Highest order id seen, or 0 when empty. Order ids are sequential from 1. */
  maxId(): number {
    const row = this.db.prepare('SELECT MAX(id) AS id FROM orders').get() as { id: number | null }
    return row.id ?? 0
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n
  }

  /** Ids of orders that can still change. */
  openIds(): number[] {
    const marks = TERMINAL.map(() => '?').join(',')
    const rows = this.db.prepare(`SELECT id FROM orders WHERE status NOT IN (${marks}) ORDER BY id`).all(...TERMINAL)
    return (rows as { id: number }[]).map((r) => r.id)
  }

  /**
   * Orders the account takes part in, newest first, each tagged with the account's role. With
   * `contractId`, each also carries what the buyer said it is for, if they said.
   */
  ordersFor(party: string, limit: number, contractId?: string): IndexedOrder[] {
    const rows = this.db
      .prepare(
        `SELECT o.json AS json, d.json AS details FROM orders o
         LEFT JOIN order_details d ON d.contract_id = ?3 AND d.order_id = o.id
         WHERE o.buyer = ?1 OR o.farmer = ?1 OR o.arbiter = ?1 ORDER BY o.id DESC LIMIT ?2`,
      )
      .all(party, limit, contractId ?? null) as { json: string; details: string | null }[]
    return rows.map(({ json, details }) => {
      const order = JSON.parse(json) as Order
      const role: Role = order.buyer === party ? 'buyer' : order.farmer === party ? 'farmer' : 'arbiter'
      return { ...order, role, ...(details && { details: JSON.parse(details) as OrderDetails }) }
    })
  }

  getMeta(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined
    return row?.value
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
      .run(key, value)
  }

  close(): void {
    this.db.close()
  }
}

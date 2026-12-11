// Grain and join traps on a tiny dataset whose answers are computed by hand in the comments below.
// Ported from scripts/verify-semantic.mjs section B. Expected values do NOT come from the engine.
import { beforeAll, describe, expect, it } from 'vitest';
import * as sem from '../src/semanticEngine.js';
import { close, loadCsvWorkspace } from './helpers/workspace.js';

const WS = 'ws_grain_traps';

const FILES: Record<string, string> = {
  'sales_lines.csv': [
    'line_id,order_no,order_date,customer_id,product_id,store_id,qty,unit_price,discount_rate,status',
    'L1,A1,2025-01-05,C1,P1,S1,2,100,0.1,Delivered', // order A1 has 3 lines
    'L2,A1,2025-01-05,C1,P2,S1,1,50,0,Delivered',
    'L3,A1,2025-01-05,C1,P1,S1,1,100,0,Delivered',
    'L4,A2,2025-01-07,C1,P2,S2,4,50,0,Cancelled', // cancelled, 2 lines
    'L5,A2,2025-01-07,C1,P1,S2,1,100,0,Cancelled',
    'L6,A3,2025-02-02,C2,P1,S1,3,100,0.2,Processing', // pending-like status
    'L7,A4,2025-02-10,C2,P2,S2,2,50,0,Delivered', // customer C2 has two orders
    'L8,A4,2025-02-10,C2,P1,S2,1,100,0.5,Delivered'
  ].join('\n'),
  'customers.csv': 'customer_id,segment\nC1,Retail\nC2,Corporate\n',
  'products.csv': 'product_id,category,unit_cost\nP1,Gadgets,60\nP2,Home,20\n',
  // A1 refunded twice, cancelled A2 refunded once
  'refunds.csv': 'refund_id,order_no,refund_amount\nR1,A1,30\nR2,A1,20\nR3,A2,100\n',
  'marketing_campaigns.csv': 'campaign_row,month,store_id,channel,spend\nM1,2025-01,S1,Search,100\nM2,2025-01,S1,Social,100\nM3,2025-02,S1,Search,100\nM4,2025-01,S2,Search,200\n',
  'stock_snapshots.csv': 'snapshot_date,store_id,product_id,stock_on_hand,reorder_level\n2025-01-31,S1,P1,1,10\n2025-01-31,S1,P2,2,10\n2025-02-28,S1,P1,50,10\n2025-02-28,S1,P2,5,10\n'
};

let model: Awaited<ReturnType<typeof sem.getSemanticModel>>;
let v: Record<string, number | null>;

beforeAll(async () => {
  await loadCsvWorkspace(WS, FILES);
  model = await sem.getSemanticModel(WS);
  v = (await sem.computeMetrics(WS, undefined, { model })).values as Record<string, number | null>;
});

// Hand computation — valid = Delivered orders A1 and A4:
//   A1 gross 2*100 + 50 + 100 = 350, discount 20  → net 330
//   A4 gross 2*50 + 100       = 200, discount 50  → net 150
describe('metrics at the right grain', () => {
  it('recognises "Delivered" as valid and excludes Cancelled/Processing', () => {
    expect(model.statusRule?.validValues).toEqual(['Delivered']);
    expect(model.statusRule?.excludedValues).toHaveLength(2);
  });
  it('counts multi-line orders once: 2 delivered orders, not 5 lines', () => expect(v.valid_orders).toBe(2));
  it('distinguishes 8 order rows from 4 distinct orders', () => {
    expect(v.total_order_rows).toBe(8);
    expect(v.total_orders).toBe(4);
  });
  it('gross 550, discounts 70, net 480 (delivered only)', () => {
    expect(close(v.gross_sales, 550)).toBe(true);
    expect(close(v.discount_amount, 70)).toBe(true);
    expect(close(v.net_sales, 480)).toBe(true);
  });
  it('AOV = net / distinct delivered orders = 240', () => expect(close(v.avg_order_value, 240)).toBe(true));
  it('refunds summed on their own table = 150', () => expect(close(v.refunds_total, 150)).toBe(true));
  it('orders with returns = 2 (A1 twice counts once; A2 counts)', () => expect(v.orders_with_returns).toBe(2));
  it('return rate counts only returned DELIVERED orders: 1/2 = 50%', () => {
    expect(v.returned_valid_orders).toBe(1);
    expect(close(v.return_rate, 50)).toBe(true);
  });
  it('marketing spend counted once per row = 500', () => expect(close(v.marketing_spend, 500)).toBe(true));
  it('marketing efficiency = 480 / 500 = 0.96', () => expect(close(v.marketing_efficiency, 0.96)).toBe(true));
  it('COGS via the unique product key: A1 (3×60 + 1×20) + A4 (1×60 + 2×20) = 300', () => expect(close(v.cogs, 300)).toBe(true));
  it('inventory risk uses the latest snapshot only (1 item, not 3)', () => expect(v.items_below_reorder).toBe(1));
});

describe('fan-out detector', () => {
  const kinds = async (sql: string) => (await sem.detectJoinFanout(WS, sql, model)).map((f) => f.kind);

  it('flags order lines JOIN refunds then SUM(line amount)', async () => {
    expect((await kinds('SELECT SUM(s.qty * s.unit_price) FROM sales_lines s JOIN refunds r ON s.order_no = r.order_no')).length).toBeGreaterThan(0);
  });
  it('flags a CROSS JOIN of sales and marketing', async () => {
    expect(await kinds('SELECT SUM(s.qty * s.unit_price) / SUM(m.spend) FROM sales_lines s CROSS JOIN marketing_campaigns m')).toContain('cross_join');
  });
  it('flags marketing joined to order lines on store_id (many-to-many)', async () => {
    expect((await kinds('SELECT SUM(m.spend) FROM sales_lines s JOIN marketing_campaigns m ON s.store_id = m.store_id')).length).toBeGreaterThan(0);
  });
  it('accepts a refund summed on its own rows with a lookup join', async () => {
    const k = await kinds('SELECT SUM(r.refund_amount) FROM refunds r LEFT JOIN customers c ON 1 = 1 AND r.order_no = r.order_no');
    expect(k.filter((x) => x !== 'cross_join')).toEqual([]);
  });
  it('accepts many-to-one joins to a unique dimension', async () => {
    expect(await kinds('SELECT p.category, SUM(s.qty) FROM sales_lines s JOIN products p ON s.product_id = p.product_id GROUP BY 1')).toEqual([]);
  });
  it("accepts the engine's own combined SQL", async () => {
    expect(await kinds(sem.metricSql(model, 'marketing_efficiency'))).toEqual([]);
  });
});

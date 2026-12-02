import { z } from "zod";
import { Registry, date, id, intQ } from "../lib/route.js";

export function reportRoutes(reg: Registry) {
  const T = "Reports";
  const range = { from: date, to: date };

  reg.db({
    id: "reports.sales", method: "GET", path: "/v1/stores/:storeId/reports/sales", tag: T, auth: "user",
    summary: "Sales by day and payment mode (credit = unpaid part of bills), with returns.",
    input: z.object({ storeId: id, ...range }),
    timeoutMs: 60_000,
    handler: ({ input, q }) => q.rpc("sales_report", { p_store: input.storeId, p_from: input.from, p_to: input.to }),
  });

  reg.db({
    id: "reports.doctors", method: "GET", path: "/v1/stores/:storeId/reports/doctors", tag: T, auth: "user",
    summary: "Sales per prescribing doctor.",
    input: z.object({ storeId: id, ...range }),
    handler: ({ input, q }) => q.rpc("doctor_sales_report", { p_store: input.storeId, p_from: input.from, p_to: input.to }),
  });

  reg.db({
    id: "reports.stockValuation", method: "GET", path: "/v1/stores/:storeId/reports/stock-valuation", tag: T, auth: "user",
    summary: "Stock value at cost and MRP.",
    input: z.object({ storeId: id }),
    timeoutMs: 60_000,
    handler: ({ input, q }) => q.rpc("stock_valuation", { p_store: input.storeId }),
  });

  reg.db({
    id: "reports.nonMoving", method: "GET", path: "/v1/stores/:storeId/reports/non-moving", tag: T, auth: "user",
    summary: "Stock not sold in the last N days.",
    input: z.object({ storeId: id, days: intQ(90, 3650) }),
    handler: ({ input, q }) => q.rpc("non_moving_stock", { p_store: input.storeId, p_days: input.days }),
  });

  reg.db({
    id: "orders.latest", method: "GET", path: "/v1/stores/:storeId/online-orders/latest", tag: "Online orders", auth: "user",
    summary: "Newest online order time and count since a moment — the orders board polls this to ring for new orders.",
    input: z.object({ storeId: id, since: z.string().datetime({ offset: true }).optional() }),
    handler: ({ input, q }) => q.one(
      `select max(created_at) as latest, count(*) filter (where $2::timestamptz is not null and created_at > $2)::int as new_since
         from online_orders where store_id = $1`, [input.storeId, input.since ?? null]),
  });
}

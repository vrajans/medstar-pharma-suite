import type { Registry } from "../lib/route.js";
import { accountsRoutes } from "./accounts.js";
import { complianceRoutes } from "./compliance.js";
import { counterRoutes } from "./counter.js";
import { fileRoutes } from "./files.js";
import { inventoryRoutes } from "./inventory.js";
import { orgRoutes } from "./org.js";
import { peopleRoutes } from "./people.js";
import { posRoutes } from "./pos.js";
import { productRoutes } from "./products.js";
import { purchaseRoutes } from "./purchase.js";
import { reportRoutes } from "./reports.js";
import { salesRoutes } from "./sales.js";

export function allRoutes(reg: Registry) {
  orgRoutes(reg);
  posRoutes(reg);
  salesRoutes(reg);
  peopleRoutes(reg);
  productRoutes(reg);
  purchaseRoutes(reg);
  inventoryRoutes(reg);
  complianceRoutes(reg);
  accountsRoutes(reg);
  reportRoutes(reg);
  fileRoutes(reg);
  counterRoutes(reg);
}

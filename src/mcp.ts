import type { Prisma } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { cart, CartError, dishId, quantity, swap } from "./cart.js";
import { catalog } from "./catalog.js";
import { checkout, track } from "./orders.js";

const str = z.string();
const int = z.int();
const bool = z.boolean();
const empty = z.strictObject({});
const search = z.strictObject({
  q: str.trim().min(1).max(100).optional(), cuisine: str.trim().min(1).max(60).optional(),
  veg: bool.optional(), maxPrice: int.positive().optional(), maxEta: int.positive().optional(),
  minRating: z.number().min(0).max(5).optional(), minSpice: int.min(0).max(5).optional()
});
const locationSource = z.enum(["address", "city_estimate"]);
const menu = z.object({
  id: str, name: str, cuisine: str, rating: z.number(), isOpen: bool, priceBand: int,
  locationSource, travelMinutes: int, dishes: z.array(z.object({
    id: dishId, name: str, price: int, rating: z.number(), spiceLevel: int,
    allergens: z.array(str), vegType: z.enum(["VEG","EGG","NONVEG"]), jainFriendly: bool,
    prepMinutes: int, etaMinutes: int, deliveredOrders: int.positive().optional()
  }))
});
const line = z.object({ dishId, quantity, unitPrice: int });
const basket = z.object({
  items: z.array(line.extend({ name: str, restaurantId: str, subtotal: int })),
  total: int, budget: int, remainingBudget: int, requiresExtraConfirmation: bool
});
const items = z.array(line.extend({ dishName: str }));
const approval = z.object({
  restaurantId: str, restaurantName: str, items, subtotal: int, deliveryFee: int,
  total: int, estimatedMinutes: int, requiresExtraConfirmation: bool, deliveryAddress: str,
  locationSource, confirmationId: z.uuid(), expiresAt: z.iso.datetime(),
  status: z.enum(["CONFIRMATION_REQUIRED","EXTRA_CONFIRMATION_REQUIRED"])
});
const orderStatus = z.enum(["PLACED","ACCEPTED","PREPARING","OUT_FOR_DELIVERY","DELIVERED","CANCELLED"]);
const order = z.object({
  id: str, status: orderStatus, total: int, placedAt: z.iso.datetime(), estimatedMinutes: int.nullable(),
  items, events: z.array(z.object({ newStatus: orderStatus, createdAt: z.iso.datetime() }))
});
const orderInput = z.strictObject({ orderId: str.min(1).max(100) });
export const responses = {
  view_cart: basket, add_to_cart: basket, preview_order: approval,
  search_restaurants: z.object({ restaurants: z.array(menu), blockedAllergens:z.array(str).optional() }), get_menu: menu,
  place_order: z.union([approval, z.object({ orderId: str, status: z.literal("PLACED"), total: int })]),
  track_order: order, cancel_order: order
};

async function result(work: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    const text = JSON.stringify(await work());
    return { content: [{ type: "text", text }], structuredContent: JSON.parse(text) };
  } catch (error) {
    const text = error instanceof CartError ? error.message : "Commerce request failed";
    return { isError: true, content: [{ type: "text", text }] };
  }
}

function toolsFor(db: Prisma.TransactionClient, userId: string) {
  const server = new McpServer({ name: "twiggy", version: "0.1.0" });
  server.registerTool("search_restaurants", {
    description: "Search open restaurants in your city. q matches names, cuisine or dishes. maxPrice is rupees per dish, maxEta is minutes. usualOnly limits results to dishes in your last 20 delivered orders.",
    inputSchema: search.extend({ allMatches: bool.optional(), usualOnly: bool.optional() }),
    outputSchema: responses.search_restaurants
  }, ({ allMatches, usualOnly, ...args }) => result(async () => {
    let blockedAllergens: string[] | undefined;
    const matches = await catalog(db, userId, args, undefined, list => { blockedAllergens = list; });
    const counts = new Map<string, number>();
    if (usualOnly) {
      const history = await db.order.findMany({
        where: { userId, status: "DELIVERED" }, orderBy: [{ placedAt:"desc" }, { id:"desc" }],
        take:20, select:{ items:{ select:{ dishId:true } } }
      });
      for (const order of history) {
        for (const id of new Set(order.items.map(item => item.dishId)))
          counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return { ...(blockedAllergens && !usualOnly ? {blockedAllergens} : {}), restaurants: matches.flatMap(r => {
      const dishes = usualOnly ? r.dishes.filter(d => counts.has(d.id))
        .map(d => ({ ...d, deliveredOrders: counts.get(d.id)! }))
        .sort((a,b) => b.deliveredOrders - a.deliveredOrders) : r.dishes;
      return dishes.length ? [{ ...r, dishes: allMatches ? dishes : dishes.slice(0, 3) }] : [];
    }) };
  }));
  server.registerTool("get_menu", {
    description: "Get the restaurant's full profile-compatible menu, optionally filtered.",
    inputSchema: search.extend({ restaurantId: str.regex(/^R\d{3}$/) }), outputSchema: menu
  }, ({ restaurantId, ...args }) => result(async () => {
    const [found] = await catalog(db, userId, args, restaurantId);
    if (!found) throw new CartError("Restaurant unavailable");
    return found;
  }));
  server.registerTool("add_to_cart", {
    description: "Use clear alone to empty the cart and reset the cart limit. Use set_budget with budget alone for a user-requested limit in rupees. Other actions require dishId. Default add increments by quantity (default 1). Set requires the desired final quantity. Remove deletes a whole line. Swap replaces previousId with dishId and preserves quantity. Omit quantity for remove and swap.",
    inputSchema: z.strictObject({ dishId: dishId.optional(), previousId: dishId.optional(),
      action: z.enum(["add","set","remove","swap","set_budget","clear"]).optional(),
      budget: z.int().positive().max(2147483647).optional(), quantity: quantity.optional() }),
    outputSchema: basket
  }, ({ action = "add", dishId, quantity, previousId, budget }) => result(async () => {
    if (action === "clear") {
      if (dishId !== undefined || previousId !== undefined || quantity !== undefined || budget !== undefined)
        throw new CartError("Supply only the clear action");
      return cart(db, userId, { action });
    }
    if (action === "set_budget") {
      if (!budget || dishId || previousId || quantity) throw new CartError("Supply only action and budget");
      return cart(db, userId, { action, budget });
    }
    if (!dishId || budget !== undefined) throw new CartError("Supply a dishId and set any budget separately");
    if (action !== "swap" && previousId !== undefined) throw new CartError("previousId is only valid for swap");
    if (action === "remove" && quantity !== undefined)
      throw new CartError("Remove deletes the entire line. Use set with the desired remaining quantity.");
    if (action === "swap") {
      if (!previousId) throw new CartError("Previous dish required");
      if (quantity !== undefined) throw new CartError("Swap preserves quantity. Omit quantity or use set separately.");
      return swap(db, userId, previousId, dishId);
    }
    if (action === "set" && !quantity) throw new CartError("Quantity required");
    return cart(db, userId, action === "remove" ? { action, dishId } : { action, dishId, quantity: quantity ?? 1 });
  }));
  server.registerTool("view_cart", {
    description: "Read your current cart and remaining budget.", inputSchema: empty, outputSchema: basket
  }, () => result(() => cart(db, userId)));
  server.registerTool("preview_order", {
    description: "Generate a new preview. Show it to the user and wait for explicit approval before placing.",
    inputSchema: empty, outputSchema: approval
  }, () => result(() => checkout(db, userId, { action: "preview" })));
  server.registerTool("place_order", {
    description: "Only after the user approves the preview. For EXTRA_CONFIRMATION_REQUIRED ask again, wait for another yes, then use the new confirmationId.",
    inputSchema: z.strictObject({ confirmationId: z.uuid() }),
    outputSchema: approval.partial().extend({ status: z.enum(["PLACED","EXTRA_CONFIRMATION_REQUIRED"]),
      total: int, orderId: str.optional() })
  }, ({ confirmationId }) => result(() => checkout(db, userId, { action: "place", confirmationId })));
  server.registerTool("track_order", {
    description: "Read your order status and history. Omit orderId for your most recent order.",
    inputSchema: orderInput.partial(), outputSchema: order
  }, ({ orderId }) => result(async () => {
    const id = orderId ?? (await db.order.findFirst({
      where: { userId }, orderBy: [{ placedAt: "desc" }, { id: "desc" }], select: { id: true }
    }))?.id;
    if (!id) throw new CartError("I couldn’t find an order for this profile. Are you using the same profile you ordered with?", 404);
    return track(db, userId, id);
  }));
  server.registerTool("cancel_order", {
    description: "Cancel your order before preparation begins.", inputSchema: orderInput, outputSchema: order
  }, ({ orderId }) => result(() => track(db, userId, orderId, true)));
  return server;
}

type Db = Prisma.TransactionClient;
export function registerMcp(app: FastifyInstance, db: Db,
  authenticate: (db: Db, header?: string) => Promise<{ userId: string } | null>) {
  app.route({
    method: ["GET", "POST", "DELETE"], url: "/mcp",
    // A single assistant turn can make multiple transport and tool requests.
    config: { rateLimit: { max:600, timeWindow:"1 minute" } },
    async handler(req, reply) {
      const origin = req.headers.origin;
      if (origin && origin !== process.env.MCP_ALLOWED_ORIGIN)
        return reply.code(403).send({ error: "Origin rejected" });
      const session = await authenticate(db, req.headers.authorization);
      if (!session) return reply.header("WWW-Authenticate", "Bearer").code(401).send({ error: "Unauthorized" });
      if (req.method !== "POST") return reply.header("Allow", "POST").code(405).send();
      const server = toolsFor(db, session.userId);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await server.connect(transport);
      reply.hijack();
      reply.raw.setHeader("Cache-Control", "no-store");
      reply.raw.once("close", () => { void server.close(); });
      try { await transport.handleRequest(req.raw, reply.raw, req.body); }
      catch {
        if (!reply.raw.headersSent) reply.raw.writeHead(500);
        reply.raw.end();
      }
    }
  });
}

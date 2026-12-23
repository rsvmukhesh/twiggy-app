import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { Prisma, type PrismaClient } from "@prisma/client";
import { CartError } from "./cart.js";
import { centers, compatible, travelMinutes } from "./catalog.js";

type Db = Prisma.TransactionClient;
function atomic<T>(db: Db, work: (tx: Db) => Promise<T>) {
  return "$transaction" in db ? (db as PrismaClient).$transaction(work, { maxWait: 5000, timeout: 15000 }) : work(db);
}

async function snapshot(tx: Db, userId: string) {
  const user = await tx.user.findUniqueOrThrow({
    where: { id: userId },
    select: { city: true, defaultBudget: true, diet: true, allergens: true,
      addresses: { where: { isDefault: true }, take: 1 } }
  });
  const cart = await tx.cart.findFirst({
    where: { userId, status: "ACTIVE" },
    include: { items: { orderBy: { dishId: "asc" }, include: { dish: { include: {
      restaurant: { select: { id: true, city: true, name: true, isOpen: true, latitude: true, longitude: true } }
    } } } } }
  });
  if (!cart?.items.length) throw new CartError("Cart is empty");
  const restaurant = cart.items[0].dish.restaurant;
  if (!restaurant.isOpen || restaurant.city !== user.city) throw new CartError("Restaurant unavailable");
  const items = cart.items.map(({ dish, quantity, unitPrice }) => {
    if (dish.restaurantId !== restaurant.id || dish.price !== unitPrice || quantity < 1)
      throw new CartError("Cart changed. Review items and prices.");
    if (!compatible(user, dish)) throw new CartError("Diet or allergen conflict", 422);
    return { dishId: dish.id, dishName: dish.name, quantity, unitPrice };
  });
  const total = items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  if (total > user.defaultBudget) throw new CartError("Cart exceeds profile budget", 422);
  if (cart.requestBudget != null && total > cart.requestBudget)
    throw new CartError("Cart exceeds request budget", 422);
  const address = user.addresses[0];
  const [latitude, longitude] = centers[user.city];
  const estimatedMinutes = travelMinutes(restaurant, address ?? { latitude, longitude })
    + Math.max(...cart.items.map(i => i.dish.prepMinutes));
  const summary = {
    restaurantId: restaurant.id, restaurantName: restaurant.name, items, subtotal: total,
    deliveryFee: 0, total, estimatedMinutes, requiresExtraConfirmation: total > 2000,
    deliveryAddress: address ? (address.estimated ? address.line1 : [address.line1, address.city].join(", ")) : user.city,
    locationSource: address && !address.estimated ? "address" : "city_estimate"
  };
  const cartHash = createHash("sha256").update(JSON.stringify([cart.id, cart.requestBudget, user, summary])).digest("hex");
  return { summary, cartHash, cartId: cart.id, addressId: address?.id };
}

export async function checkout(db: Db, userId: string, request: { action: "preview" } |
  { action: "place"; confirmationId: string }) {
  // Prisma omits undefined filters. Never let an absent ID match a live preview.
  if (request.action !== "preview" &&
      (request.action !== "place" || !z.uuid().safeParse(request.confirmationId).success))
    throw new CartError("Invalid or expired confirmation. Preview again.");
  const attempt = () => atomic(db, async tx => {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
    const { summary, cartHash, cartId, addressId } = await snapshot(tx, userId);
    const now = new Date();
    const live = { userId, cartId, usedAt: null, expiresAt: { gt: now } };
    async function challenge(second: boolean, expiresAt: Date) {
      const confirmationId = randomUUID();
      await tx.orderConfirmation.create({ data: {
        id: confirmationId, userId, cartId, expiresAt, cartHash: (second ? "second:" : "") + cartHash
      } });
      return { ...summary, confirmationId, expiresAt,
        status: second ? "EXTRA_CONFIRMATION_REQUIRED" : "CONFIRMATION_REQUIRED" };
    }
    if (request.action === "preview") {
      await tx.orderConfirmation.updateMany({ where: live, data: { expiresAt: now } });
      return challenge(false, new Date(now.getTime() + 300000));
    }
    const where = { ...live, id: request.confirmationId };
    const proof = await tx.orderConfirmation.findFirst({ where });
    const second = proof?.cartHash === "second:" + cartHash;
    if (!proof || (!second && proof.cartHash !== cartHash))
      throw new CartError("Invalid or expired confirmation. Preview again.");
    const used = await tx.orderConfirmation.updateMany({ where, data: { usedAt: now } });
    if (used.count !== 1) throw new CartError("Confirmation no longer valid");
    if (summary.requiresExtraConfirmation && !second) return challenge(true, proof.expiresAt);
    await tx.cart.update({ where: { id: cartId }, data: { status: "CHECKED_OUT" } });
    const order = await tx.order.create({ data: {
      userId, addressId, restaurantId: summary.restaurantId, deliveryAddress: summary.deliveryAddress,
      subtotal: summary.subtotal, total: summary.total, estimatedMinutes: summary.estimatedMinutes,
      placedAt: now, items: { create: summary.items },
      events: { create: { newStatus: "PLACED", createdAt: now } }
    } });
    return { orderId: order.id, status: order.status, total: order.total };
  });
  if (request.action === "place") return attempt();
  // A fresh preview supersedes older confirmations. Never replay a cart edit or placement.
  for (let retry = 0; ; retry++) {
    try { return await attempt(); }
    catch (error) {
      if (error instanceof CartError) throw error;
      const code = error instanceof Prisma.PrismaClientKnownRequestError ? error.code
        : error instanceof Prisma.PrismaClientInitializationError ? error.errorCode : undefined;
      const transient = code && ["P1001","P1002","P1017","P2024","P2028","P2034"].includes(code);
      console.warn("Checkout preview failed", { code: code ?? "unknown", retry });
      if (!retry && transient) {
        await new Promise(resolve => setTimeout(resolve, 350));
        continue;
      }
      throw new CartError(transient || error instanceof Prisma.PrismaClientInitializationError
        ? "The database is temporarily unavailable. No order was placed. Try preview again shortly."
        : "Could not prepare your order preview. No order was placed. Check your cart and retry preview.", 503);
    }
  }
}

const stages = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
const step = 15000;

export function track(db: Db, userId: string, id: string, cancel = false) {
  return atomic(db, async tx => {
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id} AND user_id = ${userId} FOR UPDATE`;
    const order = await tx.order.findFirst({ where: { id, userId } });
    if (!order) throw new CartError("Order not found", 404);
    const now = Date.now();
    if (order.status !== "CANCELLED") {
      let index = stages.indexOf(order.status);
      const start = order.placedAt.getTime();
      const events: Prisma.OrderEventCreateWithoutOrderInput[] = [];
      while (index < stages.length - 1 && start + (index + 1) * step <= now) {
        events.push({ previousStatus: stages[index], newStatus: stages[index + 1],
          createdAt: new Date(start + (index + 1) * step) });
        index++;
      }
      if (cancel && index < 2) events.push({ previousStatus: stages[index],
        newStatus: "CANCELLED", createdAt: new Date(now) });
      if (events.length) await tx.order.update({ where: { id }, data: {
        status: events[events.length - 1].newStatus, events: { create: events }
      } });
    }
    return tx.order.findUniqueOrThrow({ where: { id }, select: {
      id: true, status: true, total: true, placedAt: true, estimatedMinutes: true,
      items: { select: { dishId: true, dishName: true, quantity: true, unitPrice: true } },
      events: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { newStatus: true, createdAt: true } }
    } });
  }).then(order => {
    if (cancel && order.status !== "CANCELLED") throw new CartError("Too late to cancel");
    return order;
  });
}

export async function simulate(db: Db, userId?: string) {
  const due = await db.order.findMany({
    where: { userId, OR: stages.slice(0, -1).map((status, i) => ({
      status, placedAt: { lte: new Date(Date.now() - (i + 1) * step) }
    })) }, select: { id: true, userId: true }, orderBy: { placedAt: "asc" }, take: 100
  });
  for (const order of due) await track(db, order.userId, order.id);
}

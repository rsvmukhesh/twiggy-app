import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { compatible } from "./catalog.js";

export const dishId = z.string().regex(/^D\d{4}$/);
export const quantity = z.int().positive().max(2147483647);
export const addition = z.strictObject({ dishId, quantity: quantity.default(1) });
type Edit = { action: "add" | "set"; dishId: string; quantity: number }
  | { action: "set_budget"; budget: number }
  | { action: "remove"; dishId: string } | { action: "clear" };

export class CartError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

export function swap(db: Prisma.TransactionClient, userId: string, previous: string, next: string) {
  const run = async (tx: Prisma.TransactionClient) => {
    const before = await cart(tx, userId);
    const item = before.items.find(i => i.dishId === previous);
    if (!item) throw new CartError("Item not in cart", 404);
    await cart(tx, userId, { action: "remove", dishId: previous });
    return cart(tx, userId, { action: "add", dishId: next, quantity: item.quantity });
  };
  return "$transaction" in db ? (db as PrismaClient).$transaction(run) : run(db);
}

export async function cart(db: Prisma.TransactionClient, userId: string, edit?: Edit) {
  const run = async (tx: Prisma.TransactionClient) => {
    // Lock even when the user's first cart has not been created yet.
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
    const user = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { diet: true, allergens: true, city: true, defaultBudget: true }
    });
    const active = await tx.cart.findFirst({
      where: { userId, status: "ACTIVE" },
      include: { items: { include: { dish: true }, orderBy: { dishId: "asc" } } }
    });
    const lines = new Map((active?.items ?? []).map(i => [i.dishId, {
      dishId: i.dishId, name: i.dish.name, restaurantId: i.dish.restaurantId,
      quantity: i.quantity, unitPrice: i.unitPrice
    }]));
    const requestBudget = edit?.action === "clear" ? null
      : edit?.action === "set_budget" ? edit.budget : active?.requestBudget ?? null;
    const budget = Math.min(user.defaultBudget, requestBudget ?? user.defaultBudget);
    if (edit?.action === "clear") lines.clear();
    else if (edit?.action === "remove") {
      if (!lines.delete(edit.dishId)) throw new CartError("Item not in cart", 404);
    } else if (edit && edit.action !== "set_budget") {
      const prev = lines.get(edit.dishId);
      if (edit.action === "set" && !prev) throw new CartError("Item not in cart", 404);
      const dish = await tx.dish.findUnique({
        where: { id: edit.dishId }, include: { restaurant: { select: { city: true, isOpen: true } } }
      });
      if (!dish || dish.restaurant.city !== user.city) throw new CartError("Dish unavailable", 404);
      if (!dish.restaurant.isOpen) throw new CartError("Restaurant closed");
      if (!compatible(user, dish)) throw new CartError("Diet or allergen conflict", 422);
      if ([...lines.values()].some(line => line.restaurantId !== dish.restaurantId))
        throw new CartError("Remove items from the other restaurant first");
      const count = quantity.parse(edit.quantity) + (edit.action === "add" ? prev?.quantity ?? 0 : 0);
      lines.set(dish.id, { dishId: dish.id, name: dish.name, restaurantId: dish.restaurantId,
        quantity: count, unitPrice: dish.price });
    }
    const items = [...lines.values()].map(line => ({ ...line, subtotal: line.quantity * line.unitPrice }));
    const total = items.reduce((sum, line) => sum + line.subtotal, 0);
    if (edit) {
      if ((edit.action === "add" || edit.action === "set") && total > budget)
        throw new CartError("Cart exceeds budget", 422);
      if (active || items.length || edit.action === "set_budget") {
        const target = active ?? await tx.cart.create({ data: { userId } });
        const cartId = target.id;
        if (edit.action === "clear") await tx.cartItem.deleteMany({ where: { cartId } });
        else if (edit.action !== "set_budget") {
          const dishId = edit.dishId;
          const where = { cartId_dishId: { cartId, dishId } };
          const line = lines.get(dishId);
          if (!line) await tx.cartItem.delete({ where });
          else {
            const data = { quantity: line.quantity, unitPrice: line.unitPrice };
            await tx.cartItem.upsert({ where, update: data, create: { cartId, dishId, ...data } });
          }
        }
        const now = new Date();
        await tx.cart.update({ where: { id: cartId }, data: { updatedAt: now, requestBudget } });
        await tx.orderConfirmation.updateMany({
          where: { userId, cartId, usedAt: null, expiresAt: { gt: now } }, data: { expiresAt: now }
        });
      }
    }
    return { items, total, budget, remainingBudget: budget - total,
      requiresExtraConfirmation: total > 2000 };
  };
  // Integration tests can supply an existing transaction.
  return "$transaction" in db ? (db as PrismaClient).$transaction(run) : run(db);
}

import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { authenticate, buildApi } from "../src/api.js";
import { checkout, simulate, track } from "../src/orders.js";
import { cart } from "../src/cart.js";

async function isolatedCheckout(work: (tx: Prisma.TransactionClient, userId: string) => Promise<void>) {
  const db = new PrismaClient();
  const rollback = new Error("rollback");
  try {
    await assert.rejects(db.$transaction(async tx => {
      const user = await tx.user.create({ data: {
        city: "Bengaluru", diet: "VEG", allergens: [], defaultBudget: 3000
      } });
      await work(tx, user.id);
      throw rollback;
    }, { timeout: 15000 }), error => error === rollback);
  } finally { await db.$disconnect(); }
}

test("checkout rejects a missing internal confirmation ID even with a live preview", () =>
  isolatedCheckout(async (tx, id) => {
    await cart(tx, id, { action:"add", dishId:"D0001", quantity:1 });
    await checkout(tx, id, { action:"preview" });
    // Simulate an untyped caller bypassing HTTP and MCP input validation.
    for (const invalid of [undefined, null, "", "invalid", randomUUID()]) {
      await assert.rejects(checkout(tx, id, { action:"place", confirmationId:invalid as string }),
        /Invalid or expired confirmation/);
    }
    assert.equal(await tx.order.count({ where:{ userId:id } }), 0);
  }));

test("a changed price or allergen blocks placement and preserves the active cart", () =>
  isolatedCheckout(async (tx, id) => {
    await tx.user.update({ where:{id}, data:{ allergens:["peanut"] } });
    await cart(tx, id, { action:"add", dishId:"D0001", quantity:1 });
    const preview = await checkout(tx, id, { action:"preview" });
    assert.ok("confirmationId" in preview);
    const place = () => checkout(tx, id, { action:"place", confirmationId:preview.confirmationId });
    const where = { id:"D0001" };
    await tx.dish.update({ where, data:{price:344} });
    await assert.rejects(place(), /Review items and prices/);
    await tx.dish.update({ where, data:{price:343, allergens:["peanut"]} });
    await assert.rejects(place(), /allergen conflict/);
    assert.equal(await tx.order.count({ where:{ userId:id } }), 0);
    assert.equal((await cart(tx, id)).total, 343);
  }));

test("₹2,000 takes one approval and ₹2,001 takes two within the original deadline", () =>
  isolatedCheckout(async (tx, id) => {
    const add = (dishId:string, quantity:number) => cart(tx, id, { action:"add", dishId, quantity });
    const preview = async () => {
      const result = await checkout(tx, id, { action:"preview" });
      assert.ok("confirmationId" in result);
      return result;
    };
    const submit = (confirmationId:string) => checkout(tx, id, { action:"place", confirmationId });
    await add("D0151", 11);
    const atLimit = await add("D0157", 2);
    assert.equal(atLimit.total, 2000);
    assert.equal(atLimit.requiresExtraConfirmation, false);
    const single = await preview();
    assert.equal(single.requiresExtraConfirmation, false);
    assert.equal((await submit(single.confirmationId)).status, "PLACED");

    await add("D0001", 5);
    const above = await add("D0004", 1);
    assert.equal(above.total, 2001);
    assert.equal(above.requiresExtraConfirmation, true);
    const superseded = await preview();
    const first = await preview();
    await assert.rejects(submit(superseded.confirmationId), /Invalid or expired/);
    assert.equal(first.requiresExtraConfirmation, true);
    const second = await submit(first.confirmationId);
    assert.ok("confirmationId" in second);
    assert.equal(second.status, "EXTRA_CONFIRMATION_REQUIRED");
    assert.notEqual(second.confirmationId, first.confirmationId);
    assert.deepEqual(second.expiresAt, first.expiresAt);
    await assert.rejects(submit(first.confirmationId), /Invalid or expired/);
    assert.equal(await tx.order.count({ where:{userId:id} }), 1);
    await tx.orderConfirmation.update({ where:{id:second.confirmationId}, data:{expiresAt:new Date(0)} });
    await assert.rejects(submit(second.confirmationId), /Invalid or expired/);
    const renewed = await submit((await preview()).confirmationId);
    assert.ok("confirmationId" in renewed);
    const placed = await submit(renewed.confirmationId);
    assert.equal(placed.status, "PLACED");
    assert.equal(placed.total, 2001);
    assert.equal(await tx.order.count({ where:{userId:id} }), 2);
  }));

test("cancellation closes at 30 seconds and repeated requests never duplicate events", t =>
  isolatedCheckout(async (tx, id) => {
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    for (const elapsed of [29999, 30000, 45000]) {
      await cart(tx, id, { action:"add", dishId:"D0001", quantity:1 });
      const preview = await checkout(tx, id, { action:"preview" });
      assert.ok("confirmationId" in preview);
      const placed = await checkout(tx, id, { action:"place", confirmationId:preview.confirmationId });
      assert.ok("orderId" in placed);
      const order = await tx.order.findUniqueOrThrow({ where:{id:placed.orderId} });
      now = order.placedAt.getTime() + elapsed;
      const cancel = () => track(tx, id, order.id, true);
      if (elapsed < 30000) {
        assert.equal((await cancel()).status, "CANCELLED");
        now += 60000;
        assert.deepEqual((await cancel()).events.map(e => e.newStatus), ["PLACED","ACCEPTED","CANCELLED"]);
      } else {
        await assert.rejects(cancel(), /Too late to cancel/);
        const current = await track(tx, id, order.id);
        assert.equal(current.status, elapsed === 30000 ? "PREPARING" : "OUT_FOR_DELIVERY");
        assert.equal(current.events.length, Math.floor(elapsed / 15000) + 1);
      }
    }
  }));

test("only preview retries transient database failures, never placement", async () => {
  let calls = 0;
  const db = { async $transaction() {
    calls++;
    throw new Prisma.PrismaClientKnownRequestError("timeout", { code:"P2028", clientVersion:"test" });
  } } as unknown as PrismaClient;
  await assert.rejects(checkout(db, "test", { action:"preview" }), /No order was placed/);
  assert.equal(calls, 2);
  await assert.rejects(checkout(db, "test", { action:"place", confirmationId:randomUUID() }), /timeout/);
  assert.equal(calls, 3);
});

test("Chennai masala dosa preview through Genie and MCP preserves quantity on retry", async () => {
  const db = new PrismaClient();
  const app = buildApi(db);
  let userId: string | undefined;
  try {
    const base = await app.listen({ host:"127.0.0.1", port:0 });
    const res = await app.inject({ method:"POST", url:"/api/eval/token",
      payload:{ city:"Chennai", diet:"veg", allergens:[], budget:659 } });
    const authorization = "Bearer " + res.json().token;
    userId = (await authenticate(db, authorization))?.userId;
    assert.ok(userId);
    await db.address.create({ data:{ userId, city:"Chennai", line1:"12 Test Road, Chennai",
      estimated:true, latitude:13.0827, longitude:80.2707, isDefault:true } });
    for (const message of ["Order a masala dosa", "preview"]) {
      const reply = await fetch(base + "/api/genie", { method:"POST",
        headers:{ authorization, "content-type":"application/json" }, body:JSON.stringify({message}) });
      const events = (await reply.text()).trim().split("\n").map(line => JSON.parse(line));
      assert.match(events.map(e => e.delta).join(""), /Place this order/);
      const line = events.filter(e => e.cart).at(-1).cart.items[0];
      assert.equal(line.dishId, "D0446");
      assert.equal(line.quantity, 1);
    }
    assert.equal(await db.order.count({where:{userId}}), 0);
  } finally {
    await app.close();
    if (userId) await db.user.delete({where:{id:userId}});
    await db.$disconnect();
  }
});

test("checkout ownership, expiry, replay, extra approval, cancellation and delivery", async () => {
  const db = new PrismaClient();
  const app = buildApi(db);
  const ids: string[] = [];
  async function client() {
    const res = await app.inject({ method: "POST", url: "/api/eval/token",
      payload: { city: "Bengaluru", diet: "veg", allergens: [], budget: 3000 } });
    const headers = { authorization: "Bearer " + res.json().token };
    const session = await authenticate(db, headers.authorization);
    assert.ok(session);
    ids.push(session.userId);
    return (url: string, payload?: object, method: "GET" | "POST" = "POST") =>
      app.inject({ method, url: "/api/" + url, headers, payload });
  }
  try {
    const a = await client();
    const b = await client();
    const add = (quantity: number) => a("cart/items", { dishId: "D0001", quantity });
    const preview = async () => (await a("orders/preview")).json().confirmationId as string;
    const place = (confirmationId: string) => a("orders", { confirmationId, confirmed: true });
    assert.equal((await a("orders/preview")).statusCode, 409);
    await add(1);
    await b("cart/items", { dishId: "D0001" });
    const expired = await preview();
    await db.orderConfirmation.update({ where: { id: expired }, data: { expiresAt: new Date(0) } });
    assert.equal((await place(expired)).statusCode, 409);
    const stale = await preview();
    await add(1);
    assert.equal((await place(stale)).statusCode, 409);
    const valid = await preview();
    assert.equal((await a("orders", { confirmed: true })).statusCode, 400);
    assert.equal((await a("orders", { confirmationId: valid, confirmed: false })).statusCode, 400);
    assert.equal((await b("orders", { confirmationId: valid, confirmed: true })).statusCode, 409);
    const results = await Promise.all([place(valid), place(valid)]);
    assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 409]);
    const first = results.find(r => r.statusCode === 200)!.json();
    assert.equal(first.status, "PLACED");
    assert.equal(first.total, 686);
    assert.equal((await a("cart", undefined, "GET")).json().total, 0);
    const path = "orders/" + first.orderId;
    assert.equal((await b(path, undefined, "GET")).statusCode, 404);
    assert.equal((await b(path + "/events", undefined, "GET")).statusCode, 404);
    assert.equal((await b(path + "/cancel")).statusCode, 404);
    assert.equal((await a(path + "/cancel")).json().status, "CANCELLED");
    await add(7);
    const high = await preview();
    const extra = (await place(high)).json();
    assert.equal(extra.status, "EXTRA_CONFIRMATION_REQUIRED");
    assert.notEqual(extra.confirmationId, high);
    assert.equal((await place(high)).statusCode, 409);
    assert.equal(await db.order.count({ where: { userId: ids[0] } }), 1);
    const approvals = await Promise.all([place(extra.confirmationId), place(extra.confirmationId)]);
    assert.deepEqual(approvals.map(r => r.statusCode).sort(), [200, 409]);
    assert.equal(await db.order.count({ where:{userId:ids[0]} }), 2);
    const placed = approvals.find(r => r.statusCode === 200)!.json();
    assert.equal(placed.total, 2401);
    const id = placed.orderId;
    const start = new Date(Date.now() - 65000);
    await db.order.updateMany({ where: { userId: ids[0] }, data: { placedAt: start } });
    await db.orderEvent.updateMany({ where: { orderId: id, newStatus: "PLACED" }, data: { createdAt: start } });
    await Promise.all([simulate(db, ids[0]), simulate(db, ids[0])]);
    assert.equal((await a(path, undefined, "GET")).json().status, "CANCELLED");
    assert.equal((await a("orders/" + id + "/cancel")).statusCode, 409);
    const tracked = (await a("orders/" + id, undefined, "GET")).json();
    assert.equal(tracked.status, "DELIVERED");
    assert.deepEqual(tracked.events.map((e: { newStatus: string }) => e.newStatus),
      ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
  } finally {
    await app.close();
    try {
      await db.order.deleteMany({ where: { userId: { in: ids } } });
      await db.user.deleteMany({ where: { id: { in: ids } } });
    } finally { await db.$disconnect(); }
  }
});

import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { authenticate, buildApi } from "../src/api.js";

test("cart ownership, safety, concurrent writes and confirmation invalidation", async () => {
  const db = new PrismaClient();
  const app = buildApi(db);
  const ids: string[] = [];
  async function client(budget: number) {
    const res = await app.inject({ method: "POST", url: "/api/eval/token",
      payload: { city: "Bengaluru", diet: "veg", allergens: [" GrOuNdNuTs "], budget } });
    const headers = { authorization: "Bearer " + res.json().token };
    const session = await authenticate(db, headers.authorization);
    assert.ok(session);
    ids.push(session.userId);
    return (method: "GET" | "POST" | "PATCH" | "DELETE", path = "", payload?: object) =>
      app.inject({ method, url: "/api/cart" + path, headers, payload });
  }
  try {
    assert.equal((await app.inject("/api/cart")).statusCode, 401);
    const a = await client(2401);
    const b = await client(343);
    const add = (dishId: string, quantity = 1) => a("POST", "/items", { dishId, quantity });
    assert.equal((await add("D0002")).statusCode, 422);
    assert.equal((await add("D0156")).statusCode, 422);
    assert.equal((await add("D0305")).statusCode, 409);
    assert.equal((await add("D0027")).statusCode, 404);
    for (const invalid of [0, -1, 1.5, 2147483648])
      assert.equal((await add("D0001", invalid)).statusCode, 400);
    assert.equal((await add("D9999")).statusCode, 404);
    const writes = await Promise.all([add("D0001"), add("D0001")]);
    assert.deepEqual(writes.map(w => w.statusCode), [200, 200]);
    const state = (await a("GET")).json();
    assert.equal(state.total, 686);
    assert.equal(state.items.length, 1);
    assert.equal(state.items[0].quantity, 2);
    assert.equal((await b("GET")).json().total, 0);
    assert.equal((await b("DELETE", "/items/D0001")).statusCode, 404);
    assert.equal((await b("POST", "/items", { dishId: "D0001" })).json().remainingBudget, 0);
    assert.equal((await b("POST", "/items", { dishId: "D0005" })).statusCode, 422);
    const active = await db.cart.findFirstOrThrow({ where: { userId: ids[0] } });
    const expiry = new Date(Date.now() + 60000);
    const preview = await db.orderConfirmation.create({ data: {
      cartId: active.id, userId: ids[0], cartHash: "fixture", expiresAt: expiry
    } });
    const read = () => db.orderConfirmation.findUniqueOrThrow({ where: { id: preview.id } });
    assert.equal((await add("D0153")).statusCode, 409);
    assert.equal((await add("D0001", 6)).statusCode, 422);
    assert.deepEqual((await a("GET")).json(), state);
    assert.deepEqual((await read()).expiresAt, expiry);
    const update = await a("PATCH", "/items/D0001", { quantity: 7 });
    assert.equal(update.json().total, 2401);
    assert.equal(update.json().requiresExtraConfirmation, true);
    assert.ok((await read()).expiresAt <= new Date());
    assert.equal((await a("DELETE", "/items/D0001")).json().total, 0);
    assert.equal((await add("D0153")).json().total, 148);
    assert.deepEqual((await a("DELETE")).json().items, []);
    assert.equal((await b("GET")).json().total, 343);
  } finally {
    await app.close();
    try { await db.user.deleteMany({ where: { id: { in: ids } } }); }
    finally { await db.$disconnect(); }
  }
});

test("Genie cart budget survives a fresh server and bounds REST and MCP edits", async () => {
  const db = new PrismaClient();
  let app = buildApi(db);
  let userId: string | undefined;
  try {
    let base = await app.listen({ host:"127.0.0.1", port:0 });
    const res = await app.inject({ method:"POST", url:"/api/eval/token",
      payload:{ city:"Bangalore", diet:"veg", allergens:[], budget:1000 } });
    const headers = { authorization:"Bearer " + res.json().token, "content-type":"application/json" };
    userId = (await authenticate(db, headers.authorization))?.userId;
    assert.ok(userId);
    async function say(message: string) {
      const reply = await fetch(base + "/api/genie", { method:"POST", headers, body:JSON.stringify({message}) });
      return (await reply.text()).trim().split("\n").map(line => JSON.parse(line).delta).join("");
    }
    assert.match(await say("Keep everything under ₹400"), /budget set to ₹400/);
    await app.close();
    app = buildApi(db);
    base = await app.listen({ host:"127.0.0.1", port:0 });
    const add = (quantity: number) => app.inject({ method:"POST", url:"/api/cart/items",
      headers, payload:{ dishId:"D0001", quantity } });
    assert.equal((await add(1)).json().remainingBudget, 57);
    await say("show dosa within 30 minutes");
    assert.equal((await app.inject({ url:"/api/cart", headers:{authorization:headers.authorization} })).json().budget, 400);
    assert.equal((await add(1)).statusCode, 422);
    assert.match(await say("make it two"), /exceeds your ₹400 budget/);
    assert.match(await say("Keep everything under ₹300"), /exceeds/);
    assert.equal((await app.inject({ method:"POST", url:"/api/orders/preview",
      headers, payload:{} })).statusCode, 422);
    assert.equal((await app.inject({ method:"DELETE", url:"/api/cart",
      headers:{authorization:headers.authorization} })).json().budget, 1000);
    assert.equal((await add(2)).json().total, 686);
  } finally {
    await app.close();
    if (userId) await db.user.delete({where:{id:userId}});
    await db.$disconnect();
  }
});

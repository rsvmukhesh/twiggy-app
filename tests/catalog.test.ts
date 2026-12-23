import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { authenticate, buildApi } from "../src/api.js";
import { compatible, travelMinutes } from "../src/catalog.js";
import { cart } from "../src/cart.js";
import { checkout } from "../src/orders.js";

test("restaurant closure after preview blocks placement without consuming the cart", async () => {
  const db = new PrismaClient();
  const rollback = new Error("rollback");
  try {
    await assert.rejects(db.$transaction(async tx => {
      const user = await tx.user.create({ data: {
        city: "Bengaluru", diet: "VEG", allergens: [], defaultBudget: 500
      } });
      await cart(tx, user.id, { action: "add", dishId: "D0001", quantity: 1 });
      const preview = await checkout(tx, user.id, { action: "preview" });
      assert.ok("confirmationId" in preview);
      await tx.restaurant.update({ where: { id: "R001" }, data: { isOpen: false } });
      await assert.rejects(checkout(tx, user.id, {
        action: "place", confirmationId: preview.confirmationId
      }), /Restaurant unavailable/);
      assert.equal(await tx.order.count({ where: { userId: user.id } }), 0);
      assert.equal((await cart(tx, user.id)).total, 343);
      throw rollback;
    }), error => error === rollback);
  } finally { await db.$disconnect(); }
});

test("travel rounds up at 25 km/h", () => {
  const origin = { latitude: 0, longitude: 0 };
  assert.equal(travelMinutes(origin, origin), 0);
  assert.equal(travelMinutes(origin, { ...origin, longitude: 1 }), 267);
});

test("diet and allergy restrictions intersect", () => {
  const egg = { vegType: "EGG" as const, jainFriendly: false, allergens: ["egg"] };
  assert.ok(compatible({ diet: "EGGETARIAN", allergens: [] }, egg));
  for (const allergens of [["unknown"], null, undefined]) {
    assert.equal(compatible({ diet: "NONVEG", allergens: [] }, { ...egg, allergens: allergens as string[] }), false);
  }
  assert.ok(!compatible({ diet: "VEG", allergens: [] }, egg));
  assert.ok(!compatible({ diet: "NONVEG", allergens: ["egg"] }, egg));
  assert.ok(!compatible({ diet: "JAIN", allergens: [] }, { ...egg, vegType: "VEG", allergens: [] }));
});

test("seeded catalog search and menus", async () => {
  const db = new PrismaClient();
  const rollback = new Error("rollback");
  try {
    await db.$transaction(async tx => {
      const app = buildApi(tx);
      try {
        const base = "/api/restaurants";
        assert.equal((await app.inject(base)).statusCode, 401);
        const response = await app.inject({ method: "POST", url: "/api/eval/token",
          payload: { city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 500 } });
        const get = (suffix: string) => app.inject({ url: base + suffix,
          headers: { authorization: "Bearer " + response.json().token } });
        assert.equal((await get("?veg=no")).statusCode, 400);
        assert.equal((await get("/R002/menu")).statusCode, 404);
        assert.equal((await get("/R013/menu")).json().isOpen, false);
        const all = (await get("")).json().restaurants;
        assert.ok(all.length > 0);
        for (const r of all) {
          assert.ok(r.isOpen && !("description" in r));
          for (const d of r.dishes) {
            assert.ok(d.price <= 500 && d.vegType === "VEG" && !d.allergens.includes("peanut"));
          }
        }
        const menu = (await get("/R001/menu")).json();
        assert.equal(menu.locationSource, "city_estimate");
        assert.equal(menu.travelMinutes, 20);
        assert.equal((await get("/R001/menu?minRating=4.8")).statusCode, 404);
        assert.equal((await get("/R001/menu?cuisine=Chinese")).statusCode, 404);
        const eta = menu.travelMinutes + 10;
        const query = "?q=mysore%20masala%20dosa&veg=true&cuisine=south%20indian&minRating=4.7&minSpice=4&maxPrice=343";
        const result = (await get("/R001/menu" + query + "&maxEta=" + eta)).json();
        assert.equal(result.dishes[0].id, "D0001");
        assert.equal(result.dishes[0].etaMinutes, eta);
        const matches = (await get(query + "&maxEta=30")).json().restaurants;
        assert.ok(matches.some((r: { id: string }) => r.id === "R001"));
        assert.ok(!(await get(query + "&maxEta=29")).json().restaurants
          .some((r: { id: string }) => r.id === "R001"));
        for (const filter of ["maxEta=" + (eta - 1), "maxPrice=342", "minSpice=5"]) {
          const data = (await get("/R001/menu?" + filter)).json();
          assert.ok(!data.dishes.some((d: {id: string}) => d.id === "D0001"));
        }
        const session = await authenticate(tx, "Bearer " + response.json().token);
        assert.ok(session);
        await tx.address.create({ data: { userId: session.userId, isDefault: true,
          city: "Bengaluru", line1: "Test", latitude: 13.04221, longitude: 77.61355 } });
        const nearby = (await get("/R001/menu?maxEta=10")).json();
        assert.equal(nearby.locationSource, "address");
        assert.equal(nearby.travelMinutes, 0);
        assert.ok(nearby.dishes.some((d: { id: string }) => d.id === "D0001"));
        await tx.user.update({ where: { id: session.userId }, data: { defaultBudget: 342 } });
        for (const suffix of ["?maxPrice=500", "/R001/menu?maxPrice=500"]) {
          const data = (await get(suffix)).json();
          assert.ok(!(data.restaurants ?? [data]).some((r: { dishes: { price: number }[] }) =>
            r.dishes.some(d => d.price > 342)), suffix);
        }
      } finally { await app.close(); }
      throw rollback;
    }, { timeout: 30000 });
  } catch (error) {
    if (error !== rollback) throw error;
  } finally { await db.$disconnect(); }
});

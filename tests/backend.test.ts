import "dotenv/config";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PrismaClient } from "@prisma/client";
import { authenticate, buildApi } from "../src/api.js";

test("the default backend serves API routes only and completes a delivery without a browser", async () => {
  const db = new PrismaClient();
  const app = buildApi(db);
  let userId: string | undefined;
  try {
    for (const url of ["/", "/index.html", "/store.js", "/genie.js", "/genie.css", "/food.png"]) {
      const res = await app.inject({ url, headers:{ accept:"text/html" } });
      assert.equal(res.statusCode, 404, url);
      assert.match(String(res.headers["content-type"]), /^application\/json/);
    }
    for (const url of ["/healthz", "/readyz"]) assert.equal((await app.inject(url)).statusCode, 200);
    const secured = await app.inject("/healthz");
    assert.equal(secured.headers["x-content-type-options"], "nosniff");
    assert.equal(secured.headers["referrer-policy"], "no-referrer");
    assert.equal(secured.headers["x-frame-options"], "DENY");
    assert.equal(secured.headers["permissions-policy"], "camera=(), microphone=(), geolocation=()");
    assert.match(String(secured.headers["content-security-policy"]), /object-src 'none'/);
    assert.match(String(secured.headers["content-security-policy"]), /form-action 'self'/);
    const issued = await app.inject({ method:"POST", url:"/api/eval/token",
      payload:{ city:"Bangalore", diet:"veg", allergens:["peanuts"], budget:500 } });
    const headers = { authorization:"Bearer " + issued.json().token };
    userId = (await authenticate(db, headers.authorization))?.userId;
    assert.ok(userId);
    const post = (path:string, payload?:object) =>
      app.inject({ method:"POST", url:"/api/" + path, headers, payload });
    const get = (path:string) => app.inject({ url:"/api/" + path, headers });
    const menu = (await get("restaurants/R001/menu")).json();
    assert.ok(menu.dishes.some((dish:{id:string}) => dish.id === "D0001"));
    assert.equal((await post("cart/items", {dishId:"D0001"})).json().total, 343);
    const emptyPost = (path:string, payload = "") => app.inject({ method:"POST", url:"/api/" + path,
      headers:{ ...headers, "content-type":"application/x-www-form-urlencoded" }, payload });
    assert.equal((await emptyPost("orders/preview", "confirmed=true")).statusCode, 415);
    assert.equal((await emptyPost("orders")).statusCode, 415);
    assert.equal((await post("orders/preview", {})).statusCode, 200);
    const preview = (await emptyPost("orders/preview")).json();
    assert.equal(preview.status, "CONFIRMATION_REQUIRED");
    const placed = (await post("orders", {confirmationId:preview.confirmationId, confirmed:true})).json();
    assert.equal(placed.status, "PLACED");
    const path = "orders/" + placed.orderId;
    assert.equal((await get(path)).json().total, preview.total);
    assert.equal((await emptyPost(path + "/cancel")).json().status, "CANCELLED");
    const stream = await get(path + "/events");
    assert.match(String(stream.headers["content-type"]), /^text\/event-stream/);
    assert.match(stream.body, /"status":"CANCELLED"/);
    assert.equal((await emptyPost("auth/logout")).statusCode, 204);
    assert.equal((await get("profile")).statusCode, 401);
  } finally {
    await app.close();
    try {
      if (userId) {
        await db.order.deleteMany({where:{userId}});
        await db.user.delete({where:{id:userId}});
      }
    } finally { await db.$disconnect(); }
  }
});

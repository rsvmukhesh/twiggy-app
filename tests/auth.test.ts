import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { authenticate, buildApi } from "../src/api.js";

test("authentication rate limits activate independently of the evaluator endpoint", async () => {
  const db = new PrismaClient();
  const app = buildApi(db);
  try {
    const invalid = (url:string) => app.inject({method:"POST", url, payload:{}});
    for (let i=0; i<10; i++) assert.equal((await invalid("/api/auth/login")).statusCode, 400);
    const limited = await invalid("/api/auth/login");
    assert.equal(limited.statusCode, 429);
    assert.ok(limited.headers["retry-after"]);
    const evaluation = await invalid("/api/eval/token");
    assert.equal(evaluation.statusCode, 400);
    assert.equal(Number(evaluation.headers["x-ratelimit-limit"]), 60);
  } finally {
    await app.close();
    await db.$disconnect();
  }
});

test("authentication and evaluation profile isolation", async () => {
  const db = new PrismaClient();
  const rollback = new Error("test rollback");
  try {
    await db.$transaction(async tx => {
      const app = buildApi(tx);
      const post = (url: string, payload: object) => app.inject({ method: "POST", url, payload });
      const get = (token: string) => app.inject({ url: "/api/profile", headers: { authorization: "Bearer " + token } });
      try {
        const p = { diet: "eggetarian", city: "Mumbai", budget: 450, allergens: ["peanut"] };
        const url = "/api/eval/token";
        const sample = { diet: "veg", city: "Bangalore", allergens: ["peanuts"], budget: 500 };
        const session = await post(url, sample);
        assert.equal(session.statusCode, 200);
        assert.deepEqual((await get(session.json().token)).json(),
          { ...sample, city: "Bengaluru", allergens: ["peanut"], address: null });
        assert.equal((await post(url, { ...sample, allergens: ["unknown"] })).statusCode, 400);
        assert.equal((await post(url, { ...p, budget: -1 })).statusCode, 400);
        const a = (await post(url, p)).json().token;
        const b = (await post(url, p)).json().token;
        assert.ok(a !== b && a.length === 64 && b.length === 64, "Each evaluation user needs a fresh bearer");
        assert.deepEqual((await get(a)).json(), { ...p, address: null });
        const first = await authenticate(tx, "Bearer " + a);
        const second = await authenticate(tx, "Bearer " + b);
        assert.ok(first && second && first.userId !== second.userId);
        const mcp = (key: string) => app.inject({ method: "POST", url: "/mcp",
          headers: { authorization: "Bearer " + key } });
        const changed = (a.startsWith("0") ? "1" : "0") + a.slice(1);
        for (const key of ["invalid", changed]) {
          const rejected = await mcp(key);
          assert.equal(rejected.statusCode, 401);
          assert.equal(rejected.headers["www-authenticate"], "Bearer");
        }
        await tx.apiToken.update({ where: { id: first.id }, data: { expiresAt: new Date(0) } });
        assert.equal((await get(a)).statusCode, 401);
        assert.equal((await mcp(a)).statusCode, 401);
        assert.equal((await get(b)).statusCode, 200);
        const credentials = { email: randomUUID() + "@example.org", password: randomUUID() };
        const account = { ...credentials, name: "Test User", phone: "+91 90000 00000" };
        assert.equal((await post("/api/auth/signup", { ...account, city: "Delhi" })).statusCode, 400);
        const signup = await post("/api/auth/signup", account);
        assert.equal(signup.statusCode, 200);
        const registered = signup.json().token;
        const revoke = (key: string) => app.inject({ method:"POST", url:"/api/auth/logout-all",
          headers:{ authorization:"Bearer " + key } });
        assert.equal((await revoke(b)).statusCode, 403);
        assert.equal((await revoke("invalid")).statusCode, 401);
        assert.equal((await post(url, { ...p, role:"admin" })).statusCode, 400);
        assert.equal((await post("/api/auth/login", { ...credentials, password: randomUUID() })).statusCode, 401);
        const token = (await post("/api/auth/login", credentials)).json().token;
        assert.equal(new Set([a, b, registered, token]).size, 4);
        assert.ok([registered, token].every(key => /^[a-f0-9]{64}$/.test(key)));
        assert.deepEqual((await get(token)).json(), { setupPending:true });
        const headers = { authorization:"Bearer " + token };
        for (const url of ["/api/cart", "/api/restaurants", "/mcp", "/api/genie"]) {
          const method = url === "/mcp" || url === "/api/genie" ? "POST" : "GET";
          assert.equal((await app.inject({ method, url, headers })).statusCode, 403, url);
        }
        const save = (address: string, extra = {}) => app.inject({ method:"PUT", url:"/api/profile",
          headers, payload: { address, diet:p.diet, budget:p.budget, allergens:p.allergens, ...extra } });
        for (const input of ["Mumbai", "14 Test Road", "14 Test Road, Delhi, Mumbai"])
          assert.equal((await save(input)).statusCode, 400);
        assert.equal((await save("14 Test Road, Mumbai", { city:"Pune" })).statusCode, 400);
        assert.equal((await save("14 Test Road, Mumbai")).statusCode, 200);
        const saved = (await get(token)).json();
        assert.deepEqual(saved, { ...p, address: { ...saved.address, line1:"14 Test Road, Mumbai" } });
        assert.equal((await save("15 Oak St, Bangalore 560001")).statusCode, 200);
        assert.equal((await get(registered)).json().city, "Bengaluru");
        assert.equal((await app.inject({ method: "POST", url: "/api/auth/logout",
          headers: { authorization: "Bearer " + token } })).statusCode, 204);
        assert.equal((await get(token)).statusCode, 401);
        assert.equal((await get(registered)).statusCode, 200);
        const another = (await post("/api/auth/login", credentials)).json().token;
        assert.equal((await revoke(registered)).statusCode, 204);
        for (const key of [registered, another]) {
          assert.equal((await get(key)).statusCode, 401);
          assert.equal((await app.inject({ url:"/api/cart", headers:{ authorization:"Bearer " + key } })).statusCode, 401);
        }
        assert.equal((await get(b)).statusCode, 200);
      } finally { await app.close(); }
      throw rollback;
    }, { timeout: 30000 });
  } catch (error) {
    if (error !== rollback) throw error;
  } finally { await db.$disconnect(); }
});

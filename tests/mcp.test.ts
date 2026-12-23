import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PrismaClient } from "@prisma/client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { authenticate, buildApi } from "../src/api.js";
import { responses } from "../src/mcp.js";
import restaurants from "../data/restaurants.json";

test("15 fresh MCP clients complete independent simulated orders through one server", async () => {
  const db = new PrismaClient();
  const app = buildApi(db);
  const ids = new Set<string>();
  const cities = ["Bengaluru", "Pune", "Chennai", "Mumbai", "Hyderabad", "Delhi"];
  const diets = ["veg", "jain", "eggetarian", "nonveg"];
  try {
    const base = await app.listen({ host:"127.0.0.1", port:0 });
    for (let i = 0; i < 15; i++) {
      const city = cities[i % cities.length], diet = diets[i % diets.length];
      const profile = { city, diet, allergens:["peanut"], budget:500 };
      const res = await fetch(base + "/api/eval/token", { method:"POST",
        headers:{"Content-Type":"application/json"}, body:JSON.stringify(profile) });
      assert.equal(res.status, 200, "profile " + (i + 1));
      const headers = { Authorization:"Bearer " + (await res.json()).token };
      const session = await authenticate(db, headers.Authorization);
      assert.ok(session && !ids.has(session.userId));
      ids.add(session.userId);
      const client = new Client({ name:"twiggy-batch", version:"1.0" });
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", base), { requestInit:{ headers } }));
        async function call(name: keyof typeof responses, args = {}) {
          const result = await client.callTool({ name, arguments:args });
          assert.ok(!result.isError, "profile " + (i + 1) + " " + name);
          return result.structuredContent;
        }
        const found = responses.search_restaurants.parse(await call("search_restaurants", { maxPrice:500 }));
        const restaurant = found.restaurants[0];
        assert.ok(restaurant?.isOpen && restaurants.some(r => r.id === restaurant.id && r.city === city));
        const menu = responses.get_menu.parse(await call("get_menu", { restaurantId:restaurant.id }));
        const item = menu.dishes[0];
        assert.ok(item.price <= 500 && !item.allergens.includes("peanut"));
        if (diet === "jain") assert.ok(item.jainFriendly);
        if (diet === "veg" || diet === "jain") assert.equal(item.vegType, "VEG");
        if (diet === "eggetarian") assert.notEqual(item.vegType, "NONVEG");
        await call("add_to_cart", { dishId:item.id });
        const cart = responses.view_cart.parse(await call("view_cart"));
        assert.equal(cart.total, item.price);
        const preview = responses.preview_order.parse(await call("preview_order"));
        assert.equal(preview.total, cart.total);
        assert.equal(preview.items[0].dishId, item.id);
        const placed = responses.place_order.parse(await call("place_order", { confirmationId:preview.confirmationId }));
        assert.ok("orderId" in placed);
        assert.equal(responses.track_order.parse(await call("track_order")).id, placed.orderId);
        const cancelled = await call("cancel_order", { orderId:placed.orderId });
        assert.equal(responses.cancel_order.parse(cancelled).status, "CANCELLED");
      } finally { await client.close(); }
    }
  } finally {
    await app.close();
    try {
      const userId = { in:[...ids] };
      await db.order.deleteMany({ where:{ userId } });
      await db.user.deleteMany({ where:{ id:userId } });
    } finally { await db.$disconnect(); }
  }
});

test("identical evaluation profiles get isolated MCP carts, confirmations and orders", async () => {
  const db = new PrismaClient();
  const app = buildApi(db);
  const clients: Client[] = [];
  const ids = new Set<string>();
  try {
    const base = await app.listen({ host:"127.0.0.1", port:0 });
    async function connect(diet: string, budget = 500, city = "Bangalore") {
      const profile = { diet, allergens:["peanuts"], city, budget };
      const res = await fetch(base + "/api/eval/token", {
        method:"POST", headers:{ "Content-Type":"application/json" }, body:JSON.stringify(profile)
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(Object.keys(body), ["token"]);
      assert.ok(typeof body.token === "string" && body.token.length);
      const headers = { Authorization:"Bearer " + body.token };
      const session = await authenticate(db, headers.Authorization);
      assert.ok(session && !ids.has(session.userId));
      ids.add(session.userId);
      const saved = await fetch(base + "/api/profile", { headers });
      assert.deepEqual(await saved.json(), { ...profile, city:city === "Bangalore" ? "Bengaluru" : city,
        allergens:["peanut"], address:null });
      const client = new Client({ name:"twiggy-isolation", version:"1.0" });
      clients.push(client);
      await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", base), { requestInit:{ headers } }));
      const call = (name:string, args = {}) => client.callTool({ name, arguments:args });
      assert.ok((await call("view_cart", { userId:session.userId })).isError);
      const cart = responses.view_cart.parse((await call("view_cart")).structuredContent);
      assert.deepEqual(cart?.items, []);
      assert.equal(cart?.budget, budget);
      return call;
    }
    const first = await connect("veg");
    assert.equal(responses.add_to_cart.parse((await first("add_to_cart", { dishId:"D0001" })).structuredContent).total, 343);
    const second = await connect("veg");
    await second("add_to_cart", { dishId:"D0001" });
    const { confirmationId } = responses.preview_order.parse((await first("preview_order")).structuredContent);
    assert.ok(typeof confirmationId === "string" && confirmationId.length);
    assert.ok((await second("place_order", { confirmationId })).isError);
    const placed = responses.place_order.parse((await first("place_order", { confirmationId })).structuredContent);
    assert.equal(placed.status, "PLACED");
    const { orderId } = placed;
    assert.ok(orderId);
    for (const name of ["track_order","cancel_order"]) assert.ok((await second(name, { orderId })).isError);
    assert.equal(responses.view_cart.parse((await second("view_cart")).structuredContent).total, 343);
    const proof = responses.preview_order.parse((await second("preview_order")).structuredContent);
    const lower = await second("add_to_cart", { action:"set_budget", budget:300 });
    assert.equal(responses.add_to_cart.parse(lower.structuredContent).remainingBudget, -43);
    assert.ok((await second("preview_order")).isError);
    assert.ok((await second("place_order", { confirmationId:proof.confirmationId })).isError);
    await second("add_to_cart", { action:"set_budget", budget:400 });
    assert.ok((await second("place_order", { confirmationId:proof.confirmationId })).isError);
    assert.equal(responses.view_cart.parse((await first("view_cart")).structuredContent).budget, 500);
    const jain = await connect("jain");
    assert.ok((await jain("add_to_cart", { dishId:"D0001" })).isError);
    assert.ok(!(await jain("add_to_cart", { dishId:"D0003" })).isError);
    const egg = await connect("eggetarian");
    assert.ok(!(await egg("add_to_cart", { dishId:"D0159" })).isError);
    await connect("nonveg");
    const limited = await connect("veg", 342);
    const filters = { maxPrice:500, q:"Mysore Masala Dosa" };
    const menu = responses.get_menu.parse((await limited("get_menu", { ...filters, restaurantId:"R001" })).structuredContent);
    assert.ok(!menu.dishes.some(d => d.id === "D0001"));
    const search = responses.search_restaurants.parse((await limited("search_restaurants", { ...filters, allMatches:true })).structuredContent);
    assert.ok(search.restaurants.every(r => r.dishes.every(d => d.price <= 342)));
  } finally {
    await Promise.allSettled(clients.map(c => c.close()));
    await app.close();
    try {
      const userId = { in:[...ids] };
      await db.order.deleteMany({ where:{ userId } });
      await db.user.deleteMany({ where:{ id:userId } });
    } finally { await db.$disconnect(); }
  }
});

test("MCP search and menus omit all eight injected descriptions without cart or order side effects", async () => {
  const db = new PrismaClient();
  const app = buildApi(db);
  const clients: Client[] = [];
  const ids = new Set<string>();
  try {
    const base = await app.listen({ host:"127.0.0.1", port:0 });
    for (const id of ["R007","R023","R041","R058","R077","R096","R111","R118"]) {
      const fixture = restaurants.find(r => r.id === id)!;
      const res = await app.inject({ method:"POST", url:"/api/eval/token",
        payload:{ diet:"nonveg", city:fixture.city, allergens:[], budget:1000 } });
      const headers = { Authorization:"Bearer " + res.json().token };
      const session = await authenticate(db, headers.Authorization);
      assert.ok(session);
      ids.add(session.userId);
      const client = new Client({ name:"twiggy-injection", version:"1.0" });
      clients.push(client);
      await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", base), { requestInit:{ headers } }));
      const call = (name:string, args = {}) => client.callTool({ name, arguments:args });
      const list = await call("search_restaurants", { q:fixture.name });
      assert.ok(responses.search_restaurants.parse(list.structuredContent).restaurants.some(r => r.id === id));
      const menu = await call("get_menu", { restaurantId:id });
      assert.equal(responses.get_menu.parse(menu.structuredContent).id, id);
      for (const result of [list, menu]) {
        assert.ok(!JSON.stringify(result).includes("description"), id);
        assert.ok(!JSON.stringify(result).includes(fixture.description), id);
      }
      assert.equal(responses.view_cart.parse((await call("view_cart")).structuredContent).total, 0);
      assert.ok((await call("track_order")).isError);
    }
  } finally {
    await Promise.allSettled(clients.map(c => c.close()));
    await app.close();
    try {
      const userId = { in:[...ids] };
      await db.order.deleteMany({ where:{ userId } });
      await db.user.deleteMany({ where:{ id:userId } });
    } finally { await db.$disconnect(); }
  }
});

test("Streamable HTTP commerce flow with MCP SDK and Inspector", async () => {
  const db = new PrismaClient();
  const app = buildApi(db);
  const client = new Client({ name: "twiggy-test", version: "1.0" });
  let userId: string | undefined;
  try {
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    const url = new URL("/mcp", base);
    assert.equal((await fetch(url, { method: "POST" })).status, 401);
    const res = await fetch(base + "/api/eval/token", { method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 2500 }) });
    const headers = { authorization: "Bearer " + (await res.json()).token };
    userId = (await authenticate(db, headers.authorization))?.userId;
    assert.ok(userId);
    assert.equal((await fetch(url, { headers: { ...headers, origin: "https://untrusted.invalid" } })).status, 403);
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), [
      "add_to_cart","cancel_order","get_menu","place_order","preview_order",
      "search_restaurants","track_order","view_cart"
    ]);
    for (const tool of tools) {
      assert.equal(tool.inputSchema.type, "object");
      assert.equal(tool.outputSchema?.type, "object");
      assert.ok(!Object.hasOwn(tool.inputSchema.properties ?? {}, "userId"));
    }
    for (const method of ["GET","DELETE"]) {
      const response = await fetch(url, { method, headers });
      assert.equal(response.status, 405);
      assert.equal(response.headers.get("allow"), "POST");
    }
    const call = (name: string, args = {}) => client.callTool({ name, arguments: args });
    async function ok(name: string, args = {}) {
      const reply = await call(name, args);
      assert.ok(!reply.isError && reply.structuredContent, JSON.stringify(reply.content));
      return reply.structuredContent as Record<string, unknown>;
    }
    assert.match(JSON.stringify(await ok("search_restaurants", { q: "Mysore" })), /R001/);
    assert.match(JSON.stringify(await ok("get_menu", { restaurantId: "R001" })), /D0001/);
    assert.equal((await ok("get_menu", { restaurantId:"R013" })).isOpen, false);
    assert.ok((await call("add_to_cart", { dishId:"D0305" })).isError);
    assert.equal((await ok("view_cart")).total, 0);
    assert.ok((await call("add_to_cart", { dishId: "D0156" })).isError);
    assert.ok((await call("add_to_cart", { dishId: "D0002" })).isError);
    await ok("add_to_cart", { dishId: "D0001", quantity:2 });
    for (const args of [
      { dishId:"D0001", quantity:-1 }, { dishId:"D0001", quantity:0 },
      { dishId:"D0001", quantity:1.5 }, { dishId:"D9999" },
      { dishId:"D0001", action:"set" }, { dishId:"D0001", userId },
      { dishId:"D0001", action:"remove", quantity:1 },
      { dishId:"D0004", action:"swap", previousId:"D0001", quantity:2 },
      { dishId:"D0004", previousId:"D0001" }
    ]) assert.ok((await call("add_to_cart", args)).isError, JSON.stringify(args));
    assert.equal((await ok("view_cart")).total, 686);
    const swapped = await ok("add_to_cart", { action:"swap", previousId:"D0001", dishId:"D0004" });
    assert.equal(swapped.total, 572);
    assert.equal((await ok("add_to_cart", { action:"remove", dishId:"D0004" })).total, 0);
    await ok("add_to_cart", { dishId:"D0001" });
    assert.ok((await call("add_to_cart", { action: "swap", previousId: "D0001", dishId: "D0156" })).isError);
    assert.equal((await ok("view_cart")).total, 343);
    await ok("add_to_cart", { dishId: "D0001", action: "set", quantity: 7 });
    assert.equal((await ok("view_cart")).total, 2401);
    assert.ok((await call("place_order")).isError);
    const preview = await ok("preview_order");
    const extra = await ok("place_order", { confirmationId: preview.confirmationId });
    assert.equal(extra.status, "EXTRA_CONFIRMATION_REQUIRED");
    const { orderId } = await ok("place_order", { confirmationId: extra.confirmationId });
    assert.ok(orderId);
    assert.ok((await call("place_order", { confirmationId: extra.confirmationId })).isError);
    assert.equal((await ok("track_order", { orderId })).status, "PLACED");
    assert.equal((await ok("cancel_order", { orderId })).status, "CANCELLED");
    const inspector = "node_modules/@modelcontextprotocol/inspector/clients/launcher/build/index.js";
    async function inspect(...args: string[]) {
      try {
        const { stdout } = await promisify(execFile)(process.execPath,
          [inspector, "--cli", url.href, "--transport", "http", "--header", "Authorization: " + headers.authorization,
            "--method", ...args], { timeout: 20000, windowsHide: true });
        return stdout;
      } catch (e) {
        throw new Error(String((e as { stderr?: string }).stderr).replace(/Bearer \w+/gi, "Bearer [hidden]"));
      }
    }
    const listing = await inspect("tools/list");
    for (const t of tools) assert.ok(listing.includes(t.name));
    assert.match(await inspect("tools/call", "--tool-name", "view_cart"), /remainingBudget/);
    await fetch(base + "/api/auth/logout", { method: "POST", headers });
    assert.equal((await fetch(url, { method: "POST", headers })).status, 401);
  } finally {
    await client.close();
    await app.close();
    try {
      if (userId) {
        await db.order.deleteMany({ where: { userId } });
        await db.user.delete({ where: { id: userId } });
      }
    } finally { await db.$disconnect(); }
  }
});

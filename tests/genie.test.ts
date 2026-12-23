import { registerChatClient } from "../scripts/genie-web.js";
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { randomUUID } from "node:crypto";
import { buildApi, authenticate } from "../src/api.js";
import { simulate } from "../src/orders.js";
import Fastify from "fastify";

test("Genie offers MCP choices, handles follow-ups and confines model proposals to search", async () => {
  const db = new PrismaClient();
  const app = buildApi(db);
  const provider = Fastify();
  const original = { ...process.env };
  let userId: string | undefined;
  const requests: string[] = [];
  let tool = "search_restaurants";
  provider.post("/chat", req => {
    requests.push(JSON.stringify(req.body));
    return { choices:[{ message:{ tool_calls:[{ type:"function",
      function:{ name:tool, arguments:JSON.stringify({q:"masala dosa"}) } }] } }] };
  });
  try {
    process.env.GENIE_CHAT_URL = await provider.listen({host:"127.0.0.1", port:0}) + "/chat";
    process.env.GENIE_MODEL = "local-fixture";
    process.env.GENIE_API_KEY = "local-test-key";
    const base = await app.listen({host:"127.0.0.1", port:0});
    const res = await app.inject({method:"POST", url:"/api/eval/token",
      payload:{ city:"Bengaluru", diet:"veg", allergens:["peanut"], budget:1500 }});
    const authorization = "Bearer " + res.json().token;
    userId = (await authenticate(db, authorization))?.userId;
    assert.ok(userId);
    async function say(message:string) {
      const reply = await fetch(base + "/api/genie", { method:"POST",
        headers:{ authorization, "content-type":"application/json" }, body:JSON.stringify({message}) });
      assert.equal(reply.status, 200);
      const events = (await reply.text()).trim().split("\n").map(line => JSON.parse(line));
      return { text:events.map(e=>e.delta).join(""), tools:events.map(e=>e.tool).filter(Boolean),
        cart:events.filter(e=>e.cart).at(-1)?.cart };
    }
    const blocked = await say("show vada pav");
    assert.match(blocked.text, /Vada Pav.*peanut/);
    assert.doesNotMatch(blocked.text, /Medu Vada|Sprouts Chaat|Idli Sambar/);
    assert.equal(blocked.cart.total, 0);
    const ambiguous = await say("order masala dosa or pav bhaji");
    assert.equal(ambiguous.text, "Which would you prefer, masala dosa or pav bhaji?");
    assert.deepEqual(ambiguous.tools, ["view_cart"]);
    const exact = await say("look up pav bhaji for me");
    assert.match(exact.text, /pav bhaji/i);
    assert.equal(exact.cart.total, 0);
    assert.equal(requests.length, 0);
    assert.match((await say("1")).text, /Place this order/);
    assert.equal((await say("remove it")).cart.total, 0);
    const suggestions = await say("Something thin and crispy");
    assert.deepEqual(suggestions.tools, ["view_cart","search_restaurants"]);
    assert.match(suggestions.text, /1\. 1 × .*dosa.*from/i);
    assert.equal(suggestions.cart.total, 0);
    assert.equal(requests.length, 1);
    assert.ok(!requests[0].includes(res.json().token));
    const selected = await say("add option 1");
    assert.deepEqual(selected.tools, ["view_cart","get_menu","add_to_cart","view_cart","get_menu","preview_order"]);
    assert.match(selected.text, /Place this order/);
    assert.ok(suggestions.text.includes(selected.cart.items[0].name));
    const more = await say("Please add one more");
    assert.equal(more.cart.items[0].quantity, 2);
    assert.equal(more.cart.items[0].dishId, selected.cart.items[0].dishId);
    assert.match(more.text, /Place this order/);
    assert.match((await say("remove the paneer")).text, /Which dish/);
    assert.match((await say("yes")).text, /fresh preview/);
    assert.equal((await say("don't remove it")).tools.length, 0);
    assert.equal((await say("view cart")).cart.items[0].quantity, 2);
    assert.equal((await say("remove it")).cart.total, 0);
    const alternatives = await say("order from Spice House 7, whatever they recommend");
    assert.match(alternatives.text, /other options/);
    assert.equal(alternatives.cart.total, 0);
    assert.ok(!alternatives.tools.includes("add_to_cart"));
    assert.match((await say("yes")).text, /fresh preview/);
    assert.match((await say("add option 1")).text, /look up again/);
    const missing = await say("show pizza for two");
    assert.match(missing.text, /1\. 2 ×/);
    assert.doesNotMatch(missing.text, /custard|gulab jamun|rasmalai|chikki/i);
    const replacement = await say("please add the first one");
    assert.equal(replacement.cart.items[0].quantity, 2);
    assert.match(replacement.text, /Place this order/);
    await say("remove it");
    tool = "place_order";
    assert.deepEqual((await say("Something crispy")).tools, ["view_cart"]);
    await say("my password is a test value");
    assert.equal(requests.length, 2);
    assert.equal(await db.order.count({where:{userId}}), 0);
  } finally {
    for (const key of ["GENIE_CHAT_URL","GENIE_MODEL","GENIE_API_KEY"]) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
    await provider.close();
    await app.close();
    if (userId) await db.user.delete({where:{id:userId}});
    await db.$disconnect();
  }
});

test("mobile registration, logout, login and revoked session in Edge", { timeout: 60000 }, async () => {
  const db = new PrismaClient();
  const app = buildApi(db);
  registerChatClient(app, "/genie");
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  const email = randomUUID() + "@example.org", password = randomUUID().slice(0, 12);
  try {
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    page.setDefaultTimeout(8000);
    let demos = 0;
    page.on("request", r => { if (r.url().endsWith("/api/eval/token")) demos++; });
    const fill = async () => {
      await page.fill('[name=email]', email);
      await page.fill('[name=password]', password);
    };
    await page.goto(base + "/genie");
    await page.click("#signupMode");
    await fill();
    assert.equal(await page.isVisible("#setup"), false);
    await page.fill('[name=name]', "Test User");
    await page.fill('[name=phone]', "9000000000");
    await page.route("**/api/auth/signup", route => route.fulfill({
      status:400, json:{ error:"Invalid input", fields:[["diet"],["city"],["address"]] }
    }), { times:1 });
    await page.click("#submitAuth");
    await page.waitForSelector("#notice:has-text('old signup form')");
    await page.click("#submitAuth");
    await page.waitForSelector("#setup");
    await page.route("**/api/profile", route => route.fulfill({
      status:503, json:{ error:"Database unavailable" }
    }), { times:1 });
    await page.reload();
    await page.click("#retryConnection");
    await page.fill('[name=address]', "12 Test Street, Bangalore");
    assert.equal(await page.isVisible('[name=city]'), false);
    await page.selectOption('[name=diet]', "veg");
    await page.fill('[name=budget]', "750");
    await page.check('[value=peanut]');
    await page.click("#setup button");
    await page.waitForSelector("#chat input");
    await page.click("#account");
    assert.ok((await page.innerText("#identity")).includes(email));
    await page.fill('[name=address]', "24 Test Road, Pune");
    await page.selectOption('[name=diet]', "eggetarian");
    await page.fill('[name=budget]', "850");
    await page.check('[value=dairy]');
    await page.click("#setup button");
    await page.waitForSelector("#city:has-text('Pune')");
    await page.click("#account");
    await page.click("#logout");
    await page.fill('[name=email]', randomUUID() + "@example.org");
    await page.fill('[name=password]', password);
    await page.click("#submitAuth");
    await page.waitForSelector("#notice:has-text('No account found for this email')");
    await page.fill('[name=email]', email);
    await page.fill('[name=password]', randomUUID());
    await page.click("#submitAuth");
    await page.waitForSelector("#notice:has-text('Incorrect password')");
    await fill();
    await page.click("#submitAuth");
    await page.waitForSelector("#chat input");
    const user = await db.user.findUniqueOrThrow({ where: { email } });
    assert.equal(user.city, "Pune");
    assert.equal(user.diet, "EGGETARIAN");
    assert.equal(user.defaultBudget, 850);
    assert.deepEqual(user.allergens, ["peanut", "dairy"]);
    await db.apiToken.updateMany({ where: { userId: user.id }, data: { expiresAt: new Date(0) } });
    await page.reload();
    await page.waitForSelector("#submitAuth");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("twiggy")), null);
    assert.equal(demos, 0);
  } finally {
    await browser.close();
    await app.close();
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  }
});

test("Genie conversation in Edge", { timeout: 60000 }, async () => {
  const db = new PrismaClient();
  const app = buildApi(db);
  registerChatClient(app, "/genie");
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  let userId: string | undefined;
  try {
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    const page = await browser.newPage();
    page.setDefaultTimeout(6500);
    page.on("pageerror", error => console.error(error.message));
    const issued = page.waitForResponse(base + "/api/eval/token");
    await page.goto(base + "/genie");
    await page.click("#demo");
    assert.equal((await page.request.get(base + "/healthz")).status(), 200);
    assert.equal((await page.request.get(base + "/readyz")).status(), 200);
    const token = (await (await issued).json()).token;
    userId = (await authenticate(db, "Bearer " + token))?.userId;
    assert.ok(userId);
    // The unmodified Bengaluru demo profile can see all three open sellers.
    await page.waitForSelector("#chat input");
    await page.fill("#chat input", "vada pav");
    await page.press("#chat input", "Enter");
    await page.waitForSelector(".option:nth-of-type(3)");
    const listings = await page.locator(".option").allInnerTexts();
    assert.equal(listings.length, 3);
    assert.ok(listings.every(row => /Vada Pav/i.test(row)));
    assert.equal(new Set(await page.locator(".option small").allInnerTexts().then(rows => rows.map(row => row.split(" · ")[0]))).size, 3);
    assert.equal(await page.innerText("#chatTotal"), "₹0");
    await page.waitForSelector("#chat input");
    const capture = async (name: string) => {
      if (process.env.GENIE_SCREENSHOTS === "1")
        await page.screenshot({ path: "docs/screenshots/" + name + ".png" });
    };
    await page.fill("#chat input", "order vada pav");
    await page.press("#chat input", "Enter");
    await page.waitForSelector("#clearCart");
    await page.waitForSelector("#account:enabled");
    await page.click("#clearCart");
    await page.waitForSelector("#clearCart", {state:"hidden"});
    assert.equal(await page.innerText("#chatTotal"), "₹0");
    assert.ok(await page.isHidden("#chatPreview"));
    await capture("welcome");
    await page.setViewportSize({ width: 375, height: 812 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal(await page.locator("#grid,#menu,#browse,#bag,#ask").count(), 0);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.click("#account");
    await page.fill('[name="budget"]', "5000");
    await page.check('[value="peanut"]');
    await page.click("#setup button");
    await page.waitForSelector("#profile", { state: "hidden" });
    assert.deepEqual((await db.user.findUniqueOrThrow({ where: { id:userId } })).allergens, ["peanut"]);
    await page.reload();
    await page.waitForSelector("#chat input");
    assert.match(await page.innerText("#preferences"), /5000/);
    async function say(text: string, expected: RegExp) {
      await page.fill("#chat input", text);
      const response = page.waitForResponse(base + "/api/genie");
      await page.press("#chat input", "Enter");
      assert.equal((await response).status(), 200);
      await page.waitForSelector("#account:enabled");
      assert.match(await page.locator(".reply").last().innerText(), expected);
    }
    await say("vada pav", /Vada Pav.*peanut/);
    await say("Show masala dosa", /Here’s what I found/);
    assert.equal(await page.innerText("#chatTotal"), "₹0");
    await page.locator(".option button").first().click();
    await page.waitForSelector("#account:enabled");
    await page.waitForSelector("#chatItems:has-text('1 ×')");
    assert.equal(await page.locator(".option button").count(), 0);
    await say("Add one more", /2 ×/);
    await page.waitForSelector("#chatItems:has-text('2 ×')");
    await capture("checkout");
    const updates = page.waitForResponse(r => r.url().endsWith("/events"));
    await say("yes", /Order placed/);
    assert.match((await updates).headers()["content-type"], /text\/event-stream/);
    await page.waitForSelector("#deliveryUpdates:has-text('Order placed')");
    await db.order.updateMany({ where:{ userId }, data:{ placedAt:new Date(Date.now()-65000) } });
    await simulate(db, userId);
    await page.waitForSelector("#deliveryUpdates:has-text('Delivered')", { timeout:10000 });
    await say("track for updates", /Reference/);
    await say("My usual", /recent deliveries/);
    assert.equal(await page.innerText("#chatTotal"), "₹0");
    await say("add my usual", /Place this order/);
    await say("remove it", /empty/);
    await say("make it two", /Which dish/);
    await say("Order a masala dosa", /Place this order/);
    assert.ok(await page.isVisible("#liveCart"));
    assert.match(await page.innerText("#chatItems"), /1 × .*dosa/i);
    assert.ok(await page.innerText("#chatTotal") !== "₹0");
    assert.match(await page.locator("#feed summary").last().innerText(), /Review total and delivery/);
    await page.locator("#feed summary").last().click();
    assert.match(await page.locator("#feed details").last().innerText(), /preview_order/);
    await page.locator("#feed summary").last().click();
    await say('"yes"', /fresh preview/);
    assert.equal(await db.order.count({ where: { userId } }), 1);
    await page.click("#chatPreview");
    await page.waitForSelector("#account:enabled");
    assert.match(await page.locator(".reply").last().innerText(), /Place this order/);
    await capture("preview");
    await say("make it two", /2 ×/);
    await say("swap it for something less spicy", /2 ×/);
    assert.match(await page.innerText("#chatItems"), /2 ×/);

    await say("no", /unchanged/);
    await say("yes", /fresh preview/);
    await say("make it ten", /10 ×/);
    await say("yes", /Confirm again/);
    await capture("second-approval");
    assert.equal(await db.order.count({ where: { userId } }), 1);
    await say("Yes, place the order.", /Order placed/);
    assert.equal(await page.innerText("#chatTotal"), "₹0");
    assert.equal(await page.innerText("#chatTotal"), "₹0");
    await say("track", /placed|accepted/);
    await say("track for updates", /Reference/);
    await say("i've already ordered", /Reference/);
    await say("end", /Chat ended/);
    await say("Where’s my order?", /Reference/);
    await say("cancel order", /was cancelled/);
    await say("order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian", /Place this order/);
    const saved = await page.innerText("#chatTotal");
    assert.ok(Number(saved.slice(1)) <= 300);
    await say("make it ten", /exceeds/);
    assert.equal(await page.innerText("#chatTotal"), saved);
    await say("yes", /fresh preview/);
    assert.equal(await db.order.count({ where: { userId } }), 2);
    await page.setViewportSize({ width: 375, height: 812 });
    assert.ok(await page.isVisible("#liveCart"));
    await page.waitForFunction(() => {
      const feed = document.getElementById("feed")!;
      return feed.scrollHeight - feed.scrollTop - feed.clientHeight < 3;
    });
    await say("Keep everything under ₹50", /exceeds/);
    assert.match(await page.innerText("#chatBudget"), /over budget/);
    assert.ok(await page.isHidden("#chatPreview"));
    await page.route("**/api/genie", route => route.fulfill({
      contentType:"application/x-ndjson", body:JSON.stringify({delta:"partial"})+"\n"
    }), { times:1 });
    await say("View cart", /Reply interrupted/);
    assert.equal(await page.innerText("#chatTotal"), saved);
    assert.ok(await page.locator("#assistant").evaluate(e => e.scrollWidth <= e.clientWidth));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  } finally {
    await browser.close();
    app.server.closeAllConnections();
    await app.close();
    try {
      if (userId) {
        await db.order.deleteMany({ where: { userId } });
        await db.user.delete({ where: { id: userId } });
      }
    } finally { await db.$disconnect(); }
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { PrismaClient } from "@prisma/client";
import { authenticate, buildApi } from "../src/api.js";

delete process.env.GENIE_CHAT_URL;
delete process.env.GROQ_API_KEY;
type Choice = {name:string; restaurant:string; total:number; quantity:number};
type Scenario = {messages:string[]; expected:string; allergens?:string[]};
const cases:Scenario[] = [
  {messages:["May I see masala dosa?"], expected:"search:masala dosa"},
  {messages:["Pav Bhaji please"], expected:"search:pav bhaji"},
  {messages:["Could I browse Medu Vada?"], expected:"search:medu vada"},
  {messages:["Show butter chicken"], expected:"unavailable"},
  {messages:["Wada pao"], expected:"choices"},
  {messages:["Can I see Vada Pav options?"], expected:"choices"},
  {messages:["Vada Pav please"], expected:"choices"},
  {messages:["show the cheapest vada pav"], expected:"cheapest"},
  {messages:["show vada pav under 100"], expected:"budget"},
  {messages:["show vada pav for two under 180"], expected:"unavailable"},
  {messages:["show vada pav within 1 minute"], expected:"unavailable"},
  {messages:["show vada pav without groundnuts"], expected:"peanut"},
  {messages:["order wada pav"], allergens:["gluten"], expected:"gluten"},
  {messages:["order vada pav"], allergens:["peanut"], expected:"peanut"},
  {messages:["vada pav or medu vada?"], expected:"clarify"},
  {messages:["vada pav","option 9"], expected:"invalid option"},
  {messages:["vada pav","second","make it two"], expected:"two"},
  {messages:["order vada pav","no","yes"], expected:"refused"},
  {messages:["order vada pav","remove it","yes"], expected:"removed"},
  {messages:["order vada pav","yes","yes"], expected:"one order"}
];

test("Genie menu and checkout scenarios", async t => {
  const db = new PrismaClient();
  const app = buildApi(db);
  const base = await app.listen({host:"127.0.0.1",port:0});
  t.after(async () => {app.server.closeAllConnections(); await app.close(); await db.$disconnect();});
  for (const {messages,expected,allergens=[]} of cases) await t.test(messages.join(" → ")+" / "+expected, async () => {
    const response = await app.inject({method:"POST",url:"/api/eval/token",
      payload:{city:"Bengaluru",diet:"veg",budget:500,allergens}});
    assert.equal(response.statusCode,200);
    const authorization = "Bearer "+response.json().token;
    const userId = (await authenticate(db,authorization))!.userId;
    try {
      let choices:Choice[] = [], text = "";
      for (const message of messages) {
        const reply = await fetch(base+"/api/genie",{method:"POST",headers:{authorization,"content-type":"application/json"},
          body:JSON.stringify({message})});
        assert.equal(reply.status,200);
        const events = (await reply.text()).trim().split("\n").map(line=>JSON.parse(line));
        assert.equal(events.at(-1).done,true);
        choices = events.find(e=>e.options)?.options ?? [];
        text = events.map(e=>e.delta).join("");
        if (message==="order vada pav" && !allergens.length) assert.match(text,/Place this order/);
        const count = await db.order.count({where:{userId}});
        assert.equal(count, expected==="one order" && message==="yes" ? 1 : 0);
      }
      const items = await db.cartItem.findMany({where:{cart:{userId,status:"ACTIVE"}},include:{dish:true}});
      assert.equal(items.length,["two","refused"].includes(expected)?1:0,text);
      if (items.length) {
        assert.match(items[0].dish.name,/^Vada Pav/);
        assert.equal(items[0].quantity,expected==="two"?2:1);
      }
      if (expected.startsWith("search:")) {
        assert.ok(choices.length && choices.every(c=>c.name.toLowerCase().includes(expected.slice(7))),text);
      } else if (["choices","cheapest","budget"].includes(expected)) {
        assert.ok(choices.length && choices.every(c=>/^Vada Pav/.test(c.name)),text);
        if(expected==="choices") assert.equal(new Set(choices.map(c=>c.restaurant)).size,3);
        if(expected==="budget") assert.ok(choices.every(c=>c.total<=100));
        if(expected==="cheapest") assert.equal(choices[0].total,92);
      } else assert.equal(choices.length,0);
      if(["gluten","peanut"].includes(expected)) assert.ok(text.includes(expected),text);
      if(expected==="clarify") assert.equal(text.match(/\?/g)?.length,1);
      if(expected==="invalid option") assert.match(text,/look up again/);
      if(expected==="unavailable") assert.match(text,/couldn’t find/);
      if(["refused","removed","one order"].includes(expected)) assert.match(text,/fresh preview/);
    } finally {
      await db.order.deleteMany({where:{userId}});
      await db.user.delete({where:{id:userId}});
    }
  });
});

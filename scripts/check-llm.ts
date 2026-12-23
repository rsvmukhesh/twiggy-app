import "./ollama.js";
import "dotenv/config";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { authenticate, buildApi } from "../src/api.js";

async function main() {
  const db = new PrismaClient();
  const app = buildApi(db);
  let userId: string | undefined;
  try {
    const base = await app.listen({host:"127.0.0.1", port:0});
    const res = await app.inject({method:"POST", url:"/api/eval/token",
      payload:{city:"Bangalore", diet:"veg", allergens:["peanuts"], budget:500}});
    assert.equal(res.statusCode, 200);
    const authorization = "Bearer " + res.json().token;
    userId = (await authenticate(db, authorization))?.userId;
    assert.ok(userId);
    const start = performance.now();
    const reply = await fetch(base + "/api/genie", {
      method:"POST", headers:{authorization,"content-type":"application/json"},
      body:JSON.stringify({message:"Find pav bhaji for me"}), signal:AbortSignal.timeout(40000)
    });
    assert.ok(reply.ok);
    const events = (await reply.text()).trim().split("\n").map(line => JSON.parse(line));
    const usage = events.find(e => e.modelUsage)?.modelUsage;
    assert.ok(usage, "No live model response. Check Ollama and the model download.");
    const tools = events.filter(e => e.tool).map(e => e.tool);
    assert.deepEqual(tools, ["view_cart","search_restaurants"]);
    const options = events.find(e=>e.options)?.options;
    assert.ok(options?.length && options.every((d:{name:string;total:number}) =>
      /pav bhaji/i.test(d.name) && d.total <= 500), "No matching catalog suggestions");
    assert.equal(await db.order.count({where:{userId}}), 0);
    console.log(JSON.stringify({ model:process.env.GENIE_MODEL, tokens:usage.tokens,
      tools, suggestions:options.length, ms:Math.round(performance.now()-start) }));
  } finally {
    await app.close();
    try { if (userId) await db.user.delete({where:{id:userId}}); }
    finally { await db.$disconnect(); }
  }
}
main().catch(error => {
  console.error(error instanceof assert.AssertionError ? error.message : "Check the seeded database and local Ollama service.");
  process.exitCode = 1;
});

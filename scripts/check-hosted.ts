import assert from "node:assert/strict";

const base = "https://twiggy-genie-api-jwqk.onrender.com";
async function post(path:string, body:object, token?:string) {
  const response = await fetch(base + path, {
    method:"POST", redirect:"error", signal:AbortSignal.timeout(90000),
    headers:{"Content-Type":"application/json", ...(token ? {Authorization:"Bearer " + token} : {})},
    body:JSON.stringify(body)
  });
  if (!response.ok) throw new Error(path + " returned HTTP " + response.status);
  return response;
}

async function main() {
  const session = await post("/api/eval/token", {
    city:"Bengaluru", diet:"veg", allergens:["peanut"], budget:500
  });
  const {token} = await session.json();
  assert.ok(typeof token === "string" && token);
  try {
    const reply = await post("/api/genie", {message:"Find pav-bhaji for me"}, token);
    const events = (await reply.text()).trim().split("\n").map(line => JSON.parse(line));
    const tokens = events.find(e => e.modelUsage)?.modelUsage.tokens;
    assert.ok(Number.isSafeInteger(tokens) && tokens > 0, "No hosted usage reported. Check provider configuration and quota.");
    assert.deepEqual(events.map(e => e.tool).filter(Boolean), ["view_cart","search_restaurants"]);
    const options = events.find(e => e.options)?.options;
    assert.ok(options?.length && options.every((o:{name:string,total:number}) =>
      /pav bhaji/i.test(o.name) && o.total <= 500));
    console.log("Verified hosted model search:", tokens, "tokens,", options.length, "suggestions");
  } finally {
    await post("/api/auth/logout", {}, token);
  }
}
main().catch(error => {
  console.error(error instanceof assert.AssertionError ? error.message : "Hosted check failed. Verify service readiness.");
  process.exitCode = 1;
});

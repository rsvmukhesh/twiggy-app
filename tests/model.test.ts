import assert from "node:assert/strict";
import {test} from "node:test";
import {interpret} from "../src/model.js";

test("Groq isolates credentials, validates one search and handles provider failures", async t => {
  const original = process.env;
  process.env = {...original, GROQ_API_KEY:"fixture", GENIE_CHAT_URL:"", GENIE_API_KEY:""};
  t.after(() => { process.env = original; });
  let tool = "search_restaurants";
  let status = 200;
  const requests = t.mock.method(globalThis, "fetch", async (url:URL, init:RequestInit) => {
    return Response.json({usage:{total_tokens:123},choices:[{message:{content:JSON.stringify({q:"pav bhaji",maxPrice:null,maxEta:null,veg:null}),tool_calls:tool==="search_restaurants"?undefined:[
      {function:{name:tool,arguments:JSON.stringify({q:"pav bhaji"})}}
    ]}}]}, {status});
  });
  for (const text of ["phone 1234567890","email a@example.org","gsk_private","Bearer abc"])
    assert.equal(await interpret(text), undefined);
  assert.equal(requests.mock.callCount(),0);
  let usage;
  assert.deepEqual(await interpret("find pav-bhaji", n => usage = n), {q:"pav bhaji"});
  assert.equal(usage,123);
  const [url,init] = requests.mock.calls[0].arguments;
  assert.equal(String(url),"https://api.groq.com/openai/v1/chat/completions");
  assert.equal(init?.redirect,"error");
  assert.equal(new Headers(init?.headers).get("Authorization"),"Bearer fixture");
  const body = JSON.parse(String(init?.body));
  assert.equal(body.model,"openai/gpt-oss-20b");
  assert.equal(body.tools,undefined);
  assert.equal(body.response_format.json_schema.strict,true);
  tool = "place_order";
  assert.equal(await interpret("dinner"),undefined);
  tool = "search_restaurants";
  status = 429;
  assert.equal(await interpret("dinner"),undefined);
  process.env.GENIE_CHAT_URL = "https://example.org";
  process.env.GENIE_MODEL = "other";
  assert.equal(await interpret("dinner"),undefined);
  assert.equal(requests.mock.callCount(),3);
});

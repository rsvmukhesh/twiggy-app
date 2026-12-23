import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";

class CheckFailure extends Error {}
const expected = ["search_restaurants", "get_menu", "add_to_cart", "view_cart",
  "preview_order", "place_order", "track_order", "cancel_order"];

async function main() {
  const base = new URL(process.argv[2] ?? "http://127.0.0.1:3000");
  if (base.username || base.password || base.search || base.hash || base.pathname !== "/" ||
    !(base.protocol === "https:" || (base.protocol === "http:" && ["localhost","127.0.0.1","[::1]"].includes(base.hostname))))
    throw new CheckFailure("Use an HTTPS origin or local HTTP origin.");
  const endpoint = new URL("/mcp", base);
  const request = (path: string, init: RequestInit) =>
    fetch(new URL(path, base), { ...init, redirect:"error", signal:AbortSignal.timeout(20000) });
  const anonymous = await request("/mcp", { method:"POST" });
  if (anonymous.status !== 401) throw new CheckFailure("Expected 401 without a bearer token.");
  const profile = { diet:"veg", allergens:["peanuts"], city:"Bangalore", budget:500 };
  const res = await request("/api/eval/token", {
    method:"POST", headers:{ "Content-Type":"application/json" }, body:JSON.stringify(profile)
  });
  if (res.status !== 200) throw new CheckFailure("Token request returned HTTP " + res.status);
  const session = await res.json();
  if (!session || typeof session.token !== "string" || !session.token)
    throw new CheckFailure("Expected a nonempty token.");
  const headers = { Authorization:"Bearer " + session.token };
  const client = new Client({ name:"twiggy-contract-check", version:"1.0" });
  try {
    if (Object.keys(session).length !== 1) throw new CheckFailure("Unexpected token response fields.");
    await client.connect(new StreamableHTTPClientTransport(endpoint, {
      requestInit:{ headers, redirect:"error" }
    }));
    const { tools } = await client.listTools();
    if (tools.length !== expected.length || !expected.every(name =>
      tools.some(t => t.name === name && t.inputSchema.type === "object" && t.outputSchema?.type === "object")))
      throw new CheckFailure("Expected all eight typed commerce tools.");
    const menu = await client.callTool({ name:"get_menu", arguments:{ restaurantId:"R001" } });
    const shape = z.object({ id:z.literal("R001"), dishes:z.array(z.object({
      id:z.string(), vegType:z.literal("VEG"), price:z.number().max(profile.budget),
      allergens:z.array(z.string()).refine(a => !a.includes("peanut"))
    })).refine(rows => rows.some(d => d.id === "D0001")) });
    if (menu.isError || !shape.safeParse(menu.structuredContent).success)
      throw new CheckFailure("Expected a profile-compatible seeded menu containing D0001.");
    const cart = await client.callTool({ name:"view_cart", arguments:{} });
    const empty = z.object({ items:z.array(z.unknown()).length(0), total:z.literal(0), budget:z.literal(profile.budget) });
    if (cart.isError || !empty.safeParse(cart.structuredContent).success)
      throw new CheckFailure("Expected an empty cart with the supplied budget.");
  } finally {
    await client.close().catch(() => {});
    const logout = await request("/api/auth/logout", { method:"POST", headers });
    if (logout.status !== 204) throw new CheckFailure("Session revocation failed.");
  }
  const revoked = await request("/mcp", { method:"POST", headers });
  if (revoked.status !== 401) throw new CheckFailure("Revoked bearer was not rejected.");
  console.log("PASS: fresh token, MCP initialization, eight typed tools, filtered menu, empty cart, bearer rejection and revocation.");
}

main().catch(error => {
  // Never print transport errors containing request headers or response bodies.
  console.error(error instanceof CheckFailure
    ? error.message : "MCP check failed. Check the origin, server readiness and MCP transport.");
  process.exitCode = 1;
});

import { z } from "zod";

const query = z.strictObject({
  q: z.string().trim().min(1).max(80),
  maxPrice: z.int().positive().optional(),
  maxEta: z.int().positive().optional(),
  veg: z.boolean().optional()
});

// The model can propose a search only. It never receives credentials for MCP.
export async function interpret(message: string, report?: (tokens:number | null) => void) {
  if (/\b(?:bearer|password|api[ _-]?key|access[ _-]?token)\b|\b[a-f0-9]{64}\b/i.test(message)) return;
  const groq = !process.env.GENIE_CHAT_URL && !!process.env.GROQ_API_KEY?.trim();
  const url = groq ? "https://api.groq.com/openai/v1/chat/completions" : process.env.GENIE_CHAT_URL;
  const model = groq ? "openai/gpt-oss-20b" : process.env.GENIE_MODEL;
  const key = groq ? process.env.GROQ_API_KEY?.trim() : process.env.GENIE_API_KEY;
  if (!url || !model) return;
  try {
    const endpoint = new URL(url);
    const local = ["127.0.0.1","localhost","[::1]"].includes(endpoint.hostname);
    const structured = local && model.startsWith("qwen3");
    if (!local && (!key || endpoint.protocol !== "https:")) return;
    if (!local && /@|https?:\/\/|\d[\d ()+-]{7,}\d|\b(?:gsk_|sk-|ghp_)|\b(?:address|otp|pin|token|secret|phone)\b/i.test(message)) return;
    const res = await fetch(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(local ? 30000 : 10000),
      headers: { ...(key ? { Authorization: "Bearer " + key } : {}), "Content-Type": "application/json" },
      body: JSON.stringify({ model, ...(local ? { temperature:0, max_tokens:640 } :
        groq ? { temperature:0, max_completion_tokens:512, reasoning_effort:"low" } : {}), messages: [
        { role: "system", content: "Extract an English dish or cuisine for catalog search. Keep q short. Never invent a preference. If ambiguous do not call a tool. maxPrice is total rupees, maxEta is minutes." },
        ...(structured ? [{role:"system", content:"Return a JSON search object. Use q for the dish name only, or return {} if unclear. Omit unspecified filters."}] : []),
        ...(groq ? [{role:"system", content:"Return only JSON search filters. Normalize hyphenated dish names to spaces. Set q to null for ambiguous requests. Use null for every unspecified filter."}] : []),
        { role: "user", content: structured
          ? message.replace(/([a-z])-(?=[a-z])/gi, "$1 ") + " /no_think" : message }
      ], ...(groq ? {response_format:{type:"json_schema", json_schema:{
        name:"catalog_search", strict:true, schema:{
          type:"object", additionalProperties:false, required:["q","maxPrice","maxEta","veg"],
          properties:{q:{type:["string","null"]}, maxPrice:{type:["integer","null"]},
            maxEta:{type:["integer","null"]},veg:{type:["boolean","null"]}}
        }
      }}} : structured ? {response_format:{type:"json_schema", json_schema:{
        name:"catalog_search", schema:z.toJSONSchema(query.partial())
      }}} : {tools: [{ type: "function", function: { name: "search_restaurants",
        description: "Find a dish or cuisine", parameters: z.toJSONSchema(query) } }]}) })
    });
    if (!res.ok) {
      if (groq) {
        const code = (await res.json().catch(() => null))?.error?.code;
        const known = ["invalid_api_key","model_not_found","model_decommissioned",
          "tool_use_failed","rate_limit_exceeded","invalid_request_error","organization_restricted"];
        console.warn("Genie Groq HTTP status", res.status, known.includes(code) ? code : "unspecified");
      }
      return;
    }
    const response = await res.json();
    const tokens = response.usage?.total_tokens;
    report?.(Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : null);
    if (groq) {
      const message = response.choices?.[0]?.message;
      if (!message?.content || message.tool_calls?.length || message.refusal) return;
      const values = z.strictObject({q:z.string().nullable(),maxPrice:z.number().nullable(),
        maxEta:z.number().nullable(),veg:z.boolean().nullable()}).parse(JSON.parse(message.content));
      if (!values.q) return;
      return query.parse(Object.fromEntries(Object.entries(values).filter(([,v]) => v !== null)));
    }
    if (structured) return query.parse(JSON.parse(response.choices[0].message.content));
    const calls = response.choices?.[0]?.message?.tool_calls;
    if (!Array.isArray(calls) || calls.length !== 1) return;
    const fn = calls[0]?.function;
    if (fn?.name === "search_restaurants") return query.parse(JSON.parse(fn.arguments));
  } catch (error) {
    if (groq) console.warn("Genie Groq request failed", error instanceof z.ZodError ?
      "validation" : error instanceof SyntaxError ? "invalid JSON" :
      error instanceof Error && error.name === "TimeoutError" ? "timeout" : "transport");
    return;
  }
}

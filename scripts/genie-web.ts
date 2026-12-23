import type { FastifyInstance } from "fastify";
import { readFile } from "node:fs/promises";

// Optional chat client for the local walkthrough. Excluded from the backend build.
export function registerChatClient(app: FastifyInstance) {
  for (const file of ["index.html","genie.css","store.js","genie.js"]) {
    app.get(file === "index.html" ? "/" : "/" + file, async (_, reply) => {
      reply.header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
      return reply.type(file.endsWith("html") ? "text/html" : file.endsWith("css") ? "text/css" : "text/javascript")
        .send(await readFile("public/" + file));
    });
  }
}

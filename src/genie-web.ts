import type { FastifyInstance } from "fastify";
import { readFile } from "node:fs/promises";

export function registerChatClient(app: FastifyInstance, prefix = "") {
  if (prefix) app.get(prefix, async (_, reply) => reply.redirect(prefix + "/"));
  for (const file of ["index.html","genie.css","store.js","genie.js"]) {
    app.get(prefix + "/" + (file === "index.html" ? "" : file), async (_, reply) => {
      reply.header("Content-Security-Policy", "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      return reply.type(file.endsWith("html") ? "text/html" : file.endsWith("css") ? "text/css" : "text/javascript")
        .send(await readFile("public/" + file));
    });
  }
}

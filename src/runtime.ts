import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { buildApi } from "./api.js";
import { simulate } from "./orders.js";

export function startService(registerClient?: (app: ReturnType<typeof buildApi>) => void) {
  console.info("Genie provider:", process.env.GENIE_CHAT_URL ? "custom" :
    process.env.GROQ_API_KEY?.trim() ? "groq" : "rules");
  const db = new PrismaClient();
  const app = buildApi(db);
  registerClient?.(app);
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { await simulate(db); }
    catch { console.error("Order simulation failed. Retrying on next tick."); }
    finally { running = false; }
  }, 5000);
  timer.unref();
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => { void app.close(); });
  }
  app.addHook("onClose", async () => {
    clearInterval(timer);
    await db.$disconnect();
  });
  app.listen({ port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? "127.0.0.1" })
    .then(url => console.log("Twiggy listening on", url))
    .catch(async (error: NodeJS.ErrnoException) => {
      const port = process.env.PORT ?? "3000";
      console.error(error.code === "EADDRINUSE"
        ? `API startup failed: port ${port} is in use. Set PORT to a free port and retry.`
        : `API startup failed (${error.code ?? "unknown error"}). Check HOST and PORT.`);
      process.exitCode = 1;
      await app.close();
    });
}

import Fastify, { type FastifyInstance } from "fastify";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { restriction } from "./allergens.js";
import rateLimit from "@fastify/rate-limit";
import { Prisma, UserDiet } from "@prisma/client";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { catalog, centers, compatible, filters } from "./catalog.js";
import { checkout, track } from "./orders.js";
import { registerMcp } from "./mcp.js";
import { registerGenie } from "./genie.js";
import { addition, cart, CartError, dishId, quantity } from "./cart.js";

type Db = Prisma.TransactionClient;
const profile = z.strictObject({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  city: z.string().trim().transform(city => /^bangalore$/i.test(city) ? "Bengaluru" : city)
    .pipe(z.enum(["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"])),
  allergens: z.array(restriction).max(7),
  budget: z.int().positive().max(2147483647).default(500)
});
const credentials = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(12).max(256)
});
const signup = credentials.extend({
  name: z.string().trim().min(1).max(100),
  phone: z.string().trim().max(30).transform(s => s.replace(/[ ()-]/g, ""))
    .pipe(z.string().regex(/^\+?[0-9]{10,15}$/))
});
const deliveryProfile = profile.omit({ city: true }).extend({
  budget: profile.shape.budget.removeDefault(),
  address: z.string().trim().min(1).max(300)
});

function deliveryCity(address: string) {
  const normalized = address.replace(/\bbangalore\b/gi, "Bengaluru");
  const cities = Object.keys(centers).filter(city => new RegExp("\\b" + city + "\\b", "i").test(normalized));
  if (cities.length !== 1)
    throw new CartError("Include one delivery city: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai or Pune.", 400);
  if (normalized.replace(new RegExp("\\b" + cities[0] + "\\b", "gi"), "").replace(/\b(new|india)\b/gi, "").replace(/[^\p{L}\d]/gu, "").length < 3)
    throw new CartError("Include your house number or street along with the city.", 400);
  return cities[0];
}

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 ** 2 },
      (err, key) => err ? reject(err) : resolve(key)));
}

const digest = (token: string) => createHash("sha256").update(token).digest("hex");
function issue() {
  const token = randomBytes(32).toString("hex");
  return { token, record: { tokenHash: digest(token), expiresAt: new Date(Date.now() + 86400000) } };
}

async function identify(db: Db, authorization?: string) {
  const token = /^Bearer ([a-f0-9]{64})$/i.exec(authorization ?? "")?.[1];
  if (!token) return null;
  return db.apiToken.findFirst({
    where: { tokenHash: digest(token), revokedAt: null, expiresAt: { gt: new Date() } },
    select: { userId: true, id: true, user: { select: { setupPending: true } } }
  });
}

export async function authenticate(db: Db, authorization?: string) {
  const session = await identify(db, authorization);
  if (session?.user.setupPending) throw new CartError("Complete your delivery profile first.", 403);
  return session;
}

export function buildApi(db: Db) {
  const app = Fastify({ bodyLimit: 16384, forceCloseConnections: "idle" });
  // Windows PowerShell 5.1 labels bodyless POST requests as form submissions.
  const emptyPosts = new Set([
    "/api/orders/preview", "/api/orders/:id/cancel", "/api/auth/logout", "/api/auth/logout-all"
  ]);
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs:"buffer" }, (req, body, done) => {
    if (body.length === 0 && emptyPosts.has(req.routeOptions.url ?? "")) return done(null, undefined);
    done(new CartError("Form data is unsupported. Send application/json instead.", 415));
  });
  app.register(rateLimit, { max: 120, timeWindow: "1 minute" });
  app.addHook("onRequest", async (_, reply) => {
    reply.header("Cache-Control", "no-store");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    reply.header("Content-Security-Policy",
      "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  });
  // Register routes after the plugin has installed its onRoute hook.
  app.register(async routes => registerRoutes(routes, db));
  return app;
}

function registerRoutes(app: FastifyInstance, db: Db) {
  app.get("/healthz", async () => ({ status: "ok" }));
  app.get("/readyz", async (_, reply) => {
    try {
      const [restaurants, dishes] = await Promise.all([db.restaurant.count(), db.dish.count()]);
      if (restaurants >= 120 && dishes >= 3000) return { status: "ready" };
    } catch {
      // Health checks must never disclose database connection details.
    }
    return reply.code(503).send({ status: "unavailable" });
  });
  app.setErrorHandler((err, _, reply) => {
    if (err instanceof CartError) return reply.code(err.status).send({ error: err.message });
    if (err instanceof Prisma.PrismaClientInitializationError ||
      (err instanceof Prisma.PrismaClientKnownRequestError && ["P1001","P1002","P1017","P2024","P2028"].includes(err.code)))
      return reply.code(503).send({ error: "Twiggy cannot reach the database. Check your connection and try again shortly." });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: "Invalid input", fields: err.issues.map(i => i.path) });
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")
      return reply.code(409).send({ error: "Account already exists" });
    const status = (err as Error & {statusCode?: number}).statusCode;
    if (status === 429) return reply.code(429).send({error:"Too many requests. Please retry later."});
    if (status === 415) return reply.code(415).send({ error:"Unsupported content type. Send application/json." });
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: "Request rejected" });
    return reply.code(500).send({ error: "Internal server error" });
  });

  async function createAccount(p: z.infer<typeof profile>, extra: Partial<Prisma.UserCreateInput>) {
    const { token, record } = issue();
    await db.user.create({ data: {
      ...extra, city: p.city, diet: UserDiet[p.diet.toUpperCase() as UserDiet],
      allergens: [...new Set(p.allergens)], defaultBudget: p.budget,
      apiTokens: { create: record }
    } });
    return { token };
  }
  app.post("/api/eval/token", { config:{ rateLimit:{ max:60, timeWindow:"1 minute" } } },
    async req => createAccount(profile.parse(req.body), {}));
  const limit = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };
  app.post("/api/auth/signup", limit, async req => {
    const p = signup.parse(req.body);
    const salt = randomBytes(16).toString("hex");
    const key = await derive(p.password, salt);
    const { token, record } = issue();
    await db.user.create({ data: {
      displayName: p.name, phone: p.phone, setupPending: true,
      city: "", diet: "VEG", apiTokens: { create: record },
      email: p.email, passwordHash: salt + ":" + key.toString("hex"),
    } });
    return { token };
  });
  app.post("/api/auth/login", limit, async (req, reply) => {
    const { email, password } = credentials.parse(req.body);
    const user = await db.user.findUnique({ where: { email } });
    const [salt, hash] = user?.passwordHash?.split(":") ?? ["0".repeat(32), "0".repeat(128)];
    const key = await derive(password, salt);
    if (!timingSafeEqual(key, Buffer.from(hash, "hex")) || !user?.passwordHash) {
      // Keep public deployments from disclosing whether an email is registered.
      const local = process.env.NODE_ENV !== "production" && req.ip === "127.0.0.1"
        && ["localhost", "127.0.0.1"].includes(req.hostname)
        && !req.headers.forwarded && !req.headers["x-forwarded-for"];
      const error = !local ? "Incorrect email or password." : user?.passwordHash
        ? "Incorrect password. Please try again."
        : "No account found for this email. Check the address or create an account.";
      return reply.code(401).send({ error });
    }
    const { token, record } = issue();
    await db.apiToken.create({ data: { ...record, userId: user.id } });
    return { token };
  });
  app.get("/api/auth/session", async (req, reply) => {
    const session = await identify(db, req.headers.authorization);
    if (!session) return reply.code(401).send({ error: "Unauthorized" });
    const { email, displayName, phone } = await db.user.findUniqueOrThrow({
      where: { id: session.userId }, select: { email: true, displayName: true, phone: true }
    });
    return { account: email ? "registered" : "demo", email, name: displayName, phone };
  });
  app.post("/api/auth/logout-all", async (req, reply) => {
    const session = await identify(db, req.headers.authorization);
    if (!session) return reply.code(401).send({ error: "Unauthorized" });
    const user = await db.user.findUnique({ where: { id: session.userId }, select: { email: true } });
    if (!user?.email) return reply.code(403).send({ error: "Registered account required" });
    await db.apiToken.updateMany({
      where: { userId: session.userId, revokedAt: null }, data: { revokedAt: new Date() }
    });
    return reply.code(204).send();
  });
  app.get("/api/profile", async (req, reply) => {
    const session = await identify(db, req.headers.authorization);
    if (!session) return reply.code(401).send({ error: "Unauthorized" });
    if (session.user.setupPending) return { setupPending: true };
    const user = await db.user.findUniqueOrThrow({
      where: { id: session.userId },
      select: { diet: true, city: true, allergens: true, defaultBudget: true,
        addresses: { where: { isDefault: true }, select: { line1: true, latitude: true, longitude: true } } }
    });
    return { city: user.city, diet: user.diet.toLowerCase(), allergens: user.allergens,
      budget: user.defaultBudget, address: user.addresses[0] ?? null };
  });
  app.put("/api/profile", async (req, reply) => {
    const session = await identify(db, req.headers.authorization);
    if (!session) return reply.code(401).send({ error: "Unauthorized" });
    const userId = session.userId;
    const update = async (tx: Db) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
      const current = await tx.user.findUniqueOrThrow({ where: { id: userId },
        include: { addresses: { where: { isDefault: true } } } });
      const previous = current.addresses[0];
      const details = current.email ? deliveryProfile.parse(req.body) : null;
      const changed = details && previous?.line1 !== details.address;
      const p = details ? { ...details, city: changed ? deliveryCity(details.address) : current.city }
        : profile.parse(req.body);
      const active = await tx.cart.findFirst({ where: { userId, status: "ACTIVE" }, include: { items: { include: { dish: true } } } });
      const diet = UserDiet[p.diet.toUpperCase() as UserDiet];
      if (active?.items.length) {
        if (current.city !== p.city || active.items.some(i => !compatible({ diet, allergens: p.allergens }, i.dish))
          || active.items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0) > p.budget)
          throw new CartError("Your cart conflicts with these settings. Remove the affected items first.");
        await tx.orderConfirmation.updateMany({ where: { userId, cartId: active.id, usedAt: null }, data: { expiresAt: new Date() } });
      }
      if (details && changed) {
        const [latitude, longitude] = centers[p.city];
        await tx.address.updateMany({ where: { userId, isDefault: true }, data: { isDefault: false } });
        await tx.address.create({ data: { userId, line1: details.address, city: p.city,
          latitude, longitude, estimated: true, isDefault: true } });
      }
      await tx.user.update({ where: { id: userId }, data: { diet, city: p.city, setupPending: false,
        defaultBudget: p.budget, allergens: [...new Set(p.allergens)] } });
    };
    if ("$transaction" in db) await (db as import("@prisma/client").PrismaClient).$transaction(update);
    else await update(db);
    return { saved: true };
  });
  app.get("/api/orders", async (req, reply) => {
    const session = await authenticate(db, req.headers.authorization);
    if (!session) return reply.code(401).send({ error: "Unauthorized" });
    return db.order.findMany({ where: { userId: session.userId }, orderBy: { placedAt: "desc" }, take: 20,
      select: { id: true, status: true, placedAt: true, total: true, restaurant: { select: { name: true } },
        items: { select: { dishName: true, quantity: true } } } });
  });
  app.post("/api/auth/logout", async (req, reply) => {
    const session = await identify(db, req.headers.authorization);
    if (!session) return reply.code(401).send({ error: "Unauthorized" });
    await db.apiToken.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    return reply.code(204).send();
  });
  for (const path of ["/api/restaurants", "/api/restaurants/:id/menu"]) {
    app.get<{ Params: { id?: string } }>(path, async (req, reply) => {
      const session = await authenticate(db, req.headers.authorization);
      if (!session) return reply.code(401).send({ error: "Unauthorized" });
      const id = req.params.id;
      const results = await catalog(db, session.userId, filters.parse(req.query), id);
      if (!id) return { restaurants: results };
      if (!results.length) return reply.code(404).send({ error: "Restaurant unavailable" });
      return results[0];
    });
  }
  app.route<{ Params: { dishId?: string } }>({
    method: ["GET", "DELETE"], url: "/api/cart",
    async handler(req, reply) {
      const session = await authenticate(db, req.headers.authorization);
      if (!session) return reply.code(401).send({ error: "Unauthorized" });
      return cart(db, session.userId, req.method === "DELETE" ? { action: "clear" } : undefined);
    }
  });
  app.post("/api/cart/items", async (req, reply) => {
    const session = await authenticate(db, req.headers.authorization);
    if (!session) return reply.code(401).send({ error: "Unauthorized" });
    return cart(db, session.userId, { action: "add", ...addition.parse(req.body) });
  });
  app.route<{ Params: { dishId: string } }>({
    method: ["PATCH", "DELETE"], url: "/api/cart/items/:dishId",
    async handler(req, reply) {
      const session = await authenticate(db, req.headers.authorization);
      if (!session) return reply.code(401).send({ error: "Unauthorized" });
      const id = dishId.parse(req.params.dishId);
      return cart(db, session.userId, req.method === "DELETE"
        ? { action: "remove", dishId: id }
        : { action: "set", dishId: id, ...z.strictObject({ quantity }).parse(req.body) });
    }
  });
  app.post("/api/orders/preview", async (req, reply) => {
    const session = await authenticate(db, req.headers.authorization);
    if (!session) return reply.code(401).send({ error: "Unauthorized" });
    return checkout(db, session.userId, { action: "preview" });
  });
  app.post("/api/orders", async (req, reply) => {
    const session = await authenticate(db, req.headers.authorization);
    if (!session) return reply.code(401).send({ error: "Unauthorized" });
    const input = z.strictObject({ confirmationId: z.uuid(), confirmed: z.literal(true) }).parse(req.body);
    return checkout(db, session.userId, { action: "place", confirmationId: input.confirmationId });
  });
  app.get<{ Params: { id: string } }>("/api/orders/:id/events", async (req, reply) => {
    const session = await authenticate(db, req.headers.authorization);
    if (!session) return reply.code(401).send({ error: "Unauthorized" });
    const read = () => db.order.findFirst({
      where: { id:req.params.id, userId:session.userId, user:{ apiTokens:{ some:{
        id:session.id, revokedAt:null, expiresAt:{ gt:new Date() }
      } } } },
      select:{ id:true, status:true, restaurant:{ select:{ name:true } } }
    });
    const initial = await read();
    if (!initial) return reply.code(404).send({ error:"Order not found" });
    const controller = new AbortController();
    const signal = controller.signal;
    reply.raw.once("close", () => controller.abort());
    async function* events() {
      let last = "";
      let current = initial;
      while (current && !signal.aborted) {
        if (current.status !== last) {
          last = current.status;
          yield "event: status\ndata: " + JSON.stringify(current) + "\n\n";
        } else yield ": keep-alive\n\n";
        if (last === "CANCELLED" || last === "DELIVERED") return;
        try {
          await delay(4000, undefined, { signal });
          current = await read();
        } catch { return; } // Disconnect or temporary outage. Reconnect starts with a fresh snapshot.
      }
    }
    return reply.header("X-Accel-Buffering","no").type("text/event-stream")
      .send(Readable.from(events(), { objectMode:false }));
  });
  app.get<{ Params: { id: string } }>("/api/orders/:id", async (req, reply) => {
    const session = await authenticate(db, req.headers.authorization);
    if (!session) return reply.code(401).send({ error: "Unauthorized" });
    return track(db, session.userId, req.params.id);
  });
  app.post<{ Params: { id: string } }>("/api/orders/:id/cancel", async (req, reply) => {
    const session = await authenticate(db, req.headers.authorization);
    if (!session) return reply.code(401).send({ error: "Unauthorized" });
    return track(db, session.userId, req.params.id, true);
  });
  registerMcp(app, db, authenticate);
  registerGenie(app, db, authenticate);
}

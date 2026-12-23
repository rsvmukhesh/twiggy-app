import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { PassThrough } from "node:stream";
import { z } from "zod";
import { responses } from "./mcp.js";
import { interpret } from "./model.js";

type Session = {
  suggestedDish?: string;
  choices?: { restaurantId:string; dishId:string; price:number; quantity:number }[];
  expires: number; busy?: boolean; confirmation?: string; order?: string;
  avoid: string[]; veg?: boolean; jain?: boolean; eta?: number;
};
type Tool = keyof typeof responses;
type Emit = (event: object) => void;
class Notice extends Error {}
const numberWords: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, ten: 10 };
// Match full names before generic terms such as chicken, paneer or rice.
const menuNames = [
  "aloo paratha", "bhel puri", "butter chicken", "chettinad chicken",
  "chicken kathi roll", "chilli paneer", "chocolate brownie", "chole bhature",
  "crab masala", "dabeli", "dal makhani", "egg biryani",
  "egg fried rice", "fish fry", "fruit custard", "grilled chicken bowl",
  "gulab jamun", "hyderabadi chicken biryani", "idli sambar", "jeera rice",
  "kadai paneer", "kung pao chicken", "lemon rice", "masala dosa",
  "medu vada", "millet khichdi", "mutton biryani", "mysore masala dosa",
  "paneer biryani", "paneer butter masala", "paneer tikka salad", "pani puri",
  "pav bhaji", "peanut chikki", "prawn curry", "quinoa salad",
  "rasmalai", "rava upma", "rogan josh", "schezwan fried rice",
  "sprouts chaat", "vada pav", "veg dum biryani", "veg hakka noodles",
  "veg manchurian", "veg thali",
];
const foods = new RegExp("\\b(" + menuNames.sort((a,b) => b.length - a.length).join("|") +
  "|chicken biryani|paneer biryani|egg fried rice|masala dosa|prawn curry|fried rice|south indian|north indian|street food|dosa|paneer|biryani|idli|vada|noodles|chinese|dessert|healthy|seafood|chicken|prawn|pizza|rice|samosa|gulab jamun|fish|mutton|dal|roti|naan|kulfi|cake|upma)\\b");

async function turn(client: Client, s: Session, message: string, emit: Emit) {
  async function call<K extends Tool>(name: K, args: Record<string, unknown> = {}) {
    emit({ tool: name, args: name === "place_order" ? {} : args });
    const response = await client.callTool({ name, arguments: args });
    if (response.isError) {
      const part = response.content as { text?: string }[];
      if (name === "preview_order") emit({ previewFailed: true });
      throw new Notice(part[0]?.text ?? "The request failed.");
    }
    const data = responses[name].parse(response.structuredContent);
    if (name === "view_cart" || name === "add_to_cart") emit({ cart: data });
    return data as z.infer<(typeof responses)[K]>;
  }
  const text = message.trim().toLowerCase().replace(/’/g, "'").replace(/[.!?]+$/, "").replace(/\s+/g, " ")
    .replace(/\b[vw]ada[ -]*(?:pav|pao|paav)s?\b/g, "vada pav");
  const pending = s.confirmation;
  const choices = s.choices;
  s.choices = undefined;
  const suggestedDish = s.suggestedDish;
  s.suggestedDish = undefined;
  s.confirmation = undefined;
  function show(p: z.infer<typeof responses.preview_order>) {
    s.confirmation = p.confirmationId;
    const lines = p.items.map(i => i.quantity + " × " + i.dishName + " (₹" + i.unitPrice + " each)");
    return [p.restaurantName, ...lines, "₹" + p.total + " total · " + p.estimatedMinutes + " min · " + p.deliveryAddress,
      p.status === "EXTRA_CONFIRMATION_REQUIRED" ? "This exceeds ₹2,000. Confirm again with yes to place it." :
        "Place this order? Reply yes or no."].join("\n");
  }
  if (/^(?:yes|yes, place the order)[.!]?$/i.test(message.trim())) {
    if (!pending) return "Please ask for a fresh preview before confirming.";
    const placed = await call("place_order", { confirmationId: pending });
    if (!("orderId" in placed)) return show(placed);
    s.order = placed.orderId;
    s.eta = undefined;
    s.avoid = [];
    s.veg = s.jain = false;
    await call("view_cart");
    return "Order placed for ₹" + placed.total + ". Reference " + s.order + ". Type “track” to check its status.";
  }
  if (pending && /^(?:["'“”‘’]yes["'“”‘’]|yes\?)$/i.test(message.trim()))
    return "I didn't place the order. Ask for a fresh preview and reply yes to confirm.";
  if (/^(end|exit|quit|bye|goodbye|stop|end (the )?(chat|conversation)|that's all)$/.test(text)) {
    s.order = undefined;
    return "Chat ended. Your cart and orders are unchanged. You can type “track” anytime to check your latest order.";
  }
  if (/^(no|cancel|never mind|nevermind)$/.test(text)) return "Your cart is unchanged. I won’t place an order.";
  const followup = text.replace(/^no[, ]+ *(?=(?:please )?(?:delete|remove|clear|empty)\b)/, "")
    .replace(/^(?:(?:can|could|would) you |please )+/, "").replace(/ please$/, "");
  if (/\b(don'?t|do not|never|not now|no order)\b/.test(text)) return "Your cart is unchanged.";
  const clearCart = /^(?:clear|empty|delete|remove)(?: out)? (?:my |the |this )?(?:current )?(?:cart|basket)(?: items| contents)?$/.test(followup)
    || /^(?:clear|empty|delete|remove) (?:everything|all|(?:all )?(?:my |the )?(?:current )?(?:items|dishes|products))(?: (?:from|in) (?:my |the |this )?(?:current )?(?:cart|basket))?$/.test(followup);
  if (clearCart) {
    await call("add_to_cart", {action:"clear"});
    return "Your cart is empty. No order was placed.";
  }
  if (/\b(?:remove|delete|clear|empty)\b/.test(followup) && !/^(remove|delete)\b/.test(followup))
    return "Do you want to clear the cart or remove a specific dish?";
  const cancel = /^cancel (my |the )?order$/.test(followup);
  const tracking = /^(track|tracking|status|updates?|any updates?|order status|order updates?|track for updates|track (my |the )?(order|delivery|food)( for updates)?|check (my )?order status|where('s| is) my (order|food|delivery)|what('s| is) (the )?status of my order|when will my (order|food) arrive|i(?:'ve| have)? already (ordered|placed (an |my )?order)|already ordered)$/.test(followup);
  if (cancel || tracking) {
    if (cancel && !s.order) return "Please type “track” first to check which order you want to cancel.";
    const order = cancel ? await call("cancel_order", { orderId:s.order }) : await call("track_order");
    s.order = order.id;
    const detail = {
      PLACED: "Your order was placed and is waiting for acceptance.",
      ACCEPTED: "The restaurant accepted your order.",
      PREPARING: "The restaurant is preparing your food.",
      OUT_FOR_DELIVERY: "Your order is on its way.",
      DELIVERED: "Your order was delivered.",
      CANCELLED: "Your order was cancelled."
    };
    const items = order.items.map(i => i.quantity + " × " + i.dishName).join(", ");
    return [detail[order.status], items + " · ₹" + order.total, "Reference " + order.id].join("\n");
  }
  let basket = await call("view_cart");
  if (text === "view cart") return basket.items.length ? "Cart total ₹" + basket.total + "." : "Your cart is empty.";
  const spendingText = text.replace(/\d+\s*(?:minutes?|mins?|hours?|hrs?)\b/g, "duration");
  const limit = spendingText.match(/\b(?:under|below|budget(?: of)?|up to|within|max(?:imum)?)\s*(?:₹|rs\.?)?\s*(\d+(?:,\d+)*)/);
  if (limit) {
    const budget = Number(limit[1].replaceAll(",", ""));
    if (!Number.isInteger(budget) || budget < 1 || budget > 2147483647)
      return "What positive whole-rupee budget should I use?";
    basket = await call("add_to_cart", { action:"set_budget", budget });
    if (/^(?:keep (?:everything|it) |(?:set )?(?:my |the )?)?(?:under|below|budget|up to|within|max(?:imum)?)\b/.test(text)
        && !foods.test(text) && !/spicy|lunch|dinner|breakfast/.test(text)) {
      return basket.remainingBudget < 0
        ? "Your cart exceeds the ₹" + basket.budget + " budget. Which item should I change?"
        : "Cart budget set to ₹" + basket.budget + ". You have ₹" + basket.remainingBudget + " left.";
    }
  }
  const eta = text.match(/(\d+)\s*min/);
  if (eta) s.eta = Number(eta[1]);
  if (/\b(veg|vegetarian)\b/.test(text.replace(/non[ -]?veg(etarian)?/g, ""))) s.veg = true;
  if (/\bjain\b/.test(text)) s.jain = true;
  const allergens = ["peanut","tree_nut","dairy","gluten","soy","egg","shellfish"];
  if (/allerg|without|\bno\b|free|avoid/.test(text)) {
    for (const a of allergens) if (text.includes(a.replace("_"," "))) s.avoid.push(a);
    if (/\bnuts?\b/.test(text)) s.avoid.push("peanut","tree_nut");
    if (/milk/.test(text)) s.avoid.push("dairy");
    if (/groundnuts?/.test(text)) s.avoid.push("peanut");
    s.avoid = [...new Set(s.avoid)];
  }
  const cap = basket.budget;
  const alternatives = text.split(/\s+or\s+/).map(part => part.match(foods)?.[0]).filter(Boolean);
  if (new Set(alternatives).size > 1)
    return "Which would you prefer, " + [...new Set(alternatives)].join(" or ") + "?";
  type Dish = z.infer<typeof responses.get_menu>["dishes"][number];
  const safe = (d: Dish) => (!s.veg || d.vegType === "VEG") && (!s.jain || (d.jainFriendly && d.vegType === "VEG"))
    && !d.allergens.some(a => s.avoid.includes(a)) && d.etaMinutes <= (s.eta ?? Infinity);
  async function preview() {
    const current = await call("view_cart");
    if (!current.items.length) return "Your cart is empty.";
    const menu = await call("get_menu", { restaurantId: current.items[0].restaurantId });
    if (current.total > cap || current.items.some(i => !menu.dishes.some(d => d.id === i.dishId && safe(d))))
      return "This cart conflicts with your preferences. Which item should I change?";
    return show(await call("preview_order"));
  }
  if (/^(preview|checkout|preview order|place order)$/.test(text)) return preview();
  type Option = Dish & { restaurantId:string; restaurantName:string };
  function offer(options: Option[], quantity:number, alternative = false, byRestaurant = false) {
    const seen = new Set<string>();
    const shortlist: Option[] = [];
    for (const option of options) {
      const name = option.name.replace(/ \([^)]+\)$/, "");
      const key = byRestaurant ? option.restaurantId : name;
      if (seen.has(key)) continue;
      seen.add(key);
      shortlist.push(option);
      if (shortlist.length === 3) break;
    }
    s.choices = shortlist.map(d => ({ restaurantId:d.restaurantId, dishId:d.id, price:d.price, quantity }));
    emit({ alternative, options:shortlist.map(d => ({
      name:d.name, restaurant:d.restaurantName, quantity, total:d.price * quantity, eta:d.etaMinutes
    })) });
    const rows = shortlist.map((d, i) =>
      (i + 1) + ". " + quantity + " × " + d.name + " from " + d.restaurantName +
      " · ₹" + d.price * quantity + " total · " + d.etaMinutes + " min");
    return [...rows, rows.length === 1 ? "Would you like this dish? Reply “add option 1”." :
      "Which should I add? Reply “add option 1” or choose another number."].join("\n");
  }
  const selection = followup.match(/^(?:add|order|choose|pick) (?:the )?(?:option )?([1-9]|first|second|third)(?: one| option)?$/)
    ?? (choices && followup.match(/^(?:the )?(?:option )?([1-9]|first|second|third)(?: one| option)?$/));
  if (selection && (choices || /option|first|second|third/.test(followup))) {
    const index = ["first","second","third"].indexOf(selection[1]);
    const choice = choices?.[index < 0 ? Number(selection[1]) - 1 : index];
    if (!choice) return "Which dish would you like me to look up again?";
    const menu = await call("get_menu", { restaurantId:choice.restaurantId });
    const dish = menu.dishes.find(d => d.id === choice.dishId);
    if (!menu.isOpen || !dish || !safe(dish) || dish.price !== choice.price ||
        basket.total + choice.quantity * dish.price > cap ||
        (basket.items.length && basket.items[0].restaurantId !== menu.id))
      return "That option is no longer available at the quoted price or within your limits. Should I search again?";
    await call("add_to_cart", { dishId:dish.id, quantity:choice.quantity });
    return preview();
  }
  if (/^(?:(?:what's|what is|suggest|show|add|order|get me) )?my usual\b/.test(followup)) {
    const remaining = cap - basket.total;
    if (remaining <= 0) return "Your cart already uses your budget. Which item should I change?";
    const { restaurants } = await call("search_restaurants", {
      usualOnly:true, allMatches:true, maxPrice:remaining, maxEta:s.eta,
      q:followup.match(/\bfrom (.+)$/)?.[1]
    });
    const adding = /^(add|order|get me) my usual$/.test(followup);
    const favorite = restaurants.filter(r => !basket.items.length || r.id === basket.items[0].restaurantId)
      .flatMap(r => r.dishes.filter(safe).map(d => ({ ...d, restaurant:r.name })))
      .filter(d => !adding || !suggestedDish || d.id === suggestedDish)
      .sort((a,b) => (b.deliveredOrders ?? 0) - (a.deliveredOrders ?? 0) || a.price - b.price)[0];
    if (!favorite) return "I couldn't match a past delivery to your current preferences and cart. What would you like instead?";
    if (adding && suggestedDish) {
      await call("add_to_cart", { dishId:favorite.id, quantity:1 });
      return preview();
    }
    s.suggestedDish = favorite.id;
    return favorite.name + " from " + favorite.restaurant + " appeared in " + favorite.deliveredOrders
      + " of your recent deliveries. It’s ₹" + favorite.price + " today, about " + favorite.etaMinutes
      + " min. Say “add my usual” to add one.";
  }
  const count = text.match(/(?:make (?:it|that)|for|order|add|get me)\s+(\d+|one|two|three|four|five|ten)\b(?!\s*min)/)?.[1];
  const quantity = count ? numberWords[count] ?? Number(count) : 1;
  const increment = /^(?:add )?(?:one|1) more(?: of (?:it|that))?$/.test(followup);
  const swap = /^(swap|replace)|less spicy/.test(followup);
  const edit = /^(make (it|that)|remove|delete)/.test(followup);
  const explicitId = text.match(/\bd\d{4}\b/)?.[0];
  const subject = followup.split(/\b(?:for|with)\b/)[0].replace(/ from (?:my |the )?cart$/, "");
  const named = subject.match(foods)?.[0];
  const generic = /^(?:remove|delete|swap|replace)(?: the| this| my)?(?: current)?(?: it| that| item| dish)?$/.test(subject.trim());
  const target = basket.items.filter(i => explicitId ? explicitId === i.dishId.toLowerCase()
    : named ? i.name.toLowerCase().includes(named)
    : increment || generic || /^make (it|that)|^less spicy/.test(followup)
      || i.name.toLowerCase().split(" ").some(w => w.length > 3 && subject.includes(w)));
  if ((increment || swap || edit) && target.length !== 1) return "Which dish should I change?";
  const old = target[0];
  if (increment) {
    if (basket.total + old.unitPrice > cap) return "That exceeds your ₹" + cap + " budget.";
    const menu = await call("get_menu", { restaurantId:old.restaurantId });
    if (!menu.dishes.some(d => d.id === old.dishId && safe(d)))
      return "That item conflicts with your preferences. Which dish should I look for instead?";
    await call("add_to_cart", { dishId:old.dishId, quantity:1 });
    return preview();
  }
  if (edit && !swap) {
    if (/^(remove|delete)/.test(followup)) await call("add_to_cart", { action: "remove", dishId: old.dishId });
    else {
      if (!count) return "How many would you like?";
      if (basket.total + (quantity - old.quantity) * old.unitPrice > cap) return "That exceeds your ₹" + cap + " budget.";
      await call("add_to_cart", { action: "set", dishId: old.dishId, quantity });
    }
    return preview();
  }
  const mild = /less spicy|mild/.test(text);
  const requested = (swap ? text.split(/\b(?:for|with)\b/)[1] ?? "" : text)
    .replace(/\b(biryani|dosa|dessert|idli|samosa|cake)s\b/g, "$1");
  const restaurant = requested.match(/\bfrom\s+([^,]+?)(?:,|$)/)?.[1].trim();
  const dish = requested.split(/\bfrom\s+/)[0].match(foods)?.[0];
  const q = restaurant ?? dish;
  const restaurantId = basket.items[0]?.restaurantId;
  function candidates(rows: z.infer<typeof responses.search_restaurants>["restaurants"]) {
    return rows.filter(r => r.isOpen && (!restaurantId || restaurantId === r.id))
      .flatMap(r => r.dishes.filter(safe).map(d => ({ ...d, restaurantId:r.id, restaurantName:r.name })))
      .sort((a,b) => /\b(cheapest|lowest price|least expensive)\b/.test(text)
        ? a.price - b.price || b.rating - a.rating
        : b.rating - a.rating || a.price - b.price);
  }
  if (!Number.isSafeInteger(quantity) || quantity < 1) return "How many portions would you like?";
  const unitLimit = Math.floor((cap - basket.total + (swap ? old.quantity * old.unitPrice : 0)) / (swap ? old.quantity : quantity));
  if (!q && !swap && !/spicy|lunch|dinner|breakfast|something under|\bjain food\b/.test(text)) {
    const parsed = text === "something nice" ? undefined :
      await interpret(message, tokens => emit({ modelUsage:{ tokens } }));
    if (parsed) {
      const maxPrice = Math.min(Math.floor((parsed.maxPrice ?? cap) / quantity), unitLimit);
      if (maxPrice < 1) return "What budget or quantity should I use instead?";
      const found = await call("search_restaurants", { ...parsed, maxPrice,
        veg: s.veg || parsed.veg, maxEta: s.eta && parsed.maxEta ? Math.min(s.eta, parsed.maxEta) : s.eta ?? parsed.maxEta, allMatches: true });
      const matches = candidates(found.restaurants);
      if (matches.length) return offer(matches, quantity);
    }
    return "What dish or cuisine would you like?";
  }
  if (unitLimit < 1) return "That won’t fit your ₹" + cap + " budget.";
  const previous = swap ? (await call("get_menu", { restaurantId })).dishes.find(d => d.id === old.dishId) : undefined;
  const { restaurants, blockedAllergens } = await call("search_restaurants", {
    q, maxPrice: unitLimit, maxEta: s.eta, minSpice: !mild && /spicy/.test(text) ? 3 : undefined, allMatches: true
  });
  const options = candidates(restaurants.filter(r => !restaurant || r.name.toLowerCase() === restaurant)
    .map(r => ({ ...r, dishes:r.dishes.filter(d => !dish || d.name.toLowerCase().includes(dish)
      || r.cuisine.toLowerCase().includes(dish)) })))
    .filter(d => (!swap || d.id !== old.dishId) && (!mild || d.spiceLevel < (previous?.spiceLevel ?? 3)));
  const choice = options[0];
  const browsing = /^(show|find|suggest|recommend|what|search|look up|list|compare|do you have|is there|(?:can|could|may) i (?:see|view|browse)|i(?:'d| would) like to see)\b/.test(followup)
    || /\boptions\b/.test(followup);
  if (dish && menuNames.includes(dish) && !swap && !restaurant) {
    const label = dish.replace(/\b\w/g, c => c.toUpperCase());
    if (!choice) {
      const exact = restaurants.flatMap(r => r.dishes).filter(d => d.name.toLowerCase().includes(dish));
      const blocked = blockedAllergens ?? s.avoid.filter(a => exact.length && exact.every(d => d.allergens.includes(a)));
      if (blocked.length) return "I couldn’t find a suitable " + label + ". All matching listings contain " +
        blocked.map(a => a.replace("_"," ")).join(" and ") + ", which you avoid. Would you like a different dish?";
      if (restaurantId && exact.length && !restaurants.some(r => r.id === restaurantId))
        return label + " is only available at other restaurants for this search. Your cart can only contain items from one restaurant. Would you like to keep your current cart?";
      return "I couldn’t find " + label + " within your current city, budget and preferences. Would you like to try another dish?";
    }
    if (text === dish || followup === dish || browsing)
      return offer(options, quantity, false, true);
  }
  if (!choice && q && !swap) {
    const other = await call("search_restaurants", {
      maxPrice:unitLimit, maxEta:s.eta, minSpice:!mild && /spicy/.test(text) ? 3 : undefined, allMatches:true
    });
    const sweet = /dessert|gulab jamun|cake|kulfi|rasmalai|brownie|custard|chikki/.test(dish ?? "");
    const alternatives = candidates(other.restaurants.filter(r =>
      !dish || (r.cuisine.toLowerCase() === "desserts") === sweet))
      .filter(d => !mild || d.spiceLevel < 3);
    if (dish) {
      const words = dish.split(" ");
      const relevance = (d:Option) => words.filter(word => d.name.toLowerCase().includes(word)).length;
      alternatives.sort((a,b) => relevance(b) - relevance(a));
    }
    if (alternatives.length)
      return "I couldn’t find that match. Here are other options within your limits.\n" + offer(alternatives, quantity, true);
    return "I couldn’t find a match for " + quantity + " within ₹" + (cap - basket.total) + ". What would you like to change?";
  }
  if (!choice) return "I couldn’t find a match within your restrictions. Would you like a different dish?";
  if (browsing) return offer(options, quantity);
  await call("add_to_cart", swap ? { action: "swap", previousId: old.dishId, dishId: choice.id }
    : { dishId: choice.id, quantity });
  return preview();
}

export function registerGenie(app: FastifyInstance, db: Prisma.TransactionClient,
  authenticate: (db: Prisma.TransactionClient, header?: string) => Promise<{ id: string } | null>) {
  const sessions = new Map<string, Session>();
  app.post("/api/genie", async (req, reply) => {
    const auth = await authenticate(db, req.headers.authorization);
    if (!auth) return reply.code(401).send({ error: "Unauthorized" });
    const { message } = z.strictObject({ message: z.string().trim().min(1).max(800) }).parse(req.body);
    for (const [id, s] of sessions) if (!s.busy && s.expires < Date.now()) sessions.delete(id);
    const s: Session = sessions.get(auth.id) ?? { expires: 0, avoid: [] };
    if (s.busy) return reply.code(409).send({ error: "Wait for the current reply" });
    s.busy = true;
    s.expires = Date.now() + 1800000;
    sessions.set(auth.id, s);
    const stream = new PassThrough();
    const emit = (event: object) => { stream.write(JSON.stringify(event) + "\n"); };
    const client = new Client({ name: "genie", version: "1.0" });
    const url = new URL("http://127.0.0.1:" + req.raw.socket.localPort + "/mcp");
    async function run() {
      try {
        await client.connect(new StreamableHTTPClientTransport(url, {
          requestInit: { headers: { authorization: req.headers.authorization! } }
        }));
        const answer = await turn(client, s, message, emit);
        for (const chunk of answer.match(/\S+\s*/g) ?? []) emit({ delta: chunk });
      } catch (e) {
        s.confirmation = undefined;
        emit({ delta: e instanceof Notice ? e.message : "Couldn’t finish this request. Check your cart or track your order before retrying." });
      } finally {
        s.busy = false;
        emit({ done:true });
        stream.end();
        await client.close();
      }
    }
    void run();
    return reply.header("X-Accel-Buffering", "no").type("application/x-ndjson").send(stream);
  });
}

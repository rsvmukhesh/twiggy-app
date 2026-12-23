import type { Dish, Prisma, User } from "@prisma/client";
import { z } from "zod";
import { allergen } from "./allergens.js";
const knownAllergens = new Set<string>(allergen.options);

type Point = { latitude: number; longitude: number };
export const centers: Record<string, [number, number]> = {
  Bengaluru: [12.9716, 77.5946], Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209], Hyderabad: [17.385, 78.4867],
  Chennai: [13.0827, 80.2707], Pune: [18.5204, 73.8567]
};

export function travelMinutes(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.latitude - a.latitude) * rad / 2) ** 2
    + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad)
    * Math.sin((b.longitude - a.longitude) * rad / 2) ** 2;
  const km = 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, h)));
  return Math.ceil(km * 60 / 25);
}

export function compatible(user: Pick<User, "diet" | "allergens">,
  dish: Pick<Dish, "vegType" | "jainFriendly" | "allergens">) {
  if (!Array.isArray(dish.allergens) || !Array.isArray(user.allergens)
    || user.allergens.some(a => !knownAllergens.has(a))
    || dish.allergens.some(a => !knownAllergens.has(a) || user.allergens.includes(a))) return false;
  switch (user.diet) {
    case "JAIN": return dish.vegType === "VEG" && dish.jainFriendly;
    case "VEG": return dish.vegType === "VEG";
    case "EGGETARIAN": return dish.vegType === "VEG" || dish.vegType === "EGG";
    case "NONVEG": return true;
    default: return false;
  }
}

const numberParam = z.union([z.number(), z.string().regex(/^\d+(\.\d+)?$/).transform(Number)]);
const positive = numberParam.pipe(z.int().positive());
export const filters = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
  cuisine: z.string().trim().min(1).max(60).optional(),
  veg: z.union([z.boolean(), z.enum(["true","false"]).transform(v => v === "true")]).optional(),
  maxPrice: positive.optional(),
  minRating: numberParam.pipe(z.number().min(0).max(5)).optional(),
  maxEta: positive.optional(),
  minSpice: numberParam.pipe(z.int().min(0).max(5)).optional()
});

export async function catalog(db: Prisma.TransactionClient, userId: string,
  f: z.infer<typeof filters>, restaurantId?: string,
  reportBlocked?: (allergens:string[]) => void) {
  const user = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { diet: true, allergens: true, city: true, defaultBudget: true,
      addresses: { where: { isDefault: true }, take: 1, select: { latitude: true, longitude: true, estimated: true } } }
  });
  const [latitude, longitude] = centers[user.city];
  const destination = user.addresses[0] ?? { latitude, longitude };
  const priceLimit = Math.min(user.defaultBudget, f.maxPrice ?? user.defaultBudget);
  const restaurants = await db.restaurant.findMany({
    where: { city: user.city, id: restaurantId, isOpen: restaurantId ? undefined : true,
      cuisine: f.cuisine ? { equals: f.cuisine, mode: "insensitive" } : undefined,
      rating: { gte: f.minRating } },
    orderBy: [{ rating: "desc" }, { id: "asc" }],
    select: {
      id: true, name: true, cuisine: true, rating: true, isOpen: true, priceBand: true,
      latitude: true, longitude: true,
      dishes: {
        where: { price: { lte: priceLimit },
          vegType: f.veg ? "VEG" : undefined, spiceLevel: { gte: f.minSpice } },
        orderBy: [{ price: "asc" }, { id: "asc" }],
        select: { id: true, name: true, price: true, rating: true, spiceLevel: true,
          allergens: true, vegType: true, jainFriendly: true, prepMinutes: true }
      }
    }
  });
  const query = f.q?.toLowerCase();
  if (query && reportBlocked) {
    const exact = restaurants.flatMap(r => r.dishes).filter(d =>
      d.name.toLowerCase().split(" (")[0] === query);
    const shared = user.allergens.filter(a => exact.length && exact.every(d => d.allergens.includes(a)));
    if (shared.length) reportBlocked(shared);
  }
  return restaurants.flatMap(({ dishes, latitude, longitude, ...restaurant }) => {
    const travel = travelMinutes({ latitude, longitude }, destination);
    const match = !query || restaurant.name.toLowerCase().includes(query)
      || restaurant.cuisine.toLowerCase().includes(query);
    const items = dishes.filter(d => compatible(user, d)
      && (match || d.name.toLowerCase().includes(query!))
      && (!f.maxEta || d.prepMinutes + travel <= f.maxEta))
      .map(d => ({ ...d, etaMinutes: d.prepMinutes + travel }));
    if (!restaurantId && !items.length) return [];
    return [{ ...restaurant, locationSource: user.addresses.length && !user.addresses[0].estimated ? "address" : "city_estimate",
      travelMinutes: travel, dishes: items }];
  });
}

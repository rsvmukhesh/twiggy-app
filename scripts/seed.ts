import 'dotenv/config';
import { allergen } from '../src/allergens.js';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PrismaClient, DishVegType } from '@prisma/client';

const prisma = new PrismaClient();
const dataDir = resolve(process.cwd(), 'data');

type RestaurantRow = {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string;
  is_open: boolean; price_band: number;
};
type DishRow = {
  id: string; restaurant_id: string; name: string; veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean; spice_level: number; allergens: string[];
  price: number; prep_minutes: number; rating: number;
};

async function loadJson<T>(name: string): Promise<T> {
  return JSON.parse(await readFile(resolve(dataDir, name), 'utf8')) as T;
}
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Dataset validation failed: ${message}`);
}
function validate(restaurants: RestaurantRow[], dishes: DishRow[]) {
  assert(restaurants.length === 120, `expected 120 restaurants, got ${restaurants.length}`);
  assert(dishes.length === 3000, `expected 3000 dishes, got ${dishes.length}`);
  const restaurantIds = new Set<string>();
  for (const r of restaurants) {
    assert(!restaurantIds.has(r.id), `duplicate restaurant id ${r.id}`);
    restaurantIds.add(r.id);
    assert(r.id && r.name && r.city && r.cuisine, `restaurant ${r.id} missing required text`);
    assert(Number.isFinite(r.lat) && Number.isFinite(r.lng), `invalid coordinates for ${r.id}`);
    assert(r.rating >= 0 && r.rating <= 5, `invalid rating for ${r.id}`);
    assert(Number.isInteger(r.price_band) && r.price_band >= 1 && r.price_band <= 4, `invalid price_band for ${r.id}`);
  }
  const dishIds = new Set<string>();
  for (const d of dishes) {
    assert(!dishIds.has(d.id), `duplicate dish id ${d.id}`);
    dishIds.add(d.id);
    assert(restaurantIds.has(d.restaurant_id), `${d.id} references unknown restaurant ${d.restaurant_id}`);
    assert(['veg', 'egg', 'nonveg'].includes(d.veg_type), `invalid veg_type for ${d.id}`);
    assert(allergen.array().safeParse(d.allergens).success, `invalid allergen data for ${d.id}`);
    assert(Number.isInteger(d.price) && d.price > 0, `invalid price for ${d.id}`);
    assert(Number.isInteger(d.prep_minutes) && d.prep_minutes > 0, `invalid prep time for ${d.id}`);
    assert(Number.isInteger(d.spice_level) && d.spice_level >= 0 && d.spice_level <= 5, `invalid spice level for ${d.id}`);
  }
}

async function inChunks<T>(items: T[], size: number, work: (item: T) => Promise<unknown>) {
  for (let i = 0; i < items.length; i += size) {
    await Promise.all(items.slice(i, i + size).map(work));
    console.log(`  processed ${Math.min(i + size, items.length)}/${items.length}`);
  }
}

async function main() {
  const restaurants = await loadJson<RestaurantRow[]>('restaurants.json');
  const dishes = await loadJson<DishRow[]>('dishes.json');
  validate(restaurants, dishes);

  console.log(`Seeding ${restaurants.length} restaurants...`);
  await inChunks(restaurants, 20, (r) => prisma.restaurant.upsert({
    where: { id: r.id },
    create: {
      id: r.id, name: r.name, city: r.city, cuisine: r.cuisine,
      description: r.description, latitude: r.lat, longitude: r.lng,
      rating: r.rating, openHours: r.open_hours, isOpen: r.is_open, priceBand: r.price_band,
    },
    update: {
      name: r.name, city: r.city, cuisine: r.cuisine, description: r.description,
      latitude: r.lat, longitude: r.lng, rating: r.rating, openHours: r.open_hours,
      isOpen: r.is_open, priceBand: r.price_band,
    },
  }));

  console.log(`Seeding ${dishes.length} dishes...`);
  await inChunks(dishes, 50, (d) => prisma.dish.upsert({
    where: { id: d.id },
    create: {
      id: d.id, restaurantId: d.restaurant_id, name: d.name,
      vegType: d.veg_type.toUpperCase() as DishVegType,
      jainFriendly: d.jain_friendly, spiceLevel: d.spice_level,
      allergens: d.allergens, price: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
    },
    update: {
      restaurantId: d.restaurant_id, name: d.name,
      vegType: d.veg_type.toUpperCase() as DishVegType,
      jainFriendly: d.jain_friendly, spiceLevel: d.spice_level,
      allergens: d.allergens, price: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
    },
  }));

  const [restaurantCount, dishCount] = await Promise.all([
    prisma.restaurant.count(), prisma.dish.count(),
  ]);
  console.log('\nTwiggy seed completed.');
  console.log(`Restaurants in DB: ${restaurantCount}`);
  console.log(`Dishes in DB:      ${dishCount}`);
  console.log('Source descriptions are stored verbatim and must always be treated as untrusted data.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => prisma.$disconnect());

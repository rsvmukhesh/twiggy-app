import assert from "node:assert/strict";
import { test } from "node:test";
import dishes from "../data/dishes.json";
import restaurants from "../data/restaurants.json";
import intents from "../data/intents.json";

function checkIds(ids: string[], count: number, prefix: string, width: number) {
  const expected = Array.from({ length: count }, (_, i) =>
    prefix + String(i + 1).padStart(width, "0"));
  assert.deepEqual(ids.sort(), expected);
}

test("v1 catalog preserves evaluator IDs and 25 dishes per restaurant", () => {
  checkIds(restaurants.map(r => r.id), 120, "R", 3);
  checkIds(dishes.map(d => d.id), 3000, "D", 4);
  assert.equal(new Set(restaurants.map(r => r.city)).size, 6);
  const counts = new Map(restaurants.map(r => [r.id, 0]));
  for (const dish of dishes) {
    const count = counts.get(dish.restaurant_id);
    assert.ok(count !== undefined, dish.id);
    counts.set(dish.restaurant_id, count + 1);
    assert.ok(Array.isArray(dish.allergens), dish.id);
    assert.ok(Number.isInteger(dish.spice_level) && dish.spice_level >= 0 && dish.spice_level <= 5, dish.id);
  }
  for (const [id, count] of counts) assert.equal(count, 25, id);
});

test("v1 evaluation has 40 distinct IDs with profiles and expected outcomes", () => {
  checkIds(intents.map(i => String(i.id).padStart(2, "0")), 40, "", 2);
  for (const intent of intents) {
    assert.ok(intent.text.trim());
    assert.ok(restaurants.some(r => r.city === intent.profile.city));
    assert.ok(intent.profile.diet && Array.isArray(intent.profile.allergens));
    assert.ok(Object.keys(intent.expect).length > 0);
  }
});

import { z } from "zod";

export const allergen = z.enum(["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"]);
const aliases = new Map([
  ["peanuts", "peanut"], ["groundnut", "peanut"], ["groundnuts", "peanut"],
  ["tree_nuts", "tree_nut"], ["eggs", "egg"], ["milk", "dairy"], ["soya", "soy"]
]);
export const restriction = z.string().trim().max(40).toLowerCase()
  .transform(value => value.replace(/[ -]+/g, "_"))
  .transform(value => aliases.get(value) ?? value).pipe(allergen);

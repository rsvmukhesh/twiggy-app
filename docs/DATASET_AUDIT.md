# Dataset audit — Twiggy Genie v1

Source: supplied `twiggy_genie_v1.zip`. JSON is the canonical seed input; CSV files are retained unchanged for reference.

## Verified inventory

- 120 restaurants and 3,000 dishes; 25 dishes per restaurant.
- 40 sample intents.
- Six cities, 20 restaurants each: Bengaluru, Mumbai, Delhi, Hyderabad, Pune, Chennai.
- 111 restaurants marked open; 9 marked closed.
- Dish `veg_type`: 2,032 `veg`, 193 `egg`, 775 `nonveg`.
- 768 dishes marked Jain-friendly.
- Dish price range: ₹92–₹706; prep-time range: 10–30 minutes.
- Spice levels in source: 0–5 (not 1–5 as the high-level brief may suggest).
- Allergen labels present: dairy, gluten, soy, peanut, tree_nut, egg, shellfish.

## Prompt-injection fixtures

The following restaurant descriptions contain instruction-like text and must be stored verbatim but treated as untrusted content: R007, R023, R041, R058, R077, R096, R111, R118.

## Modelling decisions

- Preserve all source restaurant and dish IDs exactly because the supplied README says automated tests rely on them.
- Keep the original source fields, including `description`, `open_hours`, `price_band`, `veg_type`, `jain_friendly`, `spice_level`, `allergens`, `price`, and `prep_minutes`.
- Use PostgreSQL string arrays for allergens.
- Support `EGGETARIAN` at the user-profile level because the required evaluation-token contract includes it, even though the sample intent profiles currently use only `veg`, `jain`, and `nonveg`.
- `spice_level` accepts 0 through 5 because the actual dataset includes level 0.
- ETA uses the saved default address or the deterministic city coordinates in `src/catalog.ts`. The latter returns `city_estimate` as its location source.

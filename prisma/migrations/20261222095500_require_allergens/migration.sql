-- Never infer allergy safety by backfilling missing data.
BEGIN;
ALTER TABLE "users" ALTER COLUMN "allergens" SET NOT NULL;
ALTER TABLE "dishes" ALTER COLUMN "allergens" SET NOT NULL,
  ALTER COLUMN "allergens" DROP DEFAULT;
COMMIT;

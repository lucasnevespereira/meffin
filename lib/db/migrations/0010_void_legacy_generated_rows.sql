-- Rows an early version of the cron generated, marked "(Monthly Budget)" or "(Annual Renewal)"
-- in the description. The dashboard has always left them out of its totals while the
-- transaction list still showed them, so a month never added up. Voiding hides them
-- everywhere and keeps the data: setting "voided" back to false restores them.
UPDATE "transactions"
SET "voided" = true, "updated_at" = now()
WHERE "series_id" IS NULL
  AND "voided" = false
  AND ("description" LIKE '%(Monthly Budget)%' OR "description" LIKE '%(Annual Renewal)%');

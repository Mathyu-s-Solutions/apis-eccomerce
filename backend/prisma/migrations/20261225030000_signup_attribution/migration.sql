-- MAT-64: origen (UTM) de cada registro. Lo escribe /api/auth/session solo al crear la cuenta.
-- Conteo por campaña:
--   SELECT signup_attribution->>'utm_campaign' AS campana, signup_attribution->>'utm_content' AS boton, COUNT(*)
--     FROM users WHERE created_at >= '2026-12-25' GROUP BY 1, 2 ORDER BY 3 DESC;
-- AlterTable
ALTER TABLE "users" ADD COLUMN "signup_attribution" JSONB;

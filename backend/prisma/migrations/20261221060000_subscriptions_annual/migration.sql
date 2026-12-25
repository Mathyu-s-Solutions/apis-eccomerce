-- Plan anual: el cliente paga 12 meses de una vez y renueva una vez al año.
-- Todos los planes actuales quedan como mensuales (false): no cambia ninguno.
-- AlterTable
ALTER TABLE "subscriptions" ADD COLUMN "annual" BOOLEAN NOT NULL DEFAULT false;

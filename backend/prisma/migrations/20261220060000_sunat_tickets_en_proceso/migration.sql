-- SUNAT a veces responde el estado de un ticket como "0098" (en proceso) en vez de "98", y la API lo tomaba como un
-- envío terminado sin constancia: el resumen o la baja quedaba RECHAZADO sin que SUNAT lo rechazara. Esos vuelven a
-- PENDIENTE para que el worker le pregunte otra vez a SUNAT por su ticket: si los aceptó, sus comprobantes pasan a
-- ANULADO; si los rechazó, quedan RECHAZADO con el código y el motivo reales.
UPDATE "sunat_documents"
SET "status" = 'PENDIENTE',
    "sunat_code" = NULL,
    "sunat_message" = NULL,
    "observations" = NULL,
    "next_check_at" = CURRENT_TIMESTAMP,
    "updated_at" = CURRENT_TIMESTAMP
WHERE "type" IN ('RC', 'RA')
  AND "status" = 'RECHAZADO'
  AND "cdr" IS NULL
  AND "ticket" IS NOT NULL
  AND "sunat_code" ~ '^0*98$';

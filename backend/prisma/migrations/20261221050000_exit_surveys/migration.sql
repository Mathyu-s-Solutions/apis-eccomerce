-- Encuesta de salida: por qué un cliente no renovó su plan (la escribe el portal, /encuesta).
-- Una por cliente y vencimiento: si vuelve a responder, se actualiza.
-- CreateTable
CREATE TABLE "exit_surveys" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "plans" TEXT NOT NULL,
    "expired_at" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "comment" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "exit_surveys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "exit_surveys_user_id_expired_at_key" ON "exit_surveys"("user_id", "expired_at");

-- CreateIndex
CREATE INDEX "exit_surveys_created_at_idx" ON "exit_surveys"("created_at");

-- AddForeignKey
ALTER TABLE "exit_surveys" ADD CONSTRAINT "exit_surveys_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

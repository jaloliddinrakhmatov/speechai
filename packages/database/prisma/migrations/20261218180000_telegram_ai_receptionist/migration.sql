-- Telegram AI receptionist: org-owned bots answered by an AI agent, the Call
-- channel (VOICE | TELEGRAM), and the Telegram identity on Customer.
-- CreateEnum
CREATE TYPE "CallChannel" AS ENUM ('VOICE', 'TELEGRAM');

-- CreateEnum
CREATE TYPE "TelegramBotMode" AS ENUM ('WEBHOOK', 'POLLING');

-- AlterTable
ALTER TABLE "calls" ADD COLUMN     "channel" "CallChannel" NOT NULL DEFAULT 'VOICE';

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "telegram_user_id" TEXT,
ADD COLUMN     "telegram_username" TEXT;

-- CreateTable
CREATE TABLE "telegram_bots" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "agent_id" TEXT,
    "telegram_bot_id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "display_name" TEXT,
    "token_ciphertext" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "mode" "TelegramBotMode" NOT NULL DEFAULT 'POLLING',
    "webhook_secret_hash" TEXT,
    "greeting" TEXT,
    "voice_replies" BOOLEAN NOT NULL DEFAULT false,
    "last_update_id" BIGINT,
    "last_message_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "telegram_bots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "telegram_bots_telegram_bot_id_key" ON "telegram_bots"("telegram_bot_id");

-- CreateIndex
CREATE INDEX "telegram_bots_organization_id_idx" ON "telegram_bots"("organization_id");

-- CreateIndex
CREATE INDEX "calls_external_ref_idx" ON "calls"("external_ref");

-- CreateIndex
CREATE INDEX "customers_organization_id_telegram_user_id_idx" ON "customers"("organization_id", "telegram_user_id");

-- AddForeignKey
ALTER TABLE "telegram_bots" ADD CONSTRAINT "telegram_bots_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telegram_bots" ADD CONSTRAINT "telegram_bots_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Row-Level Security (defense-in-depth behind the app-layer tenant extension).
DO $$
DECLARE
  t text;
  tenant_tables text[] := ARRAY['telegram_bots'];
BEGIN
  FOREACH t IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I;', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL '
      || 'USING (organization_id = current_setting(''app.current_org'', true)) '
      || 'WITH CHECK (organization_id = current_setting(''app.current_org'', true));',
      t
    );
  END LOOP;
END
$$;

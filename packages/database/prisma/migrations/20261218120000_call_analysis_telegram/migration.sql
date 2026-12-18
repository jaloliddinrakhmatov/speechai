-- Post-call AI analysis (call_analyses, 1:1 with calls) + Telegram notifications
-- (telegram_connections, one per org; NotificationChannel gains TELEGRAM).
-- Both new tables are tenant-scoped: RLS + the tenant_isolation policy are enabled
-- at the bottom, exactly like 20251022210000_phase7_rls.
-- CreateEnum
CREATE TYPE "CallAnalysisStatus" AS ENUM ('PENDING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "CallSentiment" AS ENUM ('POSITIVE', 'NEUTRAL', 'NEGATIVE');

-- CreateEnum
CREATE TYPE "CallIntent" AS ENUM ('BOOKING', 'PRICE_INQUIRY', 'INFO', 'RESCHEDULE', 'CANCEL', 'COMPLAINT', 'OTHER');

-- CreateEnum
CREATE TYPE "CallOutcome" AS ENUM ('BOOKED', 'RESCHEDULED', 'CANCELED', 'ANSWERED', 'TRANSFERRED', 'UNRESOLVED', 'ABANDONED');

-- AlterEnum
ALTER TYPE "NotificationChannel" ADD VALUE 'TELEGRAM';

-- CreateTable
CREATE TABLE "call_analyses" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "call_id" TEXT NOT NULL,
    "status" "CallAnalysisStatus" NOT NULL DEFAULT 'PENDING',
    "summary" TEXT,
    "sentiment" "CallSentiment",
    "intent" "CallIntent",
    "outcome" "CallOutcome",
    "quality_score" INTEGER,
    "customer_name" TEXT,
    "follow_up_needed" BOOLEAN NOT NULL DEFAULT false,
    "follow_up_note" TEXT,
    "model" TEXT,
    "error" TEXT,
    "analyzed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "call_analyses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "telegram_connections" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "chat_id" TEXT,
    "chat_type" TEXT,
    "chat_title" TEXT,
    "chat_username" TEXT,
    "link_code_hash" TEXT,
    "link_code_expires_at" TIMESTAMP(3),
    "notify_appointments" BOOLEAN NOT NULL DEFAULT true,
    "notify_transfers" BOOLEAN NOT NULL DEFAULT true,
    "notify_call_alerts" BOOLEAN NOT NULL DEFAULT true,
    "connected_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "telegram_connections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "call_analyses_call_id_key" ON "call_analyses"("call_id");

-- CreateIndex
CREATE INDEX "call_analyses_organization_id_idx" ON "call_analyses"("organization_id");

-- CreateIndex
CREATE INDEX "call_analyses_organization_id_outcome_idx" ON "call_analyses"("organization_id", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "telegram_connections_organization_id_key" ON "telegram_connections"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "telegram_connections_link_code_hash_key" ON "telegram_connections"("link_code_hash");

-- AddForeignKey
ALTER TABLE "call_analyses" ADD CONSTRAINT "call_analyses_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "call_analyses" ADD CONSTRAINT "call_analyses_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "calls"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telegram_connections" ADD CONSTRAINT "telegram_connections_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-Level Security (defense-in-depth behind the app-layer tenant extension).
DO $$
DECLARE
  t text;
  tenant_tables text[] := ARRAY['call_analyses','telegram_connections'];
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

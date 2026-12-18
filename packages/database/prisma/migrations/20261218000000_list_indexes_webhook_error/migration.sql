-- Indexes backing the dashboard list queries (newest-first, per organization),
-- plus a nullable failure reason on webhook deliveries (e.g. SSRF-blocked target).
-- AlterTable
ALTER TABLE "webhook_deliveries" ADD COLUMN     "last_error" TEXT;

-- CreateIndex
CREATE INDEX "calls_organization_id_started_at_idx" ON "calls"("organization_id", "started_at");

-- CreateIndex
CREATE INDEX "customers_organization_id_created_at_idx" ON "customers"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "notifications_organization_id_created_at_idx" ON "notifications"("organization_id", "created_at");

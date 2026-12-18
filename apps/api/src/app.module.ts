import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_FILTER, APP_INTERCEPTOR } from "@nestjs/core";
import { validateEnv } from "./config/env";
import { ProblemDetailsFilter } from "./common/problem-details.filter";
import { TenantInterceptor } from "./tenancy/tenant.interceptor";
import { HealthModule } from "./health/health.module";
import { PrismaModule } from "./prisma/prisma.module";
import { RedisModule } from "./redis/redis.module";
import { AuditModule } from "./audit/audit.module";
import { UsersModule } from "./users/users.module";
import { AuthModule } from "./auth/auth.module";
import { OrganizationsModule } from "./organizations/organizations.module";
import { MembershipsModule } from "./memberships/memberships.module";
import { ApiKeysModule } from "./api-keys/api-keys.module";
import { AgentsModule } from "./agents/agents.module";
import { KnowledgeModule } from "./knowledge/knowledge.module";
import { CustomersModule } from "./customers/customers.module";
import { AppointmentsModule } from "./appointments/appointments.module";
import { CallsModule } from "./calls/calls.module";
import { InternalModule } from "./internal/internal.module";
import { PhoneNumbersModule } from "./phone-numbers/phone-numbers.module";
import { WebhooksModule } from "./webhooks/webhooks.module";
import { WerModule } from "./wer/wer.module";
import { BillingModule } from "./billing/billing.module";
import { IntegrationsModule } from "./integrations/integrations.module";
import { NotificationsModule } from "./notifications/notifications.module";
import { ComplianceModule } from "./compliance/compliance.module";
import { MetricsModule } from "./metrics/metrics.module";
import { ReportsModule } from "./reports/reports.module";
import { PublicModule } from "./public/public.module";
import { TelegramBotsModule } from "./telegram-bots/telegram-bots.module";
import { HttpMetricsInterceptor } from "./metrics/http-metrics.interceptor";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      // Load the monorepo-root .env first, then any app-local override.
      envFilePath: ["../../.env", ".env"],
      validate: validateEnv,
    }),
    PrismaModule,
    RedisModule,
    AuditModule,
    UsersModule,
    AuthModule,
    OrganizationsModule,
    MembershipsModule,
    ApiKeysModule,
    AgentsModule,
    KnowledgeModule,
    CustomersModule,
    AppointmentsModule,
    CallsModule,
    PhoneNumbersModule,
    WebhooksModule,
    WerModule,
    BillingModule,
    IntegrationsModule,
    NotificationsModule,
    ComplianceModule,
    MetricsModule,
    ReportsModule,
    PublicModule,
    TelegramBotsModule,
    InternalModule,
    HealthModule,
  ],
  providers: [
    // RFC 9457 problem+json for every error (preserves the Terminus health body).
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
    // Outermost interceptor: time every request into the metrics registry.
    { provide: APP_INTERCEPTOR, useClass: HttpMetricsInterceptor },
    // Bind the authenticated principal's org into the tenant context per request.
    { provide: APP_INTERCEPTOR, useClass: TenantInterceptor },
  ],
})
export class AppModule {}

import { Module } from "@nestjs/common";
import { CallAnalysisQueue } from "./call-analysis.queue";
import { CallAnalysisService } from "./call-analysis.service";
import { CallsController } from "./calls.controller";
import { CallsService } from "./calls.service";
import { storageProvider } from "./storage.provider";

@Module({
  controllers: [CallsController],
  providers: [CallsService, storageProvider, CallAnalysisQueue, CallAnalysisService],
  exports: [CallAnalysisService],
})
export class CallsModule {}

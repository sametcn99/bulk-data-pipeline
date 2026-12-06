import { Module } from '@nestjs/common';
import { HealthController } from './http/health.controller.js';
import { ImportsModule } from './imports/imports.module.js';
import { BullMqMigrations } from './queue/bullmq-migrations.js';

@Module({
  imports: [ImportsModule],
  controllers: [HealthController],
  providers: [BullMqMigrations],
})
export class AppModule {}

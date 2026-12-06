import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { ImportStorageModule } from './import-storage.module.js';
import { ImportsController } from './imports.controller.js';
import { ImportsService } from './imports.service.js';

@Module({
  imports: [DatabaseModule, ImportStorageModule],
  controllers: [ImportsController],
  providers: [ImportsService],
})
export class ImportsModule {}

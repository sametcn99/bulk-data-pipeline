import { Module } from '@nestjs/common';
import { resolve } from 'node:path';
import { MAX_IMPORT_FILE_BYTES } from './import-limits.js';
import {
  IMPORT_STORAGE_OPTIONS,
  ImportStorageService,
  type ImportStorageOptions,
} from './import-storage.service.js';

@Module({
  providers: [
    ImportStorageService,
    {
      provide: IMPORT_STORAGE_OPTIONS,
      useValue: {
        directory: resolve('uploads'),
        maxBytes: MAX_IMPORT_FILE_BYTES,
      } satisfies ImportStorageOptions,
    },
  ],
  exports: [ImportStorageService],
})
export class ImportStorageModule {}

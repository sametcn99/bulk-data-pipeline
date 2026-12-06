import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { dataSourceOptions } from './data-source.js';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      ...dataSourceOptions,
      migrationsRun: true,
      retryAttempts: 1,
    }),
  ],
  exports: [TypeOrmModule],
})
export class DatabaseModule {}

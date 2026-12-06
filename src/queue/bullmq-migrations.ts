import { Injectable, type OnModuleInit } from '@nestjs/common';
import { runMigrations } from 'bullmq';
import { Pool } from 'pg';

@Injectable()
export class BullMqMigrations implements OnModuleInit {
  async onModuleInit(): Promise<void> {
    const pool = new Pool({ connectionTimeoutMillis: 5_000 });
    try {
      const client = await pool.connect();
      try {
        await runMigrations(client);
      } finally {
        client.release();
      }
    } finally {
      await pool.end();
    }
  }
}

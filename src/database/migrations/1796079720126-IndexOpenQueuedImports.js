/**
 * @typedef {import('typeorm').MigrationInterface} MigrationInterface
 * @typedef {import('typeorm').QueryRunner} QueryRunner
 */

/**
 * @class
 * @implements {MigrationInterface}
 */
export class IndexOpenQueuedImports1796079720126 {
    name = 'IndexOpenQueuedImports1796079720126'

    /**
     * @param {QueryRunner} queryRunner
     */
    async up(queryRunner) {
        await queryRunner.query(`CREATE INDEX "imports_open_queued_idx" ON "imports"  ("id") WHERE "queued_at" IS NOT NULL AND "status" IN ('pending', 'processing')`);
    }

    /**
     * @param {QueryRunner} queryRunner
     */
    async down(queryRunner) {
        await queryRunner.query(`DROP INDEX "public"."imports_open_queued_idx"`);
    }
}

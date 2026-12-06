import { TableColumn } from 'typeorm';

export class ImportResumeState1796085000000 {
  name = 'ImportResumeState1796085000000';

  async up(queryRunner) {
    await queryRunner.addColumn('imports', new TableColumn({
      name: 'resume_state',
      type: 'jsonb',
      isNullable: true,
    }));
  }

  async down(queryRunner) {
    await queryRunner.dropColumn('imports', 'resume_state');
  }
}

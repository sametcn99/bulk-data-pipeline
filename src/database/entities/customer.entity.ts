import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import {
  Check,
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { customerFormats } from '../../imports/csv/customer-formats.js';
import { ImportEntity } from './import.entity.js';
import { csvWhitespace, matchesAscii } from './postgres-checks.js';

@Entity('customers')
@ApiSchema({
  name: 'CustomerCsvRow',
  title: 'Customer CSV row',
  description: 'Eight columns for each customer row in the uploaded CSV file.',
})
@Unique('customers_national_id_key', ['nationalId'])
@Check('customers_date_order_check', '"birth_date" <= "created_date"')
@Check(
  'customers_dates_range_check',
  `"birth_date" >= DATE '0001-01-01' AND "created_date" <= DATE '9999-12-31'`,
)
@Check(
  'customers_required_text_check',
  ['customer_id', 'first_name', 'last_name']
    .map(
      (column) =>
        `"${column}" <> '' AND "${column}" = btrim("${column}", ${csvWhitespace})`,
    )
    .join(' AND '),
)
@Check(
  'customers_national_id_format_check',
  matchesAscii('national_id', customerFormats.nationalId),
)
@Check(
  'customers_phone_format_check',
  matchesAscii('phone', customerFormats.phone),
)
@Check(
  'customers_email_format_check',
  `length("email") <= ${customerFormats.maxEmailLength}
    AND length(split_part("email", '@', 1)) <= ${customerFormats.maxEmailLocalLength}
    AND ${matchesAscii('email', customerFormats.email)}`,
)
export class CustomerEntity {
  @PrimaryGeneratedColumn('identity', { type: 'bigint' })
  id!: string;

  @Column('uuid', { name: 'import_id' })
  importId!: string;

  @ManyToOne(() => ImportEntity, { nullable: false })
  @JoinColumn({ name: 'import_id' })
  import!: ImportEntity;

  @ApiProperty({
    name: 'Customer ID',
    minLength: 1,
    description:
      'Customer reference from the source system. It may be repeated.',
    example: 'M-001',
  })
  @Column('text', { name: 'customer_id' })
  customerId!: string;

  @ApiProperty({
    name: 'First Name',
    minLength: 1,
    description: 'Customer first name.',
    example: 'Sample',
  })
  @Column('text', { name: 'first_name' })
  firstName!: string;

  @ApiProperty({
    name: 'Last Name',
    minLength: 1,
    description: 'Customer last name.',
    example: 'Customer',
  })
  @Column('text', { name: 'last_name' })
  lastName!: string;

  @ApiProperty({
    name: 'National ID',
    pattern: customerFormats.nationalId.source,
    description:
      '11 digits, not starting with zero. A row is a duplicate if the same value was recorded before.',
    example: '12345678901',
  })
  @Column('text', { name: 'national_id' })
  nationalId!: string;

  @ApiProperty({
    name: 'Email',
    format: 'email',
    pattern: customerFormats.email.source,
    maxLength: customerFormats.maxEmailLength,
    description:
      'Required email address. The part before @ can contain up to 64 characters.',
    example: 'sample@example.test',
  })
  @Column('text')
  email!: string;

  @ApiProperty({
    name: 'Phone',
    pattern: customerFormats.phone.source,
    description: '8–15 digits after the + sign, with no spaces.',
    example: '+12025550123',
  })
  @Column('text')
  phone!: string;

  @ApiProperty({
    name: 'Birth Date',
    format: 'date',
    description:
      'Birth date in YYYY-MM-DD format. It cannot be after the created date.',
    example: '2000-01-01',
  })
  @Column('date', { name: 'birth_date' })
  birthDate!: string;

  @ApiProperty({
    name: 'Created Date',
    format: 'date',
    description: 'Source record date in YYYY-MM-DD format.',
    example: '2026-01-01',
  })
  @Column('date', { name: 'created_date' })
  createdDate!: string;
}

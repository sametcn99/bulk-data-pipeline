/**
 * @typedef {import('typeorm').MigrationInterface} MigrationInterface
 * @typedef {import('typeorm').QueryRunner} QueryRunner
 */

/**
 * @class
 * @implements {MigrationInterface}
 */
export class EnforceImportIntegrity1796072163265 {
    name = 'EnforceImportIntegrity1796072163265'

    /**
     * @param {QueryRunner} queryRunner
     */
    async up(queryRunner) {
        await queryRunner.query(`ALTER TABLE "imports" DROP CONSTRAINT "imports_progress_bounds_check"`);
        await queryRunner.query(`ALTER TABLE "imports" DROP CONSTRAINT "imports_record_counts_check"`);
        await queryRunner.query(`ALTER TABLE "import_errors" DROP CONSTRAINT "import_errors_reason_codes_check"`);
        await queryRunner.query(`ALTER TABLE "import_errors" DROP CONSTRAINT "import_errors_position_check"`);
        await queryRunner.query(`ALTER TABLE "imports" ADD CONSTRAINT "imports_workflow_check" CHECK (("started_at" IS NULL) = ("active_attempt" = 0)
    AND ("finished_at" IS NULL) = ("status" IN ('pending', 'processing'))
    AND ("failure_code" IS NOT NULL) = ("status" = 'failed')
    AND CASE "status"
      WHEN 'pending' THEN "started_at" IS NULL AND "processed_records" = 0 AND "total_records" IS NULL
      WHEN 'processing' THEN "started_at" IS NOT NULL AND "total_records" IS NULL
      WHEN 'completed' THEN "started_at" IS NOT NULL AND "total_records" IS NOT NULL
        AND "successful_records" > 0 AND "successful_records" = "processed_records"
      WHEN 'partially_completed' THEN "started_at" IS NOT NULL AND "total_records" IS NOT NULL
        AND "successful_records" > 0 AND "successful_records" < "processed_records"
      WHEN 'failed' THEN
        ("started_at" IS NOT NULL OR ("processed_records" = 0 AND "total_records" IS NULL))
        AND ("total_records" IS NULL OR "successful_records" = 0)
      ELSE FALSE
    END)`);
        await queryRunner.query(`ALTER TABLE "imports" ADD CONSTRAINT "imports_failure_metadata_check" CHECK (("failure_code" IS NULL OR "failure_code" COLLATE "C" ~ '^[A-Z][A-Z0-9_]{0,63}$')
    AND ("failure_line_number" IS NULL OR "failure_code" IS NOT NULL))`);
        await queryRunner.query(`ALTER TABLE "imports" ADD CONSTRAINT "imports_times_check" CHECK (isfinite("uploaded_at")
    AND ("started_at" IS NULL OR (isfinite("started_at") AND "started_at" >= date_trunc('milliseconds', "uploaded_at")))
    AND ("queued_at" IS NULL OR (isfinite("queued_at") AND "queued_at" >= date_trunc('milliseconds', "uploaded_at")))
    AND ("finished_at" IS NULL OR (isfinite("finished_at")
      AND "finished_at" >= COALESCE("started_at", date_trunc('milliseconds', "uploaded_at")))))`);
        await queryRunner.query(`ALTER TABLE "imports" ADD CONSTRAINT "imports_file_metadata_check" CHECK ("storage_key" = "id"::text || '.csv'
    AND btrim("file_name", U&'\\0009\\000A\\000B\\000C\\000D\\0020\\00A0\\1680\\2000\\2001\\2002\\2003\\2004\\2005\\2006\\2007\\2008\\2009\\200A\\2028\\2029\\202F\\205F\\3000\\FEFF') <> ''
    AND strpos("file_name", '/') = 0 AND strpos("file_name", chr(92)) = 0
    AND "file_size_bytes" BETWEEN 1 AND 536870912)`);
        await queryRunner.query(`ALTER TABLE "imports" ADD CONSTRAINT "imports_checkpoint_check" CHECK ("last_record_number" = "processed_records"::bigint + 1
    AND ("total_records" IS NULL OR "total_records" = "processed_records"))`);
        await queryRunner.query(`ALTER TABLE "imports" ADD CONSTRAINT "imports_progress_values_check" CHECK ("active_attempt" >= 0 AND "processed_records" BETWEEN 0 AND 1000000
    AND "successful_records" >= 0
    AND "invalid_records" >= 0 AND "duplicate_records" >= 0
    AND ("failure_line_number" IS NULL OR "failure_line_number" >= 1))`);
        await queryRunner.query(`ALTER TABLE "imports" ADD CONSTRAINT "imports_count_balance_check" CHECK ("processed_records" = "successful_records"::bigint + "invalid_records" + "duplicate_records")`);
        await queryRunner.query(`ALTER TABLE "customers" ADD CONSTRAINT "customers_email_format_check" CHECK (length("email") <= 254
    AND length(split_part("email", '@', 1)) <= 64
    AND "email" COLLATE "C" ~ '^[A-Za-z0-9!#$%&''*+/=?^_\`{|}~-]+(?:[.][A-Za-z0-9!#$%&''*+/=?^_\`{|}~-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:[.][A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$')`);
        await queryRunner.query(`ALTER TABLE "customers" ADD CONSTRAINT "customers_phone_format_check" CHECK ("phone" COLLATE "C" ~ '^[+][0-9]{8,15}$')`);
        await queryRunner.query(`ALTER TABLE "customers" ADD CONSTRAINT "customers_national_id_format_check" CHECK ("national_id" COLLATE "C" ~ '^[1-9][0-9]{10}$')`);
        await queryRunner.query(`ALTER TABLE "customers" ADD CONSTRAINT "customers_required_text_check" CHECK ("customer_id" <> '' AND "customer_id" = btrim("customer_id", U&'\\0009\\000A\\000B\\000C\\000D\\0020\\00A0\\1680\\2000\\2001\\2002\\2003\\2004\\2005\\2006\\2007\\2008\\2009\\200A\\2028\\2029\\202F\\205F\\3000\\FEFF') AND "first_name" <> '' AND "first_name" = btrim("first_name", U&'\\0009\\000A\\000B\\000C\\000D\\0020\\00A0\\1680\\2000\\2001\\2002\\2003\\2004\\2005\\2006\\2007\\2008\\2009\\200A\\2028\\2029\\202F\\205F\\3000\\FEFF') AND "last_name" <> '' AND "last_name" = btrim("last_name", U&'\\0009\\000A\\000B\\000C\\000D\\0020\\00A0\\1680\\2000\\2001\\2002\\2003\\2004\\2005\\2006\\2007\\2008\\2009\\200A\\2028\\2029\\202F\\205F\\3000\\FEFF'))`);
        await queryRunner.query(`ALTER TABLE "customers" ADD CONSTRAINT "customers_dates_range_check" CHECK ("birth_date" >= DATE '0001-01-01' AND "created_date" <= DATE '9999-12-31')`);
        await queryRunner.query(`ALTER TABLE "import_errors" ADD CONSTRAINT "import_errors_payload_check" CHECK (CASE
    WHEN "reason_codes" = ARRAY['CSV_COLUMN_COUNT']::text[] THEN
      CASE WHEN jsonb_typeof("rejected_record") = 'array' THEN
        jsonb_array_length("rejected_record") <> 8
        AND NOT jsonb_path_exists("rejected_record", '$[*] ? (@.type() != "string")')
      ELSE FALSE END
    ELSE jsonb_typeof("rejected_record") = 'object' AND jsonb_typeof("rejected_record" -> 'customerId') IS NOT DISTINCT FROM 'string' AND jsonb_typeof("rejected_record" -> 'firstName') IS NOT DISTINCT FROM 'string' AND jsonb_typeof("rejected_record" -> 'lastName') IS NOT DISTINCT FROM 'string' AND jsonb_typeof("rejected_record" -> 'nationalId') IS NOT DISTINCT FROM 'string' AND jsonb_typeof("rejected_record" -> 'email') IS NOT DISTINCT FROM 'string' AND jsonb_typeof("rejected_record" -> 'phone') IS NOT DISTINCT FROM 'string' AND jsonb_typeof("rejected_record" -> 'birthDate') IS NOT DISTINCT FROM 'string' AND jsonb_typeof("rejected_record" -> 'createdDate') IS NOT DISTINCT FROM 'string'
  END)`);
        await queryRunner.query(`ALTER TABLE "import_errors" ADD CONSTRAINT "import_errors_reasons_match_category_check" CHECK (CASE "category"
    WHEN 'duplicate' THEN "reason_codes" = ARRAY['NATIONAL_ID_DUPLICATE']::text[]
    WHEN 'invalid' THEN cardinality("reason_codes") > 0 AND array_ndims("reason_codes") = 1
      AND "reason_codes" <@ ARRAY['CSV_COLUMN_COUNT', 'CUSTOMER_ID_REQUIRED', 'CUSTOMER_ID_INVALID_CHARACTER', 'FIRST_NAME_REQUIRED', 'FIRST_NAME_INVALID_CHARACTER', 'LAST_NAME_REQUIRED', 'LAST_NAME_INVALID_CHARACTER', 'NATIONAL_ID_REQUIRED', 'NATIONAL_ID_INVALID_FORMAT', 'EMAIL_REQUIRED', 'EMAIL_INVALID_FORMAT', 'PHONE_REQUIRED', 'PHONE_INVALID_FORMAT', 'BIRTH_DATE_REQUIRED', 'BIRTH_DATE_INVALID_FORMAT', 'CREATED_DATE_REQUIRED', 'CREATED_DATE_INVALID_FORMAT', 'BIRTH_DATE_AFTER_CREATED_DATE']::text[]
      AND (NOT ('CSV_COLUMN_COUNT' = ANY("reason_codes")) OR "reason_codes" = ARRAY['CSV_COLUMN_COUNT']::text[])
    ELSE FALSE
  END)`);
        await queryRunner.query(`ALTER TABLE "import_errors" ADD CONSTRAINT "import_errors_position_bounds_check" CHECK ("record_number" BETWEEN 2 AND 1000001
    AND "line_number" >= "record_number")`);
    }

    /**
     * @param {QueryRunner} queryRunner
     */
    async down(queryRunner) {
        await queryRunner.query(`ALTER TABLE "import_errors" DROP CONSTRAINT "import_errors_position_bounds_check"`);
        await queryRunner.query(`ALTER TABLE "import_errors" DROP CONSTRAINT "import_errors_reasons_match_category_check"`);
        await queryRunner.query(`ALTER TABLE "import_errors" DROP CONSTRAINT "import_errors_payload_check"`);
        await queryRunner.query(`ALTER TABLE "customers" DROP CONSTRAINT "customers_dates_range_check"`);
        await queryRunner.query(`ALTER TABLE "customers" DROP CONSTRAINT "customers_required_text_check"`);
        await queryRunner.query(`ALTER TABLE "customers" DROP CONSTRAINT "customers_national_id_format_check"`);
        await queryRunner.query(`ALTER TABLE "customers" DROP CONSTRAINT "customers_phone_format_check"`);
        await queryRunner.query(`ALTER TABLE "customers" DROP CONSTRAINT "customers_email_format_check"`);
        await queryRunner.query(`ALTER TABLE "imports" DROP CONSTRAINT "imports_count_balance_check"`);
        await queryRunner.query(`ALTER TABLE "imports" DROP CONSTRAINT "imports_progress_values_check"`);
        await queryRunner.query(`ALTER TABLE "imports" DROP CONSTRAINT "imports_checkpoint_check"`);
        await queryRunner.query(`ALTER TABLE "imports" DROP CONSTRAINT "imports_file_metadata_check"`);
        await queryRunner.query(`ALTER TABLE "imports" DROP CONSTRAINT "imports_times_check"`);
        await queryRunner.query(`ALTER TABLE "imports" DROP CONSTRAINT "imports_failure_metadata_check"`);
        await queryRunner.query(`ALTER TABLE "imports" DROP CONSTRAINT "imports_workflow_check"`);
        await queryRunner.query(`ALTER TABLE "import_errors" ADD CONSTRAINT "import_errors_position_check" CHECK (((record_number >= 2) AND (line_number >= 2)))`);
        await queryRunner.query(`ALTER TABLE "import_errors" ADD CONSTRAINT "import_errors_reason_codes_check" CHECK ((cardinality(reason_codes) > 0))`);
        await queryRunner.query(`ALTER TABLE "imports" ADD CONSTRAINT "imports_record_counts_check" CHECK (((processed_records = ((successful_records + invalid_records) + duplicate_records)) AND ((total_records IS NULL) OR (total_records >= processed_records))))`);
        await queryRunner.query(`ALTER TABLE "imports" ADD CONSTRAINT "imports_progress_bounds_check" CHECK (((file_size_bytes >= 0) AND (active_attempt >= 0) AND (last_record_number >= 1) AND (processed_records >= 0) AND (successful_records >= 0) AND (invalid_records >= 0) AND (duplicate_records >= 0) AND ((failure_line_number IS NULL) OR (failure_line_number >= 1))))`);
    }
}

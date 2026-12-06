import { ExclamationTriangleIcon } from '@radix-ui/react-icons';
import {
  Callout,
  Card,
  Code,
  Flex,
  Grid,
  Heading,
  Progress,
  Text,
} from '@radix-ui/themes';
import type { ImportSummary } from '../../../../../src/imports/imports.contract';
import { ImportStatusBadge } from '../../../components/ImportStatusBadge';
import { formatImportDate } from '../../../lib/format-import-date';
import { theme } from '../../../theme';

const numbers = new Intl.NumberFormat('en-US');
const failureMessages: Readonly<Record<string, string>> = {
  CSV_EMPTY: 'The CSV file contains no data records.',
  CSV_INVALID_ENCODING: 'The CSV file encoding is invalid.',
  CSV_INVALID_HEADER: 'The CSV header is invalid.',
  CSV_INVALID_SYNTAX: 'The CSV syntax is invalid.',
  CSV_NO_SUCCESSFUL_RECORDS: 'No customer records could be imported.',
  CSV_RECORD_TOO_LARGE: 'A CSV record exceeds the allowed size.',
  CSV_TOO_MANY_RECORDS: 'The CSV file exceeds the record limit.',
  IMPORT_FILE_CHANGED: 'The uploaded CSV file has changed.',
  IMPORT_FILE_MISSING: 'The uploaded CSV file could not be found.',
  IMPORT_FILE_UNREADABLE: 'The uploaded CSV file could not be read.',
  IMPORT_QUEUE_FAILED: 'The import reached the retry limit.',
};

export function ImportOverview({ summary }: { summary: ImportSummary }) {
  const { status, totalRecords, processedRecords } = summary;
  const active = status === 'pending' || status === 'processing';
  const progressValue =
    totalRecords === null
      ? null
      : totalRecords === 0
        ? 1
        : Math.min(processedRecords, totalRecords);

  const counters = [
    { label: 'Processed', value: processedRecords },
    { label: 'Successful', value: summary.successfulRecords },
    { label: 'Invalid', value: summary.invalidRecords },
    { label: 'Duplicate', value: summary.duplicateRecords },
  ];
  const timestamps = [
    { label: 'Uploaded', value: summary.uploadedAt },
    { label: 'Started', value: summary.startedAt },
    { label: 'Finished', value: summary.finishedAt },
  ];

  return (
    <Card size="3">
      <Flex direction="column" gap="4">
        <Flex align="center" justify="between" wrap="wrap" gap="2">
          <Heading as="h2" size="4" className="import-text-wrap">
            {summary.fileName}
          </Heading>
          <Text as="span" aria-live="polite">
            <ImportStatusBadge status={status} />
          </Text>
        </Flex>

        <Flex direction="column" gap="2">
          <Text size="2" weight="medium" aria-live="polite">
            {numbers.format(processedRecords)}
            {totalRecords === null
              ? ''
              : ' / ' + numbers.format(totalRecords)}{' '}
            records processed
          </Text>
          {totalRecords === null && (
            <Text size="2" color="gray">
              {active
                ? 'The total record count is not known yet.'
                : 'The total record count could not be determined.'}
            </Text>
          )}
          {(active || totalRecords !== null) && (
            <Progress
              className="import-progress"
              aria-label="Import progress"
              value={progressValue}
              max={Math.max(totalRecords ?? 1, 1)}
              color={theme.statusColors[status]}
            />
          )}
        </Flex>

        <Grid asChild columns={{ initial: '2', sm: '4' }} gap="3" m="0">
          <dl>
            {counters.map(({ label, value }) => (
              <Flex key={label} direction="column" gap="1">
                <Text asChild size="2" color="gray">
                  <dt>{label}</dt>
                </Text>
                <Text asChild size="5" weight="bold" m="0">
                  <dd>{numbers.format(value)}</dd>
                </Text>
              </Flex>
            ))}
          </dl>
        </Grid>

        <Grid asChild columns={{ initial: '1', xs: '3' }} gap="3" m="0">
          <dl>
            {timestamps.map(({ label, value }) => (
              <Flex key={label} direction="column" gap="1">
                <Text asChild size="2" color="gray">
                  <dt>{label}</dt>
                </Text>
                <Text asChild size="2" m="0">
                  <dd>
                    {value ? (
                      <time dateTime={value}>{formatImportDate(value)}</time>
                    ) : (
                      '—'
                    )}
                  </dd>
                </Text>
              </Flex>
            ))}
          </dl>
        </Grid>

        <Flex align="start" gap="2" wrap="wrap">
          <Text size="2" color="gray">
            Import ID
          </Text>
          <Code className="import-text-wrap" size="2" color="gray">
            {summary.id}
          </Code>
        </Flex>

        {status === 'failed' && (
          <Callout.Root color={theme.statusColors.failed}>
            <Callout.Icon>
              <ExclamationTriangleIcon />
            </Callout.Icon>
            <Flex direction="column" gap="1">
              <Callout.Text>
                {failureMessages[summary.failureCode ?? ''] ??
                  'The import could not be completed.'}
                {summary.failureLineNumber !== null && (
                  <> Source line {numbers.format(summary.failureLineNumber)}.</>
                )}
              </Callout.Text>
              {summary.successfulRecords > 0 && (
                <Callout.Text>
                  Saved to the database before the import stopped:{' '}
                  <Text weight="bold">
                    {numbers.format(summary.successfulRecords)} customer records
                  </Text>{' '}
                  korundu.
                </Callout.Text>
              )}
            </Flex>
          </Callout.Root>
        )}
      </Flex>
    </Card>
  );
}

import { ExclamationTriangleIcon } from '@radix-ui/react-icons';
import {
  Button,
  Callout,
  Card,
  Flex,
  Heading,
  Link,
  Spinner,
  Table,
  Text,
} from '@radix-ui/themes';
import { Link as RouterLink } from 'react-router';
import { CursorPagination } from '../../../components/CursorPagination';
import { ImportStatusBadge } from '../../../components/ImportStatusBadge';
import { TableCaption } from '../../../components/TableCaption';
import { formatImportDate } from '../../../lib/format-import-date';
import { isActiveImport } from '../../../lib/import-summary';
import { theme } from '../../../theme';
import type { useImportHistory } from '../hooks/useImportHistory';

const numbers = new Intl.NumberFormat('en-US');

export function ImportHistoryPanel({
  history,
}: {
  history: ReturnType<typeof useImportHistory>;
}) {
  const { result, pageItems, pageNumber } = history;
  return (
    <Flex direction="column" gap="3">
      <Heading as="h2" size="4">
        Import history
      </Heading>
      {result.kind === 'loading' && (
        <Card size="2">
          <Flex role="status" align="center" gap="2">
            <Spinner size="2" />
            <Text size="2">Loading import history…</Text>
          </Flex>
        </Card>
      )}
      {result.kind === 'failed' && (
        <Callout.Root color={theme.statusColors.failed}>
          <Callout.Icon>
            <ExclamationTriangleIcon />
          </Callout.Icon>
          <Callout.Text role="alert">{result.message}</Callout.Text>
          <Button
            size="2"
            variant="soft"
            color={theme.statusColors.failed}
            onClick={history.retry}
          >
            Try again
          </Button>
        </Callout.Root>
      )}
      {result.kind === 'ready' &&
        (pageItems.length === 0 ? (
          <Card size="2">
            <Text role="status" size="2" color="gray">
              {pageNumber === 1
                ? 'No imports yet.'
                : 'No imports on this page.'}
            </Text>
          </Card>
        ) : (
          <Table.Root variant="surface" size={{ initial: '1', sm: '2' }}>
            <TableCaption>Import history</TableCaption>
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>File</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Uploaded</Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {pageItems.map((entry) => (
                <Table.Row key={entry.id}>
                  <Table.RowHeaderCell>
                    <Link
                      asChild
                      weight="medium"
                      style={{ overflowWrap: 'anywhere' }}
                    >
                      <RouterLink to={`/imports/${entry.id}`}>
                        {entry.fileName}
                      </RouterLink>
                    </Link>
                  </Table.RowHeaderCell>
                  <Table.Cell>
                    <Flex direction="column" align="start" gap="1">
                      <ImportStatusBadge status={entry.status} />
                      {isActiveImport(entry) && entry.processedRecords > 0 && (
                        <Text size="1" color="gray">
                          {numbers.format(entry.processedRecords)} records
                          processed
                        </Text>
                      )}
                    </Flex>
                  </Table.Cell>
                  <Table.Cell>
                    <Text asChild size="2" color="gray" wrap="pretty">
                      <time dateTime={entry.uploadedAt}>
                        {formatImportDate(entry.uploadedAt)}
                      </time>
                    </Text>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        ))}
      <CursorPagination
        label="Import history pages"
        loading={result.kind === 'loading'}
        {...history}
      />
    </Flex>
  );
}

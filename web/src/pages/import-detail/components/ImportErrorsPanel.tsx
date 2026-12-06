import { DownloadIcon, ExclamationTriangleIcon } from '@radix-ui/react-icons';
import {
  Badge,
  Button,
  Callout,
  Card,
  Flex,
  Heading,
  Spinner,
  Table,
  Text,
} from '@radix-ui/themes';
import { CursorPagination } from '../../../components/CursorPagination';
import { TableCaption } from '../../../components/TableCaption';
import { theme } from '../../../theme';
import { importErrorReportUrl } from '../actions/import-detail-actions';
import { useImportErrors } from '../hooks/useImportErrors';

export function ImportErrorsPanel({
  id,
  errorCount,
  finished,
}: {
  id: string;
  errorCount: number;
  finished: boolean;
}) {
  const errors = useImportErrors(id, errorCount);
  const { result } = errors;

  return (
    <Flex direction="column" gap="3">
      <Flex align="center" justify="between" gap="2" wrap="wrap">
        <Heading as="h2" size="4">
          Row errors
        </Heading>
        {errorCount > 0 &&
          (finished ? (
            <Button asChild variant="soft">
              <a href={importErrorReportUrl(id)} download>
                <DownloadIcon aria-hidden="true" />
                Download error report
              </a>
            </Button>
          ) : (
            <Text size="2" color="gray">
              The CSV report will be available when the import finishes.
            </Text>
          ))}
      </Flex>
      {result.kind === 'loading' && (
        <Card size="2">
          <Flex role="status" align="center" gap="2">
            <Spinner size="2" />
            <Text size="2">Loading row errors…</Text>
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
            onClick={errors.retry}
          >
            Reload row errors
          </Button>
        </Callout.Root>
      )}
      {result.kind === 'ready' &&
        (result.page.items.length === 0 ? (
          <Card size="2">
            <Text role="status" size="2" color="gray">
              {finished
                ? 'No row errors.'
                : 'No row errors have been recorded yet.'}
            </Text>
          </Card>
        ) : (
          <Table.Root variant="surface" size={{ initial: '1', sm: '2' }}>
            <TableCaption>Row errors</TableCaption>
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Source line</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Record</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Category</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Reasons</Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {result.page.items.map((entry) => (
                <Table.Row key={entry.recordNumber}>
                  <Table.RowHeaderCell>{entry.lineNumber}</Table.RowHeaderCell>
                  <Table.Cell>{entry.recordNumber}</Table.Cell>
                  <Table.Cell>
                    <Badge color={theme.rowErrorColors[entry.category]}>
                      {entry.category === 'duplicate' ? 'Duplicate' : 'Invalid'}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell>
                    <Flex direction="column" gap="1">
                      {entry.reasons.map(({ code, message }) => (
                        <Text key={code} size="2" wrap="pretty">
                          {message}
                        </Text>
                      ))}
                    </Flex>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        ))}
      <CursorPagination
        label="Row error pages"
        loading={result.kind === 'loading'}
        {...errors}
      />
    </Flex>
  );
}

import { ArrowLeftIcon, ExclamationTriangleIcon } from '@radix-ui/react-icons';
import {
  Button,
  Callout,
  Card,
  Flex,
  Heading,
  Link,
  Spinner,
  Text,
} from '@radix-ui/themes';
import { Link as RouterLink, useParams } from 'react-router';
import { importIdSchema } from '../../../../src/imports/imports.contract';
import { isActiveImport } from '../../lib/import-summary';
import { theme } from '../../theme';
import { ImportErrorsPanel } from './components/ImportErrorsPanel';
import { ImportOverview } from './components/ImportOverview';
import { useImportDetail } from './hooks/useImportDetail';

export function ImportDetailPage() {
  const { id } = useParams<'id'>();
  const parsed = importIdSchema.safeParse(id?.toLowerCase());

  return (
    <Flex direction="column" gap="5">
      <Flex direction="column" align="start" gap="3">
        <Link asChild size="2">
          <RouterLink to="/">
            <Flex as="span" align="center" gap="2">
              <ArrowLeftIcon aria-hidden="true" />
              Back to imports
            </Flex>
          </RouterLink>
        </Link>
        <Heading as="h1" size={{ initial: '7', sm: '8' }} weight="bold">
          Import details
        </Heading>
      </Flex>
      {parsed.success ? (
        <ImportDetail key={parsed.data} id={parsed.data} />
      ) : (
        <Callout.Root color={theme.statusColors.failed}>
          <Callout.Icon>
            <ExclamationTriangleIcon />
          </Callout.Icon>
          <Callout.Text role="alert">
            The import ID must be a valid UUID.
          </Callout.Text>
        </Callout.Root>
      )}
    </Flex>
  );
}

function ImportDetail({ id }: { id: string }) {
  const { summary, result, retry } = useImportDetail(id);

  return (
    <>
      {!summary && result.kind === 'loading' && (
        <Card size="2">
          <Flex role="status" align="center" gap="2">
            <Spinner size="2" />
            <Text size="2">Loading import summary…</Text>
          </Flex>
        </Card>
      )}
      {result.kind === 'failed' && (
        <Callout.Root color={theme.statusColors.failed}>
          <Callout.Icon>
            <ExclamationTriangleIcon />
          </Callout.Icon>
          <Callout.Text role="alert">
            {result.message}
            {result.retrying &&
              ' The summary will be requested again automatically.'}
          </Callout.Text>
          {!result.retrying && (
            <Button
              size="2"
              variant="soft"
              color={theme.statusColors.failed}
              onClick={retry}
            >
              Reload summary
            </Button>
          )}
        </Callout.Root>
      )}
      {summary && (
        <>
          <ImportOverview summary={summary} />
          <ImportErrorsPanel
            id={id}
            errorCount={summary.invalidRecords + summary.duplicateRecords}
            finished={!isActiveImport(summary)}
          />
        </>
      )}
    </>
  );
}

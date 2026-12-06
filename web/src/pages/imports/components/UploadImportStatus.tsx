import { Callout, Flex, Link, Text } from '@radix-ui/themes';
import { Link as RouterLink } from 'react-router';
import { ImportStatusBadge } from '../../../components/ImportStatusBadge';
import { useImportSummary } from '../../../stores/imports.store';
import { theme } from '../../../theme';

const numbers = new Intl.NumberFormat('en-US');

export function UploadImportStatus({ importId }: { importId: string }) {
  const summary = useImportSummary(importId);
  const status = summary?.status ?? 'pending';

  return (
    <Callout.Root color={theme.statusColors[status]}>
      <Flex direction="column" align="start" gap="2">
        <Flex role="status" align="center" gap="2" wrap="wrap">
          <Text>Upload accepted.</Text>
          <ImportStatusBadge status={status} />
        </Flex>
        {summary && (
          <Text size="2">
            {numbers.format(summary.processedRecords)} records processed
          </Text>
        )}
        <Link
          color={theme.statusColors[status]}
          weight="medium"
          underline="always"
          asChild
        >
          <RouterLink to={`/imports/${importId}`}>
            Open import details
          </RouterLink>
        </Link>
      </Flex>
    </Callout.Root>
  );
}

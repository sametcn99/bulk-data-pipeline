import { Badge } from '@radix-ui/themes';
import type { ImportSummary } from '../../../src/imports/imports.contract';
import { theme } from '../theme';

const statusLabels: Record<ImportSummary['status'], string> = {
  pending: 'Pending',
  processing: 'Processing',
  completed: 'Completed',
  partially_completed: 'Partially completed',
  failed: 'Failed',
};

export function ImportStatusBadge({ status }: Pick<ImportSummary, 'status'>) {
  return (
    <Badge color={theme.statusColors[status]}>{statusLabels[status]}</Badge>
  );
}

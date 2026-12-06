import type { BadgeProps, ThemeProps } from '@radix-ui/themes';
import type {
  ImportRowError,
  ImportSummary,
} from '../../src/imports/imports.contract';

export const theme = {
  root: {
    appearance: 'dark',
    accentColor: 'teal',
    grayColor: 'slate',
    panelBackground: 'solid',
    radius: 'medium',
    scaling: '100%',
  } satisfies ThemeProps,
  statusColors: {
    pending: 'gray',
    processing: 'cyan',
    completed: 'green',
    partially_completed: 'amber',
    failed: 'red',
  } satisfies Record<ImportSummary['status'], NonNullable<BadgeProps['color']>>,
  rowErrorColors: {
    invalid: 'red',
    duplicate: 'amber',
  } satisfies Record<
    ImportRowError['category'],
    NonNullable<BadgeProps['color']>
  >,
} as const;

import { FilePlusIcon } from '@radix-ui/react-icons';
import { Box, Button, Flex, Text } from '@radix-ui/themes';
import { useRef } from 'react';

interface FilePickerProps {
  file: File | null;
  onFileChange: (file: File) => void;
  disabled?: boolean;
}

/** Opens the browser's file picker from an accessible Radix button. */
export function FilePicker({ file, onFileChange, disabled }: FilePickerProps) {
  const input = useRef<HTMLInputElement>(null);

  return (
    <Flex align="center" gap="3" wrap="wrap" minWidth="0">
      <input
        type="file"
        ref={input}
        accept=".csv,text/csv"
        aria-label="CSV file"
        hidden
        disabled={disabled}
        onChange={(event) => {
          const selected = event.currentTarget.files?.[0];
          if (selected) onFileChange(selected);
          event.currentTarget.value = '';
        }}
      />
      <Button
        type="button"
        variant="soft"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <FilePlusIcon aria-hidden="true" />
        Choose CSV
      </Button>
      <Box minWidth="0">
        <Text
          size="2"
          color={file ? undefined : 'gray'}
          wrap="pretty"
          aria-live="polite"
          style={{ overflowWrap: 'anywhere' }}
        >
          {file?.name ?? 'No file selected.'}
        </Text>
      </Box>
    </Flex>
  );
}

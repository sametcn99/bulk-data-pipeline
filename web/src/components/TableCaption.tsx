import { Box } from '@radix-ui/themes';

/** Gives the Radix table an accessible name. */
export function TableCaption({ children }: { children: string }) {
  return (
    <Box
      asChild
      position="absolute"
      width="1px"
      height="1px"
      overflow="hidden"
      style={{ clipPath: 'inset(50%)' }}
    >
      <caption>{children}</caption>
    </Box>
  );
}

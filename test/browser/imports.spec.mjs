import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { parse } from 'csv-parse/sync';

function samplePath(name) {
  return fileURLToPath(new URL(`../../samples/${name}`, import.meta.url));
}

function waitForUpload(page) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/imports' &&
      response.request().method() === 'POST',
  );
}

function uploadButton(page) {
  return page.getByRole('button', { name: 'Upload', exact: true });
}

function historyRow(page, fileName) {
  return page
    .getByRole('table', { name: 'Import history' })
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: fileName, exact: true }) });
}

test('tracks a mixed CSV import and downloads its error report', async ({
  page,
}) => {
  await page.goto('/');
  const fileName = 'customers-10000.csv';
  await page.locator('input[type=file]').setInputFiles(samplePath(fileName));
  const network = await page.context().newCDPSession(page);
  const workerId = process.env.BROWSER_TEST_WORKER_ID;
  if (!workerId) throw new Error('Test worker container ID is missing.');
  execFileSync('docker', ['pause', workerId]);
  try {
    await network.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: 256 * 1024,
    });
    const upload = waitForUpload(page);
    await uploadButton(page).click();
    const progress = page.getByRole('progressbar', {
      name: 'File upload progress',
    });
    await expect(progress).toHaveAttribute('aria-valuenow', /^[1-9]\d?$/);
    const accepted = await upload;
    expect(accepted.status()).toBe(202);

    await expect(historyRow(page, fileName).getByText('Pending')).toBeVisible();
    const { id } = await accepted.json();
    const detail = await page.context().newPage();
    try {
      await detail.goto(`/imports/${id}`);
      await expect(
        detail.getByRole('heading', { name: 'Row errors' }),
      ).toBeVisible();
      await expect(
        detail.getByRole('link', { name: 'Download error report' }),
      ).toHaveCount(0);
    } finally {
      await detail.close();
    }
  } finally {
    execFileSync('docker', ['unpause', workerId]);
    await network.detach();
  }

  await expect(
    page.getByRole('status').getByText('Partially completed', { exact: true }),
  ).toBeVisible();
  await expect(
    historyRow(page, fileName).getByText('Partially completed', {
      exact: true,
    }),
  ).toBeVisible();
  const summaryUrl = '**/api/imports/*';
  await page.route(summaryUrl, async (route) => {
    const response = await route.fetch();
    const summary = await response.json();
    await route.fulfill({
      response,
      json: { ...summary, status: 'processing', finishedAt: null },
    });
  });
  await page.getByRole('link', { name: 'Open import details' }).click();

  await expect(page.getByRole('heading', { name: fileName })).toBeVisible();
  await expect(page.getByText('Processing', { exact: true })).toBeVisible();
  const reportLink = page.getByRole('link', {
    name: 'Download error report',
  });
  await expect(reportLink).toHaveCount(0);
  await page.unroute(summaryUrl);
  await expect(
    page.getByText('Partially completed', { exact: true }),
  ).toBeVisible();
  const counters = page.locator('dl').filter({
    has: page.getByText('Processed', { exact: true }),
  });
  await expect(counters.getByRole('definition')).toHaveText([
    '10,000',
    '9,800',
    '100',
    '100',
  ]);

  const table = page.getByRole('table', { name: 'Row errors' });
  const rowNumbers = table.getByRole('rowheader');
  const pagination = page.getByRole('navigation', {
    name: 'Row error pages',
  });
  await expect(pagination.getByText('Page 1')).toBeVisible();
  await expect(rowNumbers).toHaveCount(20);
  const firstRow = await rowNumbers.first().textContent();
  await pagination.getByRole('button', { name: 'Next' }).click();
  await expect(pagination.getByText('Page 2')).toBeVisible();
  await expect(rowNumbers).toHaveCount(20);
  await expect(rowNumbers.first()).not.toHaveText(firstRow ?? '');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    reportLink.click(),
  ]);
  const csv = await readFile(await download.path(), 'utf8');
  const errors = parse(csv, { columns: true });
  expect(errors).toHaveLength(200);
  expect(errors.filter((row) => row.category === 'invalid')).toHaveLength(100);
  expect(errors.filter((row) => row.category === 'duplicate')).toHaveLength(
    100,
  );
});

test('shows a successful import and two error states', async ({ page }) => {
  await page.goto('/');
  const filePicker = page.locator('input[type=file]');

  for (const [sample, status, label] of [
    ['customers-10000-clean.csv', 202, 'Completed'],
    ['invalid/invalid-rows.csv', 202, 'Failed'],
    ['invalid/missing-header.csv', 422, null],
  ]) {
    await filePicker.setInputFiles(samplePath(sample));
    const [upload] = await Promise.all([
      waitForUpload(page),
      uploadButton(page).click(),
    ]);
    expect(upload.status()).toBe(status);
    if (label) {
      await expect(
        page.getByRole('status').getByText(label, { exact: true }),
      ).toBeVisible();
      await page.getByRole('link', { name: 'Open import details' }).click();
      if (label === 'Completed') {
        await expect(page.getByText('No row errors.')).toBeVisible();
        await expect(
          page.getByRole('link', { name: 'Download error report' }),
        ).toHaveCount(0);
      } else {
        await expect(
          page.getByText('No customer records could be imported.'),
        ).toBeVisible();
        await expect(
          page.getByText('Saved to the database before the import stopped'),
        ).toHaveCount(0);
      }
      await page.getByRole('link', { name: 'Back to imports' }).click();
    } else {
      await expect(page.getByRole('alert')).toHaveText(
        'The CSV must contain each of the eight expected headers exactly once.',
      );
    }
  }
});

test('shows how many customer records were saved before an import failed', async ({
  page,
}) => {
  const header =
    'Customer ID,First Name,Last Name,National ID,Email,Phone,Birth Date,Created Date';
  const records = Array.from(
    { length: 1_000 },
    (_, index) =>
      `INTERRUPTION-${index + 1},Sample,Customer,${81000000001 + index},sample@example.test,+12025550123,1990-01-01,2025-01-01`,
  );
  const longRecord = records[0].replace('Sample', 'X'.repeat(15_000));
  const csv = [
    header,
    ...records,
    ...Array(8).fill(longRecord),
    '"unterminated',
  ];

  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({
    name: 'after-batch-error.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv.join('\n')),
  });
  const [upload] = await Promise.all([
    waitForUpload(page),
    uploadButton(page).click(),
  ]);
  expect(upload.status()).toBe(202);
  const { id } = await upload.json();
  await page.goto(`/imports/${id}`);

  await expect(page.getByText('Failed', { exact: true })).toBeVisible();
  await expect(page.getByText('The CSV syntax is invalid.')).toBeVisible();
  await expect(
    page.getByText('Saved to the database before the import stopped'),
  ).toHaveText(
    '1,000 customer records were saved before the import stopped and were preserved.',
  );
});

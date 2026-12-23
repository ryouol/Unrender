import { test, expect } from '@playwright/test';

test('a saved example started during login survives a delayed initial refresh', async ({ page, request }) => {
  const email = `early-sample-${Date.now()}@example.test`;
  const password = 'Disposable browser acceptance password';
  expect((await request.post('/api/auth/register', { data: { email, password } })).status()).toBe(201);
  await page.goto('/login');
  let releaseProjects;
  const projectsGate = new Promise((resolve) => { releaseProjects = resolve; });
  await page.route('**/api/projects', async (route) => {
    await projectsGate;
    await route.continue();
  });
  let releaseUpload;
  const uploadGate = new Promise((resolve) => { releaseUpload = resolve; });
  await page.route('**/api/uploads/demo', async (route) => {
    await uploadGate;
    await route.continue();
  });
  const writes = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && ['/api/uploads/demo', '/api/jobs'].includes(new URL(request.url()).pathname)) writes.push(request);
  });
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'My charts', exact: true })).toBeVisible();
  await expect(page.locator('#login-form')).toHaveAttribute('aria-busy', 'true');
  const uploadStarted = page.waitForRequest('**/api/uploads/demo');
  await page.getByRole('button', { name: 'Use the saved example' }).click();
  await uploadStarted;
  releaseProjects();
  await expect(page.locator('#login-form')).not.toHaveAttribute('aria-busy', 'true');
  releaseUpload();
  await expect(page.getByRole('heading', { name: 'Review data', exact: true })).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: 'Row 1 value', exact: true })).toHaveValue('9.2');
  expect(writes.map((request) => new URL(request.url()).pathname)).toEqual(['/api/uploads/demo', '/api/jobs']);
  await page.getByRole('button', { name: 'Save & approve', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download workbook', exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/\.xlsx$/);
  expect(writes).toHaveLength(2);
});

for (const refresh of ['account', 'list']) {
  test(`saved example opens despite a failed ${refresh} refresh`, async ({ page, request }) => {
    const email = `sample-${refresh}-${Date.now()}@example.test`;
    const password = 'Disposable browser acceptance password';
    expect((await request.post('/api/auth/register', { data: { email, password } })).status()).toBe(201);
    await page.goto('/login');
    await page.getByRole('textbox', { name: 'Email', exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'My charts', exact: true })).toBeVisible();
    await expect(page.locator('#login-form')).not.toHaveAttribute('aria-busy', 'true');
    const writes = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && ['/api/uploads/demo', '/api/jobs'].includes(new URL(request.url()).pathname)) writes.push(request);
    });
    const route = refresh === 'account' ? '**/api/me' : '**/api/library?*';
    await page.route(route, (request) => request.fulfill({
      status: 503, contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'unavailable', message: 'Refresh unavailable' } }),
    }));
    await page.getByRole('button', { name: 'Use the saved example' }).click();
    await expect(page.getByRole('heading', { name: 'Review data', exact: true })).toBeVisible();
    await expect(page.getByRole('spinbutton', { name: 'Row 1 value', exact: true })).toHaveValue('9.2');
    await expect(page.locator('#toast')).toContainText('workspace details could not refresh');
    expect(writes.map((request) => new URL(request.url()).pathname)).toEqual(['/api/uploads/demo', '/api/jobs']);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save & approve', exact: true }).click();
    await page.getByRole('button', { name: 'Download workbook', exact: true }).click();
    expect((await download).suggestedFilename()).toMatch(/\.xlsx$/);
    expect(writes).toHaveLength(2);
  });
}

for (const refresh of ['account', 'list']) {
  test(`confirmed approval enables downloads despite a failed ${refresh} refresh`, async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: 'Open reference example' }).click();
    await expect(page.getByRole('heading', { name: 'Review data', exact: true })).toBeVisible();
    const writes = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && /\/api\/jobs\/[^/]+\/approve$/.test(new URL(request.url()).pathname)) writes.push(request);
    });
    const route = refresh === 'account' ? '**/api/me' : '**/api/library?*';
    await page.route(route, (request) => request.fulfill({
      status: 503, contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'unavailable', message: 'Refresh unavailable' } }),
    }));
    await page.getByRole('button', { name: 'Save & approve', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Approved data', exact: true })).toBeVisible();
    await expect(page.locator('#editor-change-note')).toHaveText('');
    await expect(page.locator('#result-form')).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('#toast')).toContainText('Result approved');
    await expect(page.locator('#toast')).toContainText('workspace details could not refresh');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download workbook', exact: true }).click();
    expect((await download).suggestedFilename()).toMatch(/\.xlsx$/);
    expect(writes).toHaveLength(1);
    const jobId = new URL(writes[0].url()).pathname.split('/')[3];
    const saved = await page.request.get(`/api/jobs/${jobId}`);
    expect(saved.ok()).toBe(true);
    expect((await saved.json()).status).toBe('approved');
    await page.unroute(route);
    await page.reload();
    expect(writes).toHaveLength(1);
  });
}

test('confirmed version restore replaces approved data despite a failed chart-list refresh', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Open reference example' }).click();
  const first = page.getByRole('spinbutton', { name: 'Row 1 value', exact: true });
  await expect(first).toHaveValue('9.2');
  await first.fill('12.5');
  await page.getByRole('button', { name: 'Save & approve', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Approved data', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show versions', exact: true }).click();
  const writes = [];
  page.on('request', (request) => {
    if (['PATCH', 'POST'].includes(request.method())
      && /\/api\/jobs\/[^/]+\/(restore|result|approve)$/.test(new URL(request.url()).pathname)) writes.push(request);
  });
  await page.route('**/api/library?*', (route) => route.fulfill({
    status: 503, contentType: 'application/json',
    body: JSON.stringify({ error: { code: 'unavailable', message: 'Chart list unavailable' } }),
  }));
  await page.getByRole('button', { name: 'Restore as new correction', exact: true }).last().click();
  await expect(first).toHaveValue('9.2');
  await expect(page.getByRole('heading', { name: 'Review data', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download workbook', exact: true })).toBeHidden();
  await expect(page.locator('#editor-change-note')).toHaveText('');
  await expect(page.locator('#result-form')).not.toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('#toast')).toContainText('restored as a new correction');
  await expect(page.locator('#toast')).toContainText('chart list could not refresh');
  expect(writes).toHaveLength(1);
  expect(writes[0].method()).toBe('POST');
  expect(new URL(writes[0].url()).pathname).toMatch(/\/restore$/);
  const jobId = new URL(writes[0].url()).pathname.split('/')[3];
  const response = await page.request.get(`/api/jobs/${jobId}`);
  expect(response.ok()).toBe(true);
  const restored = await response.json();
  expect(restored.status).toBe('review');
  expect(restored.result.series[0].points[0].y).toBe(9.2);
  await page.unroute('**/api/library?*');
  page.on('dialog', (dialog) => { throw new Error(`Unexpected discard prompt: ${dialog.message()}`); });
  await page.getByRole('button', { name: 'Back to My charts', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'My charts', exact: true })).toBeVisible();
  expect(writes).toHaveLength(1);
});

for (const approve of [false, true]) {
  test(`confirmed ${approve ? 'save and approval' : 'save'} survives a failed chart-list refresh`, async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: 'Open reference example' }).click();
    await expect(page.getByRole('heading', { name: 'Review data', exact: true })).toBeVisible();
    const first = page.getByRole('spinbutton', { name: 'Row 1 value', exact: true });
    await first.fill('12.5');
    const mutations = [];
    page.on('request', (request) => {
      if (['PATCH', 'POST'].includes(request.method())
        && /\/api\/jobs\/[^/]+\/(result|approve)$/.test(new URL(request.url()).pathname)) {
        mutations.push(request);
      }
    });
    await page.route('**/api/library?*', (route) => route.fulfill({
      status: 503, contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'unavailable', message: 'Chart list unavailable' } }),
    }));
    await page.getByRole('button', { name: approve ? 'Save & approve' : 'Save corrections', exact: true }).click();
    await expect(page.locator('#editor-change-note')).toHaveText('');
    await expect(first).toHaveValue('12.5');
    await expect(page.locator('#toast')).toContainText(approve ? 'Corrections saved and result approved' : 'Corrections saved');
    await expect(page.locator('#toast')).toContainText('chart list could not refresh');
    await expect(page.locator('#result-form')).not.toHaveAttribute('aria-busy', 'true');
    expect(mutations.map((request) => request.method())).toEqual(approve ? ['PATCH', 'POST'] : ['PATCH']);
    const jobId = new URL(mutations[0].url()).pathname.split('/')[3];
    const saved = await page.request.get(`/api/jobs/${jobId}`);
    expect(saved.ok()).toBe(true);
    const payload = await saved.json();
    expect(payload.status).toBe(approve ? 'approved' : 'review');
    expect(payload.result.series[0].points[0].y).toBe(12.5);
    if (approve) {
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Download workbook', exact: true }).click();
      expect((await download).suggestedFilename()).toMatch(/\.xlsx$/);
    }
    await page.unroute('**/api/library?*');
    page.on('dialog', (dialog) => { throw new Error(`Unexpected discard prompt: ${dialog.message()}`); });
    await page.getByRole('button', { name: 'Back to My charts', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'My charts', exact: true })).toBeVisible();
    expect(mutations.map((request) => request.method())).toEqual(approve ? ['PATCH', 'POST'] : ['PATCH']);
  });
}

test('undo restores approved downloads without creating a correction and keeps redo', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Open reference example' }).click();
  await expect(page.getByRole('heading', { name: 'Review data', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save & approve', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Approved data', exact: true })).toBeVisible();
  const savedMeta = await page.locator('#job-meta').textContent();
  const first = page.getByRole('spinbutton', { name: 'Row 1 value', exact: true });
  const mutations = [];
  page.on('request', (request) => {
    if (['PATCH', 'POST'].includes(request.method())
      && /\/api\/jobs\/[^/]+\/(result|approve)$/.test(new URL(request.url()).pathname)) {
      mutations.push(request);
    }
  });

  await first.fill('9.3');
  await expect(page.locator('#editor-change-note')).toHaveText('Unsaved changes');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(first).toHaveValue('9.2');
  await expect(page.locator('#editor-change-note')).toHaveText('');
  await expect(page.getByRole('heading', { name: 'Approved data', exact: true })).toBeVisible();
  await expect(page.locator('#job-meta')).toHaveText(savedMeta);
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeEnabled();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download workbook', exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/\.xlsx$/);
  expect(mutations).toHaveLength(0);

  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(first).toHaveValue('9.3');
  await expect(page.locator('#editor-change-note')).toHaveText('Unsaved changes');
  await expect(page.getByRole('button', { name: 'Save & approve', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download workbook', exact: true })).toBeHidden();
  expect(mutations).toHaveLength(0);
});

test('incomplete row prevents saving and approval until its value is corrected', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Open reference example' }).click();
  await expect(page.getByRole('heading', { name: 'Review data', exact: true })).toBeVisible({ timeout: 15000 });
  const first = page.getByRole('spinbutton', { name: 'Row 1 value', exact: true });
  await expect(first).toHaveValue('9.2');
  const originalRowCount = await page.locator('#result-table tbody tr').count();
  const mutations = [];
  page.on('request', (request) => {
    if (['PATCH', 'POST'].includes(request.method())
      && /\/api\/jobs\/[^/]+\/(result|approve)$/.test(new URL(request.url()).pathname)) {
      mutations.push(request);
    }
  });

  await first.fill('');
  await page.getByRole('button', { name: 'Save corrections', exact: true }).click();
  await expect(page.locator('#editor-change-note')).toHaveText('Row 1: Enter a finite numeric value, or remove this row.');
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute('aria-invalid', 'true');
  await expect(first).toHaveAttribute('aria-describedby', 'editor-change-note');
  await expect(page.locator('#result-table tbody tr')).toHaveCount(originalRowCount);
  expect(mutations).toHaveLength(0);

  await page.getByRole('button', { name: 'Save & approve', exact: true }).click();
  await expect(first).toBeFocused();
  await expect(first).toHaveValue('');
  await expect(page.getByRole('heading', { name: 'Review data', exact: true })).toBeVisible();
  expect(mutations).toHaveLength(0);

  await first.fill('0');
  await expect(page.locator('#editor-change-note')).toHaveText('Unsaved changes');
  await expect(first).not.toHaveAttribute('aria-invalid', 'true');
  await page.getByRole('button', { name: 'Save & approve', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Approved data', exact: true })).toBeVisible();
  await expect(first).toHaveValue('0');
  await expect(page.locator('#result-table tbody tr')).toHaveCount(originalRowCount);
  expect(mutations.map((request) => request.method())).toEqual(['PATCH', 'POST']);
  expect(mutations[0].postDataJSON().result.series[0].points[0].y).toBe(0);
});

test('reference correction, undo, paste, approval, export and version comparison', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Open reference example' }).click();
  await expect(page.getByRole('heading', { name: 'Review data', exact: true })).toBeVisible();
  const first = page.getByRole('spinbutton', { name: 'Row 1 value', exact: true });
  await expect(first).toHaveValue('9.2');
  await first.fill('9.3');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(first).toHaveValue('9.2');
  await page.getByLabel('Row 1 category', { exact: true }).focus();
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(first).toHaveValue('9.3');
  await page.getByText('Paste a table from a spreadsheet', { exact: true }).click();
  await page.getByLabel('Tab-separated rows').fill('Alpha\t12.5\nBeta\t-3');
  await page.getByRole('button', { name: 'Replace table with pasted rows' }).click();
  await expect(page.getByLabel('Row 1 category', { exact: true })).toHaveValue('Alpha');
  await page.getByRole('button', { name: 'Reverse rows within each series' }).click();
  await expect(page.getByLabel('Row 1 category', { exact: true })).toHaveValue('Beta');
  await page.getByRole('button', { name: 'Save & approve', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Approved data', exact: true })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Download workbook/ }).click();
  expect((await download).suggestedFilename()).toMatch(/\.xlsx$/);
  await page.getByRole('button', { name: 'Show versions' }).click();
  await page.getByRole('button', { name: 'Compare with current' }).last().click();
  await expect(page.locator('#version-comparison')).toContainText('changed rows');
  await page.getByRole('combobox', { name: 'Appearance' }).selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('customer library organization and empty search keep filters reachable', async ({ page, request }) => {
  const email = `browser-${Date.now()}@example.test`;
  const password = 'Disposable browser acceptance password';
  const registration = await request.post('/api/auth/register', { data: { email, password } });
  expect(registration.status()).toBe(201);
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'My charts', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Use the saved example' }).click();
  await expect(page.getByRole('heading', { name: 'Review data', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back to My charts' }).click();
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Acceptance project');
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.getByRole('searchbox', { name: 'Find a chart' }).fill('nothing matches this');
  await expect(page.getByText('No charts match. Try another search or filter.')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Filter by project' })).toBeVisible();
});

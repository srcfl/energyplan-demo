import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function ready(page: Page) {
  await expect(page.locator('main')).toHaveAttribute('data-ready', 'true', { timeout: 20000 });
  await expect.poll(async () => Number(await page.locator('main').getAttribute('data-plan-count')), { timeout: 20000 }).toBeGreaterThan(0);
  await expect(page.locator('.error-banner')).toHaveCount(0);
}
async function pause(page: Page) { const b = page.getByRole('button', { name: 'Pausa simuleringen', exact: true }); if (await b.count()) await b.click(); }
async function runExport(page: Page) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exportera körning som JSON' }).click();
  return JSON.parse(await readFile((await (await download).path())!, 'utf8'));
}
test('production build runs original WASM, then handles clouds, P1 loss and recovery', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto('/'); await ready(page); await pause(page);
  const start = await runExport(page);
  expect(start.solver.status).toMatch(/optimal|feasible|gap_satisfied/);
  expect(start.plan.actions.length).toBeGreaterThanOrEqual(96);
  await page.getByRole('button', { name: 'Ett moln drar in −82 % sol' }).click();
  await page.locator('#speed').selectOption('600');
  await page.getByRole('button', { name: 'Spela simuleringen', exact: true }).click();
  await expect.poll(async () => Number(await page.locator('main').getAttribute('data-plan-count')), { timeout: 15000 }).toBeGreaterThan(1);
  await page.getByRole('button', { name: 'Tappa P1-signalen Pröva skyddet' }).click();
  await expect(page.locator('.control-loop')).toContainText('STYRNING STOPPAD');
  await pause(page);
  const stopped = await runExport(page);
  expect(stopped.currentFlow.batteryTarget).toBe(0); expect(stopped.currentFlow.evTarget).toBe(0);
  expect(stopped.meterAge).toBeGreaterThan(10);
  await page.getByRole('button', { name: 'Återställ P1 Pröva skyddet' }).click();
  await page.getByRole('button', { name: 'Spela simuleringen', exact: true }).click();
  await expect(page.locator('.control-loop')).toContainText('ÅTERKOPPLAD STYRNING');
  await expect(page.locator('.error-banner')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a full autumn day meets the EV target and conserves energy at every recorded step', async ({ page }) => {
  test.setTimeout(240000);
  await page.goto('/'); await ready(page);
  // Exercise the supported 5 s resolution across the full day. The cloud/P1
  // and overload tests use the default 1 s loop. This also bounds software-GL CI.
  await page.getByRole('button', { name: 'System & data' }).click();
  await page.getByRole('combobox', { name: 'Styrsteg', exact: true }).selectOption('5');
  await page.getByRole('button', { name: 'Tillämpa & starta ny körning' }).click();
  await ready(page);
  await page.locator('#speed').selectOption('3600');
  await expect(page.getByRole('button', { name: 'Spela simuleringen', exact: true })).toBeVisible({ timeout: 220000 });
  const run = await runExport(page);
  expect(run.endedAt - run.startedAt).toBe(86400000);
  expect(run.config.resolutionS).toBe(5);
  expect(run.finalState.evWh).toBeGreaterThanOrEqual(run.config.evWh * run.config.evTargetSoc - 100);
  expect(run.history.length).toBeGreaterThan(1400);
  for (const row of run.history) {
    expect(Math.abs(row.grid - (row.load + row.battery + row.ev - row.pv))).toBeLessThan(0.001);
    expect(row.soc).toBeGreaterThanOrEqual(0.1 - 1e-6); expect(row.soc).toBeLessThanOrEqual(0.95 + 1e-6);
    expect(row.pv - row.battery).toBeLessThanOrEqual(run.config.inverterW + 0.001);
  }
  expect(run.events.some((e: any) => e.title === 'Planen kunde inte användas')).toBe(false);
  expect(run.events.find((e: any) => e.title === 'Bilen åker')?.detail).toContain('Laddmålet nått');
});

test('all seasons, weather modes, settings and keyboard controls work on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/'); await ready(page); await pause(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const season of ['Vinter', 'Vår', 'Sommar', 'Höst']) {
    await page.getByRole('button', { name: season, exact: true }).click(); await ready(page);
    await expect(page.locator('.error-banner')).toHaveCount(0);
  }
  await page.locator('.weather-chip').click(); await page.getByRole('button', { name: 'Regn', exact: true }).click();
  await expect(page.locator('.weather-chip')).toContainText('Regn');
  await page.getByRole('button', { name: 'System & data' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Zooma in', exact: true }).focus(); await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Återställ kameran', exact: true }).click();
  await expect(page.locator('.scene-error')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('missing WASM is visible and recoverable instead of pretending the planner runs', async ({ page }) => {
  await page.route('**/*.wasm', route => route.fulfill({ status: 503, body: 'Unavailable' }));
  await page.goto('/');
  await expect(page.locator('.error-banner')).toContainText('WebAssembly download failed', { timeout: 20000 });
  await page.unroute('**/*.wasm');
  await page.getByRole('button', { name: 'Starta om', exact: true }).click();
  await ready(page);
});

async function slider(page: Page, name: string, value: number) {
  await page.getByRole('slider', { name, exact: true }).evaluate((input, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(value));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

test('cutaway, appliance load, occupancy and hardware controls change the actual model', async ({ page }) => {
  await page.goto('/'); await ready(page); await pause(page);
  await page.getByRole('button', { name: 'Visa energiflöden Öppna huset' }).click();
  await expect(page.locator('.scene-host')).toHaveAttribute('data-energy-view', 'true');
  await expect(page.getByRole('region', { name: 'Förbrukning inne i huset' })).toBeVisible();
  await page.getByRole('button', { name: 'Slå på AC', exact: true }).click();
  await page.getByRole('button', { name: 'Slå på Bastu', exact: true }).click();
  await page.locator('#speed').selectOption('60'); await page.getByRole('button', { name: 'Spela simuleringen', exact: true }).click();
  await expect(page.locator('#load-sauna strong')).toContainText('6,00'); await pause(page);
  const run = await runExport(page);
  expect(run.householdLoads.ac).toBe(1500); expect(run.householdLoads.sauna).toBe(6000);
  expect(Object.values(run.householdLoads).reduce((a: number, b: any) => a + b, 0)).toBeCloseTo(run.currentFlow.load, 5);
  await slider(page, 'Solpaneler', 12); await ready(page);
  await expect(page.locator('.scene-host')).toHaveAttribute('data-panel-count', '12');
  await slider(page, 'Batteriets storlek', 20); await ready(page);
  await expect(page.locator('.scene-host')).toHaveAttribute('data-battery-kwh', '20');
  const changed = await runExport(page); expect(changed.config.pvW).toBe(4500); expect(changed.config.batteryWh).toBe(20000);
  await page.getByRole('button', { name: 'Hemma', exact: true }).click();
  expect((await runExport(page)).occupancy.atHome).toBe(false);
  await expect(page.locator('.scene-error')).toHaveCount(0);
});

test('unmanaged night charging can blow the simulated fuse and can be recovered', async ({ page }) => {
  await page.goto('/'); await ready(page); await pause(page);
  await page.locator('#control-policy').selectOption('unmanaged');
  await page.locator('#start-time').focus(); await page.keyboard.press('Home');
  await page.getByRole('button', { name: 'Ny körning', exact: true }).click(); await ready(page);
  await page.getByRole('button', { name: 'På med ugn, bastu, AC & bil' }).click();
  await page.locator('#speed').selectOption('60'); await page.getByRole('button', { name: 'Spela simuleringen', exact: true }).click();
  await expect(page.locator('main')).toHaveAttribute('data-fuse-tripped', 'true', { timeout: 15000 });
  await pause(page); const run = await runExport(page);
  expect(run.currentFlow.grid).toBe(0); expect(run.currentFlow.ev).toBe(0); expect(run.currentFlow.pv).toBe(0);
  expect(run.fuse.peakA).toBeGreaterThan(run.config.fuseA);
  await page.locator('#control-policy').selectOption('sourceful');
  await page.getByRole('button', { name: 'Återställ säkringen', exact: true }).click();
  await expect(page.locator('main')).toHaveAttribute('data-fuse-tripped', 'false');
});

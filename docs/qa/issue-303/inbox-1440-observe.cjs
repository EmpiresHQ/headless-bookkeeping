// Narrow follow-up: only 1440px Inbox detail -> Back. Existing backend/fixtures.
const { chromium } = require('../../../.qa-tools/node_modules/playwright');
const fs = require('node:fs');
(async () => {
  const result = {
    started: new Date().toISOString(),
    node: process.version,
    viewport: { width: 1440, height: 900 },
    synthetic: true,
    rows: [],
  };
  const browser = await chromium.launch({ headless: true });
  result.browser = browser.version();
  try {
    const page = await browser.newPage({ viewport: result.viewport });
    page.setDefaultTimeout(20000);
    await page.addInitScript(() => {
      localStorage.setItem('bk_api_token', 'synthetic-303-local-only');
      const snapshot = (e) =>
        e?.matches('[data-position-row]')
          ? {
              href: e.getAttribute('href'),
              top: e.getBoundingClientRect().top,
              height: e.getBoundingClientRect().height,
              scrollY,
            }
          : null;
      window.addEventListener(
        'click',
        (event) => {
          const e = event.target.closest?.('[data-position-row]');
          if (e) window.__qaClick = snapshot(e);
        },
        true,
      );
      const push = history.pushState.bind(history);
      history.pushState = (...args) => {
        window.__qaLeave = snapshot(document.activeElement);
        return push(...args);
      };
    });
    await page.goto('http://127.0.0.1:5303/inbox');
    await page.waitForFunction(
      () =>
        document.querySelectorAll('main a[data-position-row]').length === 1000,
    );
    await page.waitForLoadState('networkidle');
    for (const index of [5, 500, 990]) {
      // Trusted pointer intent disarms the previous return anchor before scrolling.
      // x=1360 is blank space outside the centered Inbox list, not a row/action.
      await page.mouse.click(1360, 100);
      const row = page.locator('main a[data-position-row]').nth(index - 1);
      await row.evaluate((e) =>
        e.scrollIntoView({ block: 'center', behavior: 'instant' }),
      );
      await page.evaluate(
        () =>
          new Promise((r) =>
            requestAnimationFrame(() => requestAnimationFrame(r)),
          ),
      );
      const href = await row.getAttribute('href');
      const observe = () =>
        page.evaluate((href) => {
          const e = document.querySelector(
            `main a[data-position-row][href="${href}"]`,
          );
          return {
            url: location.pathname + location.search,
            href,
            rowCount: document.querySelectorAll('main a[data-position-row]')
              .length,
            top: e?.getBoundingClientRect().top ?? null,
            height: e?.getBoundingClientRect().height ?? null,
            scrollY,
            focused: document.activeElement === e,
            activeHref: document.activeElement?.getAttribute('href'),
          };
        }, href);
      const before = await observe();
      const started = performance.now();
      await row.click();
      await page.waitForURL(/\/inbox\/(doc|approval)\/\d+/);
      await page.getByRole('button', { name: /Back/ }).waitFor();
      const openMs = Math.round(performance.now() - started);
      const captured = await page.evaluate(() => ({
        click: window.__qaClick,
        leave: window.__qaLeave,
      }));
      const backStart = performance.now();
      await page.goBack();
      await page.waitForFunction(
        () =>
          document.querySelectorAll('main a[data-position-row]').length ===
          1000,
      );
      const readyMs = Math.round(performance.now() - backStart);
      const samples = [{ elapsedMs: readyMs, ...(await observe()) }];
      for (const ms of [100, 400]) {
        await page.waitForTimeout(ms);
        samples.push({
          elapsedMs: Math.round(performance.now() - backStart),
          ...(await observe()),
        });
      }
      const final = samples.at(-1);
      result.rows.push({
        index,
        href,
        before,
        ...captured,
        openMs,
        readyMs,
        samples,
        deltaFromLeave: final.top - captured.leave.top,
        focused: final.focused,
      });
      await page.screenshot({
        path: __dirname + `/1440-inbox-return-${index}.png`,
      });
      await page.waitForLoadState('networkidle');
    }
  } catch (e) {
    result.error = e.stack;
    process.exitCode = 1;
  } finally {
    await browser.close();
    fs.writeFileSync(
      __dirname + '/inbox-1440-observation.json',
      JSON.stringify(result, null, 2) + '\n',
    );
    console.log(JSON.stringify(result, null, 2));
  }
})();

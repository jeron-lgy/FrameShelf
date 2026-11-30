const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ headless: true, channel: 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 480 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:4173');
    const primary = page.locator('#primary-save');
    async function ready() {
      await page.getByText('准备就绪', { exact: true }).waitFor();
    }
    async function select(mode) {
      await page.locator('#save-options').click();
      await page.locator('[data-save-mode="' + mode + '"]').click();
    }
    await ready();
    assert.equal(await primary.getAttribute('title'), '正常保存并复制 PNG');
    assert.equal(await page.getByRole('button', { name: /添加组合|记录第一个组合/ }).count(), 0);
    for (const width of [360, 920]) {
      await page.setViewportSize({ width, height: 480 });
      for (const tab of ['history', 'named']) {
        await page.locator('.tab[data-page=' + tab + ']').click();
        assert.ok(await page.locator('#' + tab).isVisible());
        for (const selector of ['.tab[data-page=workspace]', '#refresh-previews', '.tool-divider', '#export-top', '.export-bar', '#export-button']) {
          assert.equal(await page.locator(selector).isVisible(), false, selector);
        }
      }
    }
    await page.setViewportSize({ width: 360, height: 480 });
    const icons = new Set();
    for (const [mode, notice] of [['jpeg', 'JPG 快速保存'], ['perfect', '完美保存'], ['normal', '保存 PNG 并复制'], ['named', null]]) {
      if (mode === 'named') await page.locator('.tab[data-page=history]').click();
      await select(mode);
      const chosen = page.locator('[data-save-mode="' + mode + '"]');
      assert.equal(await primary.getAttribute('aria-label'), await chosen.getAttribute('title'));
      assert.equal(await chosen.getAttribute('aria-pressed'), 'true');
      const icon = await primary.locator('use').getAttribute('href');
      assert.equal(icon, await chosen.locator('use').getAttribute('href'));
      icons.add(icon);
      if (notice) assert.ok((await page.locator('#notice').innerText()).includes(notice));
      else assert.ok(await page.locator('#named').isVisible());

      await page.reload();
      await ready();
      assert.equal(await primary.locator('use').getAttribute('href'), icon);
      await page.locator('.tab[data-page=history]').click();
      await primary.click();
      if (notice) assert.ok((await page.locator('#notice').innerText()).includes(notice));
      else assert.ok(await page.locator('#named').isVisible());
    }
    assert.equal(icons.size, 4);
    await page.locator('#save-options').click();
    await page.locator('#queue-template').click();
    await page.locator('#dialog-content select').selectOption('PNG');
    await page.locator('#dialog-submit').click();
    await page.reload();
    await ready();
    assert.equal(await primary.locator('use').getAttribute('href'), '#i-tag');
    await page.evaluate(() => window.FrameShelfStorage.write('primary-save-mode', 'obsolete'));
    await page.reload();
    await ready();
    assert.equal(await primary.getAttribute('title'), '正常保存并复制 PNG');
    assert.deepEqual(errors, []);
    console.log('PASS four menu actions, primary replay, icons, reload, template isolation and fallback');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

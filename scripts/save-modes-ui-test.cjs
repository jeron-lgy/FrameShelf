const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ headless: true, channel: 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 480 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/js/bridge.js', async route => {
      const response = await route.fetch();
      await route.fulfill({response, body: await response.text() + `
        window.hostCalls = [];
        const originalCall = window.FrameShelfBridge.call;
        window.FrameShelfBridge.call = function(method, args) {
          window.hostCalls.push(method);
          return originalCall(method, args);
        };
      `});
    });
    await page.goto('http://127.0.0.1:4173');
    const primary = page.locator('#primary-save');
    async function ready() {
      await page.waitForFunction(() => document.querySelector('#status').textContent === '准备就绪');
    }
    await ready();
    assert.deepEqual([...new Set(await page.evaluate(() => window.hostCalls))], ['info']);
    await page.locator('#load-demo').click();
    await page.waitForFunction(() => document.querySelector('#record-count').textContent === '3');
    await page.reload();
    await ready();
    assert.equal(await page.locator('#record-count').textContent(), '3');
    for (const selector of ['#gallery', '#board-records', '#board-targets', '#history-list', '#fields-editor']) {
      assert.equal(await page.locator(selector + ' > *').count(), 0, selector);
    }
    await page.locator('[data-save-mode=named]').click();
    const preview = page.locator('.named-visual').first();
    const save = preview.locator('.named-save');
    await preview.hover();
    await save.click({ trial: true, timeout: 3000 });
    const bounds = await preview.boundingBox(), button = await save.boundingBox();
    assert.ok(button.y >= bounds.y && button.y + button.height <= bounds.y + bounds.height);
    assert.equal(await page.locator('.named-body .named-save').count(), 0);
    await page.mouse.move(0, 0);
    assert.equal(await save.evaluate(el => getComputedStyle(el).pointerEvents), 'none');
    await save.focus();
    assert.equal(await save.evaluate(el => getComputedStyle(el).pointerEvents), 'auto');
    await page.locator('#named-controls summary').click();
    await page.locator('#fields-editor .ordered-field').first().waitFor();
    for (const width of [300, 375, 440]) {
      await page.setViewportSize({ width, height: 480 });
      const compact = await page.locator('#named-controls .naming').evaluate(panel => {
        function sameRow(selector) {
          const boxes = Array.from(panel.querySelectorAll(selector), el => el.getBoundingClientRect());
          return boxes.every(box => box.width > 0 && box.top < boxes[0].bottom && box.bottom > boxes[0].top);
        }
        return panel.scrollWidth <= panel.clientWidth &&
          sameRow('#preset, #save-preset, #update-preset, #delete-preset') &&
          sameRow('.field-composer h2, #add-field') &&
          sameRow('.ordered-field:first-child input, .ordered-field:first-child button');
      });
      assert.ok(compact, 'Naming controls should fit at ' + width + 'px');
    }
    await page.locator('[data-save-mode=named]').click();
    assert.equal(await primary.getAttribute('title'), '正常保存并复制 PNG');
    assert.equal(await page.getByRole('button', { name: /添加组合|记录第一个组合/ }).count(), 0);
    for (const width of [360, 920]) {
      await page.setViewportSize({ width, height: 480 });
      const buttons = await page.locator('[data-save-mode], #queue-template').evaluateAll(nodes => nodes.map(node => {
        const {top, left, right, width} = node.getBoundingClientRect();
        return {top, left, right, width};
      }));
      assert.equal(buttons.length, 6);
      assert.ok(buttons.every(b => b.width > 0 && b.left >= 0 && b.right <= width && b.top === buttons[0].top));
      for (const tab of ['history', 'named']) {
        await page.locator(tab === 'named' ? '[data-save-mode=named]' : '.tab[data-page=history]').click();
        assert.ok(await page.locator('#' + tab).isVisible());
        for (const selector of ['.tab[data-page=workspace]', '#refresh-previews', '.tool-divider', '#export-top', '.export-bar', '#export-button']) {
          assert.equal(await page.locator(selector).isVisible(), false, selector);
        }
      }
    }
    await page.setViewportSize({ width: 360, height: 480 });
    await page.locator('[data-save-mode=named]').click();
    assert.equal(await page.locator('#named').isVisible(), false);
    const icons = new Set();
    for (const [mode, notice] of [['png8', '保存 PNG 并复制'], ['jpeg', 'JPG 快速保存'], ['perfect', '完美保存'], ['normal', '保存 PNG 并复制'], ['named', null]]) {
      if (mode === 'named') await page.locator('.tab[data-page=history]').click();
      const chosen = page.locator('[data-save-mode="' + mode + '"]');
      await chosen.click();
      icons.add(await chosen.locator('use').getAttribute('href'));
      if (notice) assert.ok((await page.locator('#notice').innerText()).includes(notice));
      else assert.ok(await page.locator('#named').isVisible());

    }
    assert.equal(icons.size, 5);
    await page.locator('#queue-template').click();
    await page.locator('#dialog-content select').selectOption('PNG');
    assert.ok(await page.evaluate(() => window.hostCalls.includes('profiles')));
    await page.locator('#dialog-submit').click();
    await page.reload();
    await ready();
    assert.equal(await primary.locator('use').getAttribute('href'), '#i-save');
    assert.deepEqual(errors, []);
    console.log('PASS five toolbar actions, distinct icons, single-row layout and template settings');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

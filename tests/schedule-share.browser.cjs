const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.DAEPO_PLAYWRIGHT_MODULE || path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
const model = require('../src/builder-model.js');
const scheduler = require('../src/builder-scheduler.js');
const root = path.resolve(__dirname, '..');
const date = '2026-12-05';
const profiles = require('../data/players.json');
const ids = Object.keys(profiles);
const input = { date, membershipPeriod: 'mock', theme: 'club', players: ids, fixedPlayerIds: ids, profiles,
  quotas: Object.fromEntries(ids.map(id => [id, 4])), availability: Object.fromEntries(ids.map(id => [id, {from:0,to:6}])),
  lockedPairs: [], avoidConsecutiveRests: true, allowPartnerRepeats: false };
input.quotas = model.fillCourts(input).quotas;
const schedule = {...scheduler.generate(input), sourceDraftId: 'a'.repeat(20)};
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname === '/schedule/' ? '/schedule/index.html' : url.pathname;
    const filename = path.join(root, pathname);
    if (!filename.startsWith(root + path.sep)) throw Error('Unexpected path');
    let body = await fs.readFile(filename);
    if (pathname.endsWith('.html')) {
      const fixture = url.searchParams.get('missing') ? null : schedule;
      body = body.toString().replace('const liveData = ', `
        builderStore.read = async () => (${JSON.stringify(fixture)});
        builderStore.watch = async (_config, _date, next) => { window.changeSchedule = next; };
        startScores = () => {};
        const liveData = `);
    }
    res.setHeader('Content-Type', pathname.endsWith('.css') ? 'text/css' : 'text/html');
    res.end(body);
  } catch { res.writeHead(404).end(); }
});
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({headless: true, channel: 'chrome'});
    const context = await browser.newContext({viewport:{width:390,height:844},acceptDownloads:true});
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'canShare', {value: () => !window.disableShare});
      Object.defineProperty(navigator, 'share', {value: async ({files}) => {
        window.sent = files.map(f => ({name:f.name,type:f.type,size:f.size}));
        if (window.shareError) throw new DOMException('Test', window.shareError);
      }});
    });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const url = 'http://127.0.0.1:' + server.address().port + '/schedule/?date=' + date;
    await page.goto(url + '&player=' + encodeURIComponent(ids[0]));
    const open = page.getByRole('button',{name:'카톡으로 대진표 공유'});
    await open.click({ timeout: 5000 }).catch(async error => { throw Error(await page.locator('body').innerText() + '\n' + errors.join('\n'), {cause:error}); });
    const dialog = page.getByRole('dialog',{name:'확정 대진표 이미지'});
    const img = dialog.getByRole('img');
    await img.waitFor();
    await page.waitForFunction(() => document.querySelector('#schedule-share-dialog img').naturalWidth === 1080);
    assert.equal(await img.evaluate(el => el.naturalHeight), 1400);
    const share = dialog.getByRole('button',{name:'이미지 공유'});
    await share.click();
    const [file] = await page.evaluate(() => window.sent);
    assert.equal(file.name, '대포클럽-대진표-' + date + '.png');
    assert.equal(file.type, 'image/png');
    assert.ok(file.size > 1000);
    await page.evaluate(() => { window.shareError = 'AbortError'; });
    await share.click();
    assert.doesNotMatch(await dialog.getByRole('status').textContent(), /열지 못/);
    await page.evaluate(() => { window.shareError = 'NotAllowedError'; });
    await share.click();
    assert.match(await dialog.getByRole('status').textContent(), /저장해서 카카오톡/);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    await open.evaluate(el => { window.disableShare = true; el.focus(); });
    await open.click();
    const save = dialog.getByRole('link',{name:'이미지 저장'});
    await save.waitFor();
    assert.equal(await share.count(), 0);
    const [download] = await Promise.all([page.waitForEvent('download'), save.click()]);
    assert.equal(download.suggestedFilename(), file.name);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.evaluate(() => window.changeSchedule({sourceDraftId:'b'.repeat(20)}));
    await dialog.waitFor({state:'hidden'});
    await open.waitFor({state:'hidden'});
    await page.goto(url + '#share');
    await dialog.waitFor();
    await page.evaluate(() => window.changeSchedule(null));
    await dialog.waitFor({state:'hidden'});
    await open.waitFor({state:'hidden'});
    await page.goto(url + '&missing=1#share');
    await page.getByText('확정된 대진표가 없습니다.', {exact:false}).waitFor();
    await open.waitFor({state:'hidden'});
    assert.equal(await dialog.count(), 0);
    assert.deepEqual(errors, []);
    console.log('PASS confirmed-only PNG preview, share/cancel/failure, download, direct entry and stale schedule');
  } finally {
    await browser?.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

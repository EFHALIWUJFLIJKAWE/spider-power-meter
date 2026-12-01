const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.argv[2] || 'playwright');

async function main() {
  const root = path.resolve(__dirname, '..');
  const output = path.join(root, 'outputs/review-20260908');
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    for (const directory of ['frontend', 'pla/frontend']) {
      for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
        const page = await browser.newPage({ viewport });
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        // 只模拟 BLE API 合约，不代表测试了真实电台、传感器或手机微信。
        await page.addInitScript(() => {
          window.testReads = 0;
          const listeners = {};
          const device = { name: 'Spider TEST FIXTURE', addEventListener: (name, fn) => { listeners[name] = fn; } };
          const telemetry = {
            readValue: async () => {
              const value = new DataView(new ArrayBuffer(20));
              value.setUint16(0, ++window.testReads, true);
              value.setUint16(2, window.testFlags || 7, true);
              value.setInt16(4, 123, true);
              value.setUint16(6, 900, true);
              value.setInt16(8, 1300, true);
              value.setInt16(10, 250, true);
              value.setUint16(12, 3300, true);
              value.setUint8(18, 2);
              value.setUint8(19, 3);
              return value;
            }
          };
          const server = {
            getPrimaryService: async (uuid) => {
              if (String(uuid).startsWith('8f4d0001')) return {
                getCharacteristic: async (id) => {
                  if (String(id).startsWith('8f4d0002')) return telemetry;
                  throw new Error('Fixture: no optional command');
                }
              };
              throw new Error('Fixture: no optional service');
            }
          };
          device.gatt = {
            connected: false,
            connect: async () => { device.gatt.connected = true; return server; },
            disconnect: () => { device.gatt.connected = false; listeners.gattserverdisconnected?.({ target: device }); }
          };
          Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async () => device } });
        });
        await page.goto(pathToFileURL(path.join(root, directory, 'index.html')).href);
        assert.equal(await page.evaluate(() => typeof SpmBleReadLoop.start), 'function');
        await page.locator('#connectButton').click();
        await page.waitForFunction(() => window.testReads >= 3);
        assert.equal(await page.locator('#channelBalance').innerText(), '2/2');
        assert.equal(await page.locator('#packetLoss').innerText(), '--');
        assert.equal(await page.locator('#applyTrim').isDisabled(), true);
        assert.equal(await page.locator('#togglePrecision').isDisabled(), true);
        assert.equal(await page.locator('.check-row.done').count(), 0);
        await page.evaluate(() => { window.testFlags = 0x8007; });
        await page.waitForFunction(() => document.querySelector('#diagBadge').textContent === '待处理');
        await page.evaluate(() => { window.testFlags = 7; });
        await page.waitForFunction(() => document.querySelector('#diagBadge').textContent === '正常');
        const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
        assert.equal(horizontalOverflow, false, `${directory}: horizontal overflow`);
        await page.screenshot({ path: path.join(output, `${directory.replace('/', '-')}-${viewport.width}.png`), fullPage: true });
        await page.locator('#disconnectButton').click();
        const stoppedAt = await page.evaluate(() => window.testReads);
        await page.waitForTimeout(600);
        assert.equal(await page.evaluate(() => window.testReads), stoppedAt, 'Reads must stop on disconnect');
        assert.deepEqual(errors, []);
        console.log(`PASS ${directory} ${viewport.width}: mock BLE refresh, disconnect, no page errors/overflow`);
        await page.close();
      }
    }
  } finally { await browser.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.argv[2] || 'playwright');

async function main() {
  const root = path.resolve(__dirname, '..');
  const output = path.join(root, 'outputs/firmware-0.3.7/frontend');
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
          window.testWrites = [];
          const payload = (bytes) => new DataView(Uint8Array.from(bytes).buffer);
          const listeners = {};
          const eventSource = (extra = {}) => {
            const handlers = {};
            return {
              addEventListener: (name, fn) => { handlers[name] = fn; },
              removeEventListener: (name, fn) => { if (handlers[name] === fn) delete handlers[name]; },
              startNotifications: async () => {},
              emit(bytes) {
                this.value = payload(bytes);
                handlers.characteristicvaluechanged?.({ target: this });
              },
              ...extra
            };
          };
          const device = {
            name: 'Spider TEST FIXTURE',
            addEventListener: (name, fn) => { listeners[name] = fn; },
            removeEventListener: (name, fn) => { if (listeners[name] === fn) delete listeners[name]; }
          };
          const measurement = eventSource();
          const control = eventSource({ writeValueWithResponse: async (bytes) => window.testWrites.push(...bytes) });
          window.testCps = (bytes) => measurement.emit(bytes);
          window.testAck = (bytes) => control.emit(bytes);
          const telemetry = {
            readValue: async () => {
              const value = new DataView(new ArrayBuffer(20));
              value.setUint16(0, ++window.testReads, true);
              if (window.testShort) { window.testShort = false; return payload([0]); }
              value.setUint16(2, window.testFlags || 7, true);
              value.setInt16(4, window.testPower ?? 123, true);
              value.setUint16(6, 900, true);
              value.setInt16(8, 1300, true);
              value.setInt16(10, 250, true);
              value.setUint16(12, 3300, true);
              value.setUint8(18, 2);
              value.setUint8(19, 2);
              return value;
            }
          };
          const server = {
            getPrimaryService: async (uuid) => {
              if (uuid === 0x1818) return {
                getCharacteristic: async (id) => {
                  if (id === 0x2a63) return measurement;
                  if (id === 0x2a66) return control;
                  throw new Error('Fixture: no characteristic');
                }
              };
              if (!window.testCpsOnly && String(uuid).startsWith('8f4d0001')) return {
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
        await page.clock.install();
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
        await page.evaluate(() => { window.testFlags = 0x0407; window.testPower = 0; window.testShort = true; });
        await page.waitForFunction(() => document.querySelector('#powerValue').textContent === '--');
        assert.equal(await page.locator('#powerAvg').innerText(), '123');
        assert.equal(await page.locator('#cadenceValue').innerText(), '90');
        assert.equal(await page.locator('#malformedPackets').innerText(), '1');
        await page.evaluate(() => { window.testFlags = 7; });
        await page.waitForFunction(() => document.querySelector('#powerValue').textContent === '0');
        await page.locator('#zeroButton').click();
        await page.waitForFunction(() => window.testWrites.length === 1);
        assert.equal(await page.locator('#zeroButton').isDisabled(), true);
        await page.evaluate(() => window.testAck([0x20, 0x02, 1, 0xff, 0xff]));
        assert.equal(await page.locator('#zeroButton').isDisabled(), true);
        await page.evaluate(() => window.testAck([0x20, 0x0c, 1, 0xff, 0xff]));
        assert.equal(await page.locator('#ackState').innerText(), '零点校准已确认');
        const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
        assert.equal(horizontalOverflow, false, `${directory}: horizontal overflow`);
        await page.screenshot({ path: path.join(output, `${directory.replace('/', '-')}-${viewport.width}.png`), fullPage: true });
        await page.locator('#disconnectButton').click();
        const stoppedAt = await page.evaluate(() => window.testReads);
        await page.waitForTimeout(600);
        assert.equal(await page.evaluate(() => window.testReads), stoppedAt, 'Reads must stop on disconnect');
        await page.evaluate(() => { window.testCpsOnly = true; });
        await page.locator('#connectButton').click();
        await page.waitForFunction(() => !document.querySelector('#zeroButton').disabled);
        const crank1 = [0x20, 0, 123, 0, 0xff, 0xff, 0, 0xfc];
        const crank2 = [0x20, 0, 123, 0, 0, 0, 0, 0];
        await page.evaluate(([a, b]) => {
          window.testCps([0x20, 0, 123, 0]);
          window.testCps(a);
          window.testCps(b);
        }, [crank1, crank2]);
        assert.equal(await page.locator('#cadenceValue').innerText(), '60');
        assert.equal(await page.locator('#malformedPackets').innerText(), '1');
        await page.clock.runFor(2400);
        assert.equal(await page.locator('#cadenceValue').innerText(), '0');
        await page.locator('#zeroButton').click();
        await page.waitForFunction(() => window.testWrites.length === 2);
        await page.clock.fastForward(16100);
        assert.match(await page.locator('#ackState').innerText(), /结果未知/);
        assert.equal(await page.locator('#zeroButton').isDisabled(), true);
        assert.deepEqual(await page.evaluate(() => window.testWrites), [0x0c, 0x0c], 'Unknown result must not retry');
        assert.deepEqual(errors, []);
        console.log(`PASS ${directory} ${viewport.width}: invalid watts, short packets, crank wrap/stop, confirmed/unknown zero, disconnect, no overflow`);
        await page.close();
      }
    }
  } finally { await browser.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });

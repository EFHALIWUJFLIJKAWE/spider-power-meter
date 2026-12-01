/* 供 playwright-cli run-code 运行。仅模拟 GATT，不连接或控制真实硬件。 */
async (page) => {
  await page.addInitScript(() => {
    const devices = [0, 1].map(index => {
      const characteristic = new EventTarget();
      characteristic.startNotifications = async () => characteristic;
      const device = new EventTarget();
      device.id = `simulated-${index}`; device.name = `Simulated BLE ${index}`;
      device.gatt = {
        connected: false,
        connect: async () => { device.gatt.connected = true; return { getPrimaryService: async () => ({getCharacteristic: async () => characteristic}) }; },
        disconnect: () => { device.gatt.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')); },
      };
      device.send = power => {
        const view = new DataView(new ArrayBuffer(4)); view.setInt16(2, power, true);
        characteristic.value = view; characteristic.dispatchEvent(new Event('characteristicvaluechanged'));
      };
      return device;
    });
    let cursor = 0;
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: {requestDevice: async () => devices[cursor++]} });
    window.simulatedMeters = devices;
  });
  await page.reload();
  await page.getByRole('button', {name:'连接 A', exact:true}).click();
  await page.getByRole('button', {name:'连接 B', exact:true}).click();
  if (!(await page.locator('#status-a').textContent()).includes('蓝牙')) throw new Error('A did not connect');
  await page.getByRole('button', {name:'开始新记录', exact:true}).click();
  for (let i=0; i<7; i++) {
    await page.evaluate(i => {window.simulatedMeters[0].send(210 + i);window.simulatedMeters[1].send(200 + i);}, i);
    await page.waitForTimeout(500);
  }
  if (await page.locator('#bias').textContent() !== '10.0 W') throw new Error('live paired bias incorrect');
  await page.evaluate(() => window.simulatedMeters[0].gatt.disconnect());
  if (!(await page.locator('#session-status').textContent()).includes('记录已停止并保留')) throw new Error('disconnect did not stop recording');
  if (await page.locator('#bias').textContent() !== '10.0 W') throw new Error('disconnect lost records');
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', {name:'分析报告', exact:true}).click();
  await (await downloadEvent).saveAs('output/playwright/spider-analysis-mocked-ble.json');
  return {simulated:true, realBluetoothTested:false, pairedBias:'10.0 W', stoppedOnDisconnect:true, retained:true};
}

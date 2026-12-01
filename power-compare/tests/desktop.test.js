import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
const require=createRequire(import.meta.url);
const {resolveAsset,startServer}=require('../desktop/server.cjs');
const {BluetoothChooser}=require('../desktop/chooser.cjs');
test('桌面静态路径白名单拒绝目录穿越和未知诊断文件',()=>{
  const base=path.resolve('test-fixture');
  assert.ok(resolveAsset(base,'/assets/test.js'));
  assert.ok(resolveAsset(base,'/device/'));
  for(const url of ['/../package.json','/%2e%2e/package.json','/assets/..%5cmain.js','/device/secret.json','/bad%','/assets/test.cjs'])assert.equal(resolveAsset(base,url),null,url);
});
test('蓝牙选择必须显式选择已发现设备，不自动连接第一台',()=>{
  const chooser=new BluetoothChooser(), selected=[], updates=[];
  chooser.update([{deviceId:'a',deviceName:'A'}],id=>selected.push(id),data=>updates.push(data));
  assert.equal(selected.length,0);assert.equal(chooser.finish('foreign'),false);assert.equal(selected.length,0);
  assert.equal(chooser.finish('a'),true);assert.deepEqual(selected,['a']);assert.equal(updates.at(-1).open,false);
  assert.equal(chooser.finish('a'),false);
});
test('蓝牙列表更新与取消只调用一次最终回调',()=>{
  const chooser=new BluetoothChooser(), values=[];
  chooser.update([],id=>values.push(`old:${id}`),()=>{});
  chooser.update([{deviceId:'b',deviceName:'B'}],id=>values.push(`new:${id}`),()=>{});
  chooser.finish('');assert.deepEqual(values,['new:']);assert.equal(chooser.finish(''),false);
});
test('桌面服务实际返回安全头、诊断资源和拒绝非法方法',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'spider-compare-'));
  let local;
  try{
    await mkdir(path.join(root,'dist'));await mkdir(path.join(root,'diagnostics'));
    await writeFile(path.join(root,'dist','index.html'),'<title>Fixture</title>');
    await writeFile(path.join(root,'diagnostics','index.html'),'<title>Diagnostic</title>');
    local=await startServer(root);
    const response=await fetch(local.origin);assert.equal(response.status,200);assert.match(response.headers.get('content-security-policy'),/script-src 'self'/);
    assert.equal(await response.text(),'<title>Fixture</title>');
    assert.equal(await(await fetch(local.origin+'/device/')).text(),'<title>Diagnostic</title>');
    assert.equal((await fetch(local.origin+'/package.json')).status,404);
    assert.equal((await fetch(local.origin,{method:'POST',body:'x'})).status,405);
    // Node fetch 会替换 Host；用原生 HTTP 确认真正发出的恶意 Host 确实被拒绝。
    const badHost=await new Promise((resolve,reject)=>{http.get(local.origin,{headers:{host:'evil.test'}},response=>{response.resume();resolve(response.statusCode);}).on('error',reject);});
    assert.equal(badHost,403);
  }finally{
    if(local)await new Promise(resolve=>local.server.close(resolve));
    if(path.dirname(path.resolve(root))!==path.resolve(os.tmpdir()) || !path.basename(root).startsWith('spider-compare-'))throw new Error('Unsafe cleanup target');
    await rm(root,{recursive:true,force:true});
  }
});

const {app,BrowserWindow,session,ipcMain,dialog,Menu} = require('electron');
const path = require('node:path');
const {startServer} = require('./server.cjs');
const {BluetoothChooser} = require('./chooser.cjs');
let local, mainWindow;
const choosers = new Map();
const trusted = url => { try {return new URL(url).origin === local?.origin;} catch {return false;} };

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {const win=BrowserWindow.getAllWindows()[0];if(win){if(win.isMinimized())win.restore();win.focus();}});
  app.setAppUserModelId('com.spiderpowermeter.compare');
  app.whenReady().then(async () => {
    local = await startServer(app.getAppPath());
    const ses = session.fromPartition('persist:spider-compare');
    ses.setPermissionCheckHandler((contents, permission, origin) => Boolean(contents && trusted(contents.getURL()) && trusted(origin) && permission === 'bluetooth'));
    ses.setPermissionRequestHandler((contents, permission, callback) => callback(Boolean(contents && trusted(contents.getURL()) && permission === 'bluetooth')));
    // 桌面版只加载随包发布的页面。阻断网页发出的外网请求，避免诊断页依赖远程脚本。
    ses.webRequest.onBeforeRequest((details, callback) => callback({cancel:!(trusted(details.url) || details.url.startsWith(`blob:${local.origin}/`) || details.url.startsWith('data:'))}));
    ses.setBluetoothPairingHandler(async (details, callback) => {
      // 功率计通常无需 PIN。需要确认时必须由用户答复，未知配对方式明确拒绝。
      if (!trusted(details.frame?.url || local.origin) || !['confirm','confirmPin'].includes(details.pairingKind)) {callback({confirmed:false});return;}
      const result=await dialog.showMessageBox(BrowserWindow.getFocusedWindow(),{type:'question',title:'蓝牙配对确认',message:`是否与 ${details.deviceId} 配对？`,detail:details.pin?`请核对设备上的 PIN：${details.pin}`:'',buttons:['取消','确认配对'],defaultId:0,cancelId:0});
      callback({confirmed:result.response===1});
    });
    ses.on('will-download', (event,item,contents) => {
      if (!contents || !trusted(contents.getURL()) || !item.getURL().startsWith(`blob:${local.origin}/`)) {event.preventDefault();return;}
      item.setSaveDialogOptions({title:'保存功率计数据',defaultPath:path.join(app.getPath('documents'),path.basename(item.getFilename()))});
    });
    ipcMain.handle('spider:bluetooth-select', (event,id) => {
      if (!trusted(event.senderFrame?.url) || event.senderFrame !== event.sender.mainFrame || typeof id !== 'string') return false;
      return choosers.get(event.sender.id)?.finish(id) || false;
    });
    function createWindow(diagnostic=false) {
      const win = new BrowserWindow({width:diagnostic?1280:1480,height:diagnostic?900:940,minWidth:1060,minHeight:720,
        title:diagnostic?'Spider Power Meter · 设备诊断':'Spider Compare',icon:path.join(app.getAppPath(),'assets','icon.png'),backgroundColor:'#ffffff',show:false,autoHideMenuBar:true,
        webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true,session:ses}});
      const chooser = new BluetoothChooser(); choosers.set(win.webContents.id,chooser);
      win.webContents.on('select-bluetooth-device',(event,devices,callback)=>{
        event.preventDefault();
        if (!trusted(win.webContents.getURL())) {callback('');return;}
        chooser.update(devices,callback,data=>{if(!win.isDestroyed())win.webContents.send('spider:bluetooth-list',data);});
      });
      win.webContents.on('will-navigate',(event,url)=>{if(!trusted(url))event.preventDefault();});
      win.webContents.setWindowOpenHandler(({url})=>{
        if(trusted(url) && new URL(url).pathname==='/device/')createWindow(true);
        return {action:'deny'};
      });
      win.webContents.on('will-prevent-unload',event=>{
        const response=dialog.showMessageBoxSync(win,{type:'warning',title:'记录尚未保存',message:'离开将丢失当前未导出的记录，仍要关闭吗？',buttons:['保留窗口','放弃记录并关闭'],defaultId:0,cancelId:0});
        if(response===1)event.preventDefault();
      });
      const id=win.webContents.id;
      win.on('closed',()=>{chooser.finish('');choosers.delete(id);});
      win.once('ready-to-show',()=>win.show());
      win.loadURL(local.origin+(diagnostic?'/device/':'/'));
      return win;
    }
    Menu.setApplicationMenu(null);
    mainWindow=createWindow();
    // 仅开发验证进程可开放调试端口，发行版默认不启动任何调试监听。
    console.log(`[Spider Compare] ${local.origin} version=${app.getVersion()}`);
  }).catch(error=>{dialog.showErrorBox('Spider Compare 启动失败',String(error));app.quit();});
  app.on('window-all-closed',()=>app.quit());
  app.on('will-quit',()=>{for(const chooser of choosers.values())chooser.finish('');local?.server.close();});
}

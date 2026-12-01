/* 主对比页与原诊断页共用的桌面蓝牙选择器；网页版使用浏览器自己的选择框。 */
if (window.spiderDesktop) {
  let dialog=document.getElementById('bluetooth-dialog');
  if(!dialog) {
    dialog=document.createElement('dialog');dialog.id='bluetooth-dialog';
    const heading=document.createElement('h2');heading.textContent='选择功率计';
    const list=document.createElement('div');list.id='bluetooth-devices';
    const status=document.createElement('p');status.id='bluetooth-state';
    const cancel=document.createElement('button');cancel.id='bluetooth-cancel';cancel.textContent='取消';
    dialog.append(heading,list,status,cancel);document.body.append(dialog);
    const style=document.createElement('style');
    style.textContent='#bluetooth-dialog{width:min(440px,90vw);background:white;color:#314735;border:1px solid #dce6dc;border-radius:8px;padding:22px}#bluetooth-dialog::backdrop{background:#263d3444}#bluetooth-devices{display:flex;flex-direction:column;gap:10px;margin:20px 0}#bluetooth-devices button{padding:12px;text-align:left;background:#f5f8f4;border:1px solid #dce6dc;border-radius:5px;color:#314735;cursor:pointer}#bluetooth-state{font-size:12px;color:#81927f}';
    document.head.append(style);
  }
  const state=document.getElementById('bluetooth-state');
  const cancel=()=>window.spiderDesktop.chooseBluetooth('');
  document.getElementById('bluetooth-cancel').onclick=cancel;
  dialog.addEventListener('cancel',event=>{event.preventDefault();cancel();});
  window.spiderDesktop.onBluetoothList(data=>{
    if(!data.open){if(dialog.open)dialog.close();return;}
    const list=document.getElementById('bluetooth-devices');list.replaceChildren();
    for(const device of data.devices){
      const button=document.createElement('button');button.type='button';button.textContent=device.name;
      button.onclick=async()=>{if(!await window.spiderDesktop.chooseBluetooth(device.id))state.textContent='设备列表已变化，请重新选择';};
      list.append(button);
    }
    state.textContent=data.devices.length?'请选择要连接的功率计':'正在搜索附近的功率计…';
    if(!dialog.open)dialog.showModal();
  });
}

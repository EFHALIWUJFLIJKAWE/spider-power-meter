import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { buildAdcStage } from './build_adc_stage.mjs';
import { PW_PINS } from './ads1220_pw.mjs';
import { parse, print, q, value, child, children } from './kicad_sexpr.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.resolve(process.argv[2] || path.join(project, 'hardware/pcb/reva-20261111'));
const name = 'Spider_RevA_Ring_REVIEW';
const lib = path.join(out, 'SPM.pretty');
fs.mkdirSync(lib, {recursive:true});
const stockRoot = 'https://gitlab.com/kicad/libraries/kicad-footprints/-/raw/8.0.9/';
const n = (v) => String(Number(v.toFixed(6)));
const id = (key) => createHash('sha256').update(name + ':' + key).digest('hex')
  .slice(0,32).replace(/^(........)(....)(....)(....)/,'$1-$2-$3-$4-');
const T = (key, ...args) => [key,...args];
const XY = (key,x,y) => T(key,n(x),n(y));
const g = 'GND', v = 'VDD_3V0', va = 'VBAT_A';
const types = new Map(), parts = new Map();
function stock(key, category, part) {
  const source = stockRoot + category + '.pretty/' + part + '.kicad_mod';
  const file = path.join(lib, part+'.kicad_mod');
  if (!fs.existsSync(file)) {
    const data = execFileSync('curl.exe',['-fsSL','--retry','1','--max-time','20',source],{encoding:'utf8'});
    assert.equal(parse(data)[0],'footprint',source);
    fs.writeFileSync(file,data);
  }
  types.set(key,{name:part,source,fp:parse(fs.readFileSync(file,'utf8'))});
}
function land(pin,x,y,w,h,paste=true) {
  return T('pad',q(pin),'smd','roundrect',XY('at',x,y),XY('size',w,h),
    T('layers',q('F.Cu'),...(paste?[q('F.Paste')]:[]),q('F.Mask')),T('roundrect_rratio','0.12'));
}
function rect(x,y,w,h,layer) {
  return T('fp_rect',XY('start',x-w/2,y-h/2),XY('end',x+w/2,y+h/2),
    T('stroke',T('width','0.1'),T('type','solid')),T('fill','none'),T('layer',q(layer)));
}
function prop(key,text,x,y,layer,hide=false,size=.7) {
  return T('property',q(key),q(text),T('at',n(x),n(y),'0'),T('layer',q(layer)),
    ...(hide?[T('hide','yes')]:[]),T('effects',T('font',XY('size',size,size),T('thickness','0.12'))));
}
function custom(key,part,w,h,pads,source,extra=[]) {
  const fp=T('footprint',q(part),T('version','20240108'),T('generator',q('spm')),
    T('layer',q('F.Cu')),T('descr',q(source)),T('attr','smd'),
    prop('Reference','REF**',0,-h/2-.9,'F.SilkS'),prop('Value',part,0,0,'F.Fab',true),
    rect(0,0,w,h,'F.Fab'),...extra,...pads);
  fs.writeFileSync(path.join(lib,part+'.kicad_mod'),print(fp)+'\n');
  types.set(key,{name:part,source,fp});
}
stock('nrf','Package_DFN_QFN','Nordic_AQFN-73-1EP_7x7mm_P0.5mm');
stock('r','Resistor_SMD','R_0402_1005Metric');
stock('c','Capacitor_SMD','C_0402_1005Metric');
stock('c6','Capacitor_SMD','C_0603_1608Metric');
stock('l','Inductor_SMD','L_0402_1005Metric');
stock('l8','Inductor_SMD','L_0805_2012Metric');
stock('fb','Inductor_SMD','L_0603_1608Metric');
stock('sot23','Package_TO_SOT_SMD','SOT-23');
stock('sot235','Package_TO_SOT_SMD','SOT-23-5');
stock('sc70','Package_TO_SOT_SMD','SOT-363_SC-70-6');
stock('xtal','Crystal','Crystal_SMD_3225-4Pin_3.2x2.5mm');
stock('lf','Crystal','Crystal_SMD_3215-2Pin_3.2x1.5mm');
stock('led','LED_SMD','LED_0603_1608Metric');
stock('usb','Connector_USB','USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal');
stock('ufl','Connector_Coaxial','U.FL_Hirose_U.FL-R-SMT-1_Vertical');
const TI='https://www.ti.com/lit/ds/symlink/';
custom('adc','TI_PW0016A_ADS1220',4.4,5, PW_PINS.map(({number:i})=>land(i,
  i<=8?-2.9:2.9,i<=8?-2.275+(i-1)*.65:2.275-(i-9)*.65,1.5,.45)),TI+'ads1220.pdf',
  [rect(0,0,7.8,5.6,'F.CrtYd'),T('fp_line',XY('start',-1.9,-2.62),XY('end',1.9,-2.62),T('stroke',T('width','0.12'),T('type','solid')),T('layer',q('F.SilkS')))]);
function qfn(nside, radius, pitch, len, width) {
  return Array.from({length:nside*4},(_,i)=>{
    const z=(i%nside-(nside-1)/2)*pitch;
    return [
      ()=>land(i+1,-radius,z,len,width),
      ()=>land(i+1,z,radius,width,len),
      ()=>land(i+1,radius,-z,len,width),
      ()=>land(i+1,-z,-radius,width,len)
    ][Math.floor(i/nside)]();
  });
}
const paste=(x,y,w,h)=>T('pad',q(''),'smd','roundrect',XY('at',x,y),XY('size',w,h),T('layers',q('F.Paste')),T('roundrect_rratio','0.1'));
custom('charger','TI_RGT0016_3x3_EP1p68',3,3,[...qfn(4,1.4,.5,.6,.24),land(17,0,0,1.68,1.68,false),
  paste(0,0,1.55,1.55)],TI+'bq24074.pdf',[rect(0,0,3.9,3.9,'F.CrtYd')]);
custom('tmp','TI_DRV0006B_WSON6',2,2,[...Array.from({length:6},(_,i)=>land(i+1,i<3?-.975:.975,i<3?(i-1)*.65:(4-i)*.65,.45,.3)),
  land(7,0,0,1,1.6,false),paste(0,0,.88,1.39)],TI+'tmp117.pdf',[rect(0,0,2.9,2.6,'F.CrtYd')]);
custom('imu','TDK_MPU6050_QFN24_4x4',4,4,[...qfn(6,2,.5,.8,.35),land(25,0,0,2.7,2.6,false),
  ...[-.65,.65].flatMap(x=>[-.62,.62].map(y=>paste(x,y,1.07,1.04)))],
  'https://invensense.tdk.com/wp-content/uploads/2015/02/MPU-6000-Datasheet.pdf',[rect(0,0,5.3,5.3,'F.CrtYd')]);
custom('esdusb','TI_DRT_SOT9X3',1,.8,[land(1,-.35,.425,.3,.3),land(2,.35,.425,.3,.3),land(3,0,-.425,.3,.3)],TI+'tpd2eusb30.pdf');
custom('esd5','TI_DPY0002A_X1SON',1,.6,[land(1,-.35,0,.3,.5),land(2,.35,0,.3,.5)],TI+'tpd1e10b06.pdf');
custom('flex','SPM_Flex_Direct_10P_1mm',10,2.5,Array.from({length:10},(_,i)=>land(i+1,i-4.5,0,.65,1.75,false)),'RevA BOM direct-solder flex option; not Hirose socket');
custom('battery','SPM_Battery_Harness_3P_2mm',6,2.5,Array.from({length:3},(_,i)=>land(i+1,2*(i-1),0,1.35,2,false)),'Protected 1S LiPo with NTC: BAT+, GND, NTC');
custom('swd','SPM_SWD_5P_1p27',6.4,2,Array.from({length:5},(_,i)=>land(i+1,1.27*(i-2),0,.8,1.35,false)),'SWD probe landing, not a purchased connector');

function P(ref,key,val,x,y,angle,nets,group,notes='') {
  assert(!parts.has(ref),ref);
  const fp=types.get(key);
  assert(fp,key);
  const actual=new Set(children(fp.fp,'pad').map(p=>value(p[1])));
  for (const pad of Object.keys(nets)) assert(actual.has(pad),ref+' missing pad '+pad);
  parts.set(ref,{ref,key,fp,val,x,y,angle,nets,group,notes});
}
const RC=(ref,val,x,y,a,b,group,angle=0,key='r',notes='')=>P(ref,key,val,x,y,angle,{1:a,2:b},group,notes);
const analog='01 Bridge / ADC', radio='02 MCU / RF', power='03 USB / power', motion='04 Motion / temperature';
const adcStage=buildAdcStage();
for (const p of adcStage.components) P(p.ref,p.ref==='U2'?'adc':p.ref.startsWith('R')?'r':'c',
  p.ref==='U2'?'ADS1220IPWR':p.ref.startsWith('R')?'100R 0.1%':'1nF C0G',
  75+p.x,75-p.y,p.angle,p.nets,analog);
P('J1','flex','10P strain flex solder lands',42,61,0,{1:'BRIDGE_EXC+',2:g,3:'BR1_SIG_P',4:'BR1_SIG_N',5:'BR2_SIG_P',6:'BR2_SIG_N',7:'BRIDGE_EXC+',8:g,9:g,10:g},analog,'Direct-solder option in BOM; harness pinout must match.');
P('D1','sc70','TPD4E1U06DCKR',39,65,0,{1:'BR1_SIG_P',6:'BR1_SIG_N',3:'BR2_SIG_P',4:'BR2_SIG_N',2:g},analog);
P('D2','sc70','TPD4E1U06DCKR',44,65,0,{1:'BRIDGE_EXC+',2:g},analog);
P('Q1','sot23','DMP3098L-7',43,86,90,{1:'BRIDGE_GATE',2:va,3:'BRIDGE_EXC+'},analog);
RC('R1','1M',46,85,va,'BRIDGE_GATE',analog);
RC('R2','100R',46,87,'BRIDGE_GATE','BRIDGE_EN',analog);
RC('FB1','600R@100MHz',44,90,v,va,analog,0,'fb');
RC('C3','100n',45.5,73.1,va,g,analog,0,'c');
RC('C7','1u',47.5,72,va,g,analog,0,'c6');
RC('C9','4.7u',42,90,va,g,analog,0,'c6');
RC('R22','100k',36,71,'ADC_CS',va,analog);

const nrf={B1:v,W1:v,A22:v,AD14:v,AD23:v,Y2:v,B7:g,F23:g,EP:g,
  C1:'DEC1',A18:'DEC2',D23:'DEC3',B5:'DEC46',E24:'DEC46',N24:'DEC5',AC5:'DECUSB',
  H23:'RF_CHIP',B24:'XC1',A23:'XC2',D2:'XL1',F2:'XL2',AD2:'NRF_VBUS',AD4:'USB_DM',AD6:'USB_DP',
  AA24:'SWDCLK',AC24:'SWDIO',AC13:'RESET',AD18:'ADC_SCK',AD20:'ADC_DIN',AD22:'ADC_DOUT',
  T2:'ADC_CS',U24:'ADC_DRDY',AD8:'BRIDGE_EN',AD12:'I2C_SDA',A14:'I2C_SCL',A8:'BAT_SENSE',
  AC9:'CHARGE_EN1',AD10:'CHARGE_STATUS',AC11:'USB_POWER_GOOD',AC15:'IMU_INT1',M2:'DEBUG_LED',
  B3:'REG1_DCC'};
P('U1','nrf','nRF52840-QIAA-R',108.6,75,0,nrf,radio,'Nordic config. 3 normal voltage, USB; DCDC disabled by default.');
P('X1','xtal','ABM8-272-T3 32MHz',113,68.3,0,{1:'XC1',2:g,3:'XC2',4:g},radio);
P('X2','lf','ABS07-32.768KHZ-9-T',103.3,70.5,90,{1:'XL1',2:'XL2'},radio);
for(const row of [
  ['C10','6.8p tune',110.6,67.5,'XC1',0],['C11','6.8p tune',115.4,68.4,'XC2',90],
  ['C12','6.8p tune',101.8,69.7,'XL1',90],['C13','6.8p tune',102.1,72.7,'XL2',0],
  ['C14','100n',104.2,72.9,'DEC1',0],['C15','100n',106.7,69.5,v,90],
  ['C16','100n',110.1,69.8,v,90],['C17','100n',114.1,79.8,v,0],
  ['C18','100n',108.8,80.4,v,90],['C19','100p',114.3,71.0,'DEC3',90],
  ['C20','820p Fxx DNI',108.9,69.3,'DEC5',90],['C21','1u',104.8,67.8,v,90,'c6'],
  ['C22','1u',114.9,70.6,'DEC46',0,'c6'],['C23','4.7u',103.8,81.4,v,90,'c6'],
  ['C24','1u optional DNI',108,67.4,'DEC2',90,'c6'],['C31','4.7u',106.4,80.7,'DECUSB',90,'c6'],
  ['C32','4.7u',104.9,79.2,'NRF_VBUS',90,'c6']
]) RC(row[0],row[1],row[2],row[3],row[4],g,radio,row[5],row[6]||'c');
// Config. 3 does not populate the REG1 DC/DC network. Keep the two-part option explicit.
RC('L1','10u DNI',102.8,65,'REG1_DCC','REG1_L',radio,0,'l8');
RC('L2','15nH DNI',105.5,65,'REG1_L','DEC46',radio,0,'l');
RC('C36','0.8p tune',114.1,70.5,'RF_CHIP',g,radio,90,'c','BOM C_RF1');
RC('L3','4.7nH tune',114.5,76.7,'RF_CHIP','RF_ANT',radio,0,'l','BOM L_RF');
RC('C37','0.5p tune',114.5,78.4,'RF_ANT',g,radio,90,'c','BOM C_RF2');
P('J3','ufl','U.FL-R-SMT-1 external antenna',115.55,73.5,0,{1:'RF_ANT',2:g},radio,'Required in this RF test variant; no PCB antenna.');
P('J2','swd','SWD probe pads',108.2,86.4,0,{1:'SWDIO',2:'SWDCLK',3:'RESET',4:v,5:g},radio);
P('LED1','led','Green LED DNI',108.2,91.4,0,{1:g,2:'LED_A'},radio);
RC('R12','3.3k DNI',108.2,89.5,'DEBUG_LED','LED_A',radio);

const usb={A1:g,A12:g,B1:g,B12:g,A4:'VBUS_RAW',A9:'VBUS_RAW',B4:'VBUS_RAW',B9:'VBUS_RAW',
  A5:'USB_CC1',B5:'USB_CC2',A6:'USB_DP',B6:'USB_DP',A7:'USB_DM',B7:'USB_DM',S1:g};
P('J4','usb','GCT USB4105-GF-A',75,35.45,180,usb,power,'Top-mount USB-C; mechanical access to be checked.');
P('D3','esdusb','TPD2EUSB30ADRTR',75.5,41.3,180,{1:'USB_DP',2:'USB_DM',3:g},power);
P('D4','esd5','TPD1E10B06DPYR',79.2,37.65,0,{1:'VBUS_RAW',2:g},power);
RC('R13','5.1k',72.3,39.5,'USB_CC1',g,power,90);
RC('R14','5.1k',77.8,39.5,'USB_CC2',g,power,90);
RC('F1','0R link',81.2,38.3,'VBUS_RAW','VBUS_PROT',power,0,'fb','Link option is not a fuse.');
RC('R21','0R',84.2,38.1,'VBUS_PROT','NRF_VBUS',power);
P('U6','charger','BQ24074RGTR',81.6,42.8,0,
  {1:'BAT_NTC',2:'PACK_BAT',3:'PACK_BAT',4:g,5:g,6:'CHARGE_EN1',7:'USB_POWER_GOOD',8:g,
   9:'CHARGE_STATUS',10:'SYS_RAW',11:'SYS_RAW',12:'CHG_ILIM',13:'VBUS_PROT',14:'CHG_TMR',16:'CHG_ISET',17:g},power);
P('U7','sot235','TPS7A0230PDBVR',92.2,43.9,0,{1:'SYS_RAW',2:g,3:'SYS_RAW',5:v},power);
P('J5','battery','Protected LiPo + NTC harness',89.5,37.8,0,{1:'PACK_BAT',2:g,3:'BAT_NTC'},power,'Not a cell footprint. Confirm cell charge rating and NTC orientation.');
for(const [ref,val,x,y,a,b,angle] of [
  ['R15','8.87k',80,39.9,'CHG_ISET',g,90],['R16','46.4k',83.1,39.9,'CHG_TMR',g,90],
  ['R17','3.09k FIT',85,42.1,'CHG_ILIM',g,0],['R18','100k',80.6,46.6,'CHARGE_EN1',g,90],
  ['R19','100k',84.8,46.1,'CHARGE_STATUS',v,90],['R20','100k',82.3,46.6,'USB_POWER_GOOD',v,90],
  ['R10','2.2M',90.5,39.2,'PACK_BAT','BAT_SENSE',0],['R11','680k',93.5,39.7,'BAT_SENSE',g,0]
]) RC(ref,val,x,y,a,b,power,angle);
for(const [ref,val,x,y,a,angle,key] of [
  ['C25','100n',95.6,40.2,'BAT_SENSE',0,'c'],['C26','1u 10V',85.35,39.95,'VBUS_PROT',90,'c6'],
  ['C27','4.7u 10V',87.45,44.9,'SYS_RAW',0,'c6'],['C28','4.7u',77.6,43.3,'PACK_BAT',0,'c6'],
  ['C29','1u',90,43.7,'SYS_RAW',90,'c6'],['C30','4.7u',95,44.65,v,90,'c6']
]) RC(ref,val,x,y,a,g,power,angle,key);

P('U3','imu','MPU-6050',75,109.5,0,{1:g,8:v,9:g,10:'IMU_REGOUT',11:g,12:'IMU_INT1',13:v,
  18:g,20:'IMU_CPOUT',23:'I2C_SCL',24:'I2C_SDA'},motion,'EP copper isolated pending assembly review; Z normal to board.');
P('U4','tmp','TMP117AIDRVR',37.8,82.6,0,{1:'I2C_SCL',2:g,4:g,5:v,6:'I2C_SDA',7:g},motion);
RC('R3','4.7k',72.2,105.8,'I2C_SCL',v,motion,90);
RC('R4','4.7k',74.8,105.8,'I2C_SDA',v,motion,90);
RC('C4','100n',78.4,111.2,v,g,motion,90,'c');
RC('C5','100n',40,82.4,v,g,motion,90,'c');
RC('C8','1u',79.8,111.2,v,g,motion,90,'c6');
RC('C33','100n',74.8,113.4,'IMU_REGOUT',g,motion,90,'c');
RC('C34','2.2n',76.5,105.8,'IMU_CPOUT',g,motion,90,'c');
RC('C35','10n',72.2,113.4,v,g,motion,90,'c');

function localBox(p) {
  const fp=p.fp.fp;
  const drawing=fp.filter(x=>Array.isArray(x)&&/^fp_(line|rect)$/.test(x[0]));
  const court=drawing.filter(x=>value(child(x,'layer')?.[1])==='F.CrtYd');
  const body=drawing.filter(x=>value(child(x,'layer')?.[1])==='F.Fab');
  const pts=(court.length?court:body).flatMap(x=>['start','end'].map(k=>child(x,k)?.slice(1).map(Number)).filter(Boolean));
  if(!court.length) for(const pad of children(fp,'pad')) {
    const [,x,y]=child(pad,'at').map(Number), [,w,h]=child(pad,'size').map(Number);
    pts.push([x-w/2-.25,y-h/2-.25],[x+w/2+.25,y+h/2+.25]);
  }
  const a=p.angle*Math.PI/180, c=Math.cos(a), s=Math.sin(a);
  const rotated=pts.map(([x,y])=>[x*c+y*s,-x*s+y*c]);
  const bounds=[0,1].map(i=>[Math.min(...rotated.map(k=>k[i])),Math.max(...rotated.map(k=>k[i]))]);
  return bounds;
}
const occupied=[];
const anchors=new Set(['U1','U2','U3','U4','U6','U7','J1','J2','J3','J4','J5',
  'R6','R7','R8','R9','C1','C2']);
const offsets=[];
for(let i=-33;i<=33;i++)for(let j=-33;j<=33;j++)offsets.push([i*.15,j*.15]);
offsets.sort((a,b)=>Math.hypot(...a)-Math.hypot(...b));
const placement=[...parts.values()].sort((a,b)=>Number(anchors.has(b.ref))-Number(anchors.has(a.ref))||
  Number(b.ref.startsWith('X'))-Number(a.ref.startsWith('X')));
for(const p of placement) {
  const [[x0,x1],[y0,y1]]=localBox(p);
  const fits=(x,y)=>{
    if(occupied.some(b=>x+x0<b.x1+.05&&x+x1>b.x0-.05&&y+y0<b.y1+.05&&y+y1>b.y0-.05))return false;
    if(p.ref==='J4')return true; // Connector body may overhang; its copper is separately checked.
    const nearX=Math.max(x+x0,Math.min(75,x+x1)),nearY=Math.max(y+y0,Math.min(75,y+y1));
    if(Math.hypot(nearX-75,nearY-75)<27.35)return false;
    return [[x0,y0],[x0,y1],[x1,y0],[x1,y1]].every(([a,b])=>Math.hypot(x+a-75,y+b-75)<42.65);
  };
  if(!anchors.has(p.ref)) {
    const offset=offsets.find(([a,b])=>fits(p.x+a,p.y+b));
    if(!offset) throw new Error('No local courtyard clearance for '+p.ref);
    p.x=+(p.x+offset[0]).toFixed(4);p.y=+(p.y+offset[1]).toFixed(4);
  }
  occupied.push({x0:p.x+x0,x1:p.x+x1,y0:p.y+y0,y1:p.y+y1});
}

const allNets=[...new Set([...parts.values()].flatMap(p=>Object.values(p.nets)))].sort();
const ncName=(ref,pad)=>'unconnected-('+ref+'-Pad'+pad+')';
const physicalPins=(p)=>[...new Set(children(p.fp.fp,'pad').map(pad=>value(pad[1])).filter(Boolean))];
const ncNets=[...parts.values()].flatMap(p=>physicalPins(p).filter(pin=>!(pin in p.nets)).map(pin=>ncName(p.ref,pin)));
const codes=new Map([...allNets,...ncNets].map((net,i)=>[net,i+1]));
const netName=(net)=>net.startsWith('unconnected-')?net:'/'+net;
const nodes = [];
const holes = [];
const footprints = [...parts.values()].map(p=>{
  const a=p.angle*Math.PI/180, c=Math.cos(a), s=Math.sin(a);
  const fp=structuredClone(p.fp.fp);
  const excluded=new Set(['version','generator','generator_version','uuid','tstamp','at','path','property']);
  const body=fp.slice(2).filter(x=>!excluded.has(x[0]));
  // PCB instances use globally unique item UUIDs, even for repeated stock footprints.
  function scrub(item) {
    if (!Array.isArray(item)) return item;
    return item.filter(x=>!Array.isArray(x)||!['uuid','tstamp'].includes(x[0])).map(scrub);
  }
  const updated=body.map((original,i)=>{
    const item=scrub(original);
    if (item[0]==='pad') {
      const pad=value(item[1]), net=p.nets[pad], at=child(item,'at'), size=child(item,'size');
      const x=+at[1], y=+at[2], localAngle=+(at[3]||0), angle=localAngle+p.angle;
      at[3]=n(angle);
      if (pad) {
        const assigned=net||ncName(p.ref,pad);
        item.push(T('net',String(codes.get(assigned)),q(netName(assigned))));
      }
      if (item[2]==='np_thru_hole') holes.push({x:p.x+x*c+y*s,y:p.y-x*s+y*c,r:+size[1]/2});
      if(children(item,'layers')[0]?.some(l=>['"F.Cu"','"*.Cu"'].includes(l))) {
        const angleRad=angle*Math.PI/180;
        nodes.push({ref:p.ref,pad,net,kind:item[2],group:p.group,x:p.x+x*c+y*s,y:p.y-x*s+y*c,
          w:Math.abs(Math.cos(angleRad))*+size[1]+Math.abs(Math.sin(angleRad))*+size[2],
          h:Math.abs(Math.sin(angleRad))*+size[1]+Math.abs(Math.cos(angleRad))*+size[2]});
      }
    }
    if(item[0]==='attr'&&p.val.includes('DNI'))item.push('dnp');
    if (/^(pad|fp_)/.test(item[0])) item.push(T('uuid',q(id(p.ref+':item:'+i))));
    return item;
  });
  const refAt=child(children(fp,'property').find(x=>value(x[1])==='Reference')||[],'at')||['at','0','-1.1'];
  const refProperty=prop('Reference',p.ref,+refAt[1],+refAt[2],'F.Fab',false,.85);
  const valueProperty=prop('Value',p.val,0,0,'F.Fab',true);
  return T('footprint',q('SPM:'+p.fp.name),T('at',n(p.x),n(p.y),n(p.angle)),T('uuid',q(id(p.ref))),
    refProperty,valueProperty,prop('Datasheet',p.fp.source,0,0,'F.Fab',true),
    T('path',q('/'+id('schematic')+'/'+id('sch-'+p.ref))),...updated);
});

const routes=[];
function track(net, points, width=.15) {
  for(let i=1;i<points.length;i++) if (Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1])>1e-5)
    routes.push({net,a:points[i-1],b:points[i],width});
}
for(const r of adcStage.routes) track(r.net,r.points.map(([x,y])=>[75+x,75-y]));
const segmentGap=(p,a,b)=>{
  const dx=b[0]-a[0],dy=b[1]-a[1];
  const t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy || 1)));
  return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy);
};
function hitsBox(a,b,x,y,w,h) {
  let lo=0, hi=1;
  for(const [i,p,d] of [[0,x,w],[1,y,h]]) {
    const delta=b[i]-a[i];
    if(Math.abs(delta)<1e-9) { if(Math.abs(a[i]-p)>d/2) return false; }
    else { const t=(p-d/2-a[i])/delta,u=(p+d/2-a[i])/delta; lo=Math.max(lo,Math.min(t,u)); hi=Math.min(hi,Math.max(t,u)); }
  }
  return lo<=hi;
}
const side=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
function clear(a,b,net,width) {
  const gap=.15+width/2;
  if ([a,b].some(p=>Math.hypot(p[0]-75,p[1]-75)>42.5)||segmentGap([75,75],a,b)<27.5) return false;
  if(holes.some(h=>segmentGap([h.x,h.y],a,b)<h.r+.25+width/2))return false;
  if(nodes.some(p=>p.net!==net&&hitsBox(a,b,p.x,p.y,p.w+2*gap,p.h+2*gap))) return false;
  return !routes.some(r=>r.net!==net&&(
    Math.min(segmentGap(a,r.a,r.b),segmentGap(b,r.a,r.b),segmentGap(r.a,a,b),segmentGap(r.b,a,b))<gap+r.width/2 ||
    side(a,b,r.a)*side(a,b,r.b)<0&&side(r.a,r.b,a)*side(r.a,r.b,b)<0));
}
// Short local supply/decoupling links only. Critical USB/RF, QIAA escape and long inter-block nets
// stay unrouted for controlled stackup review instead of running a blind whole-board router.
const localNets=new Set(['DEC1','DEC2','DEC3','DEC5','DECUSB','DEC46','XC1','XC2','XL1','XL2',
  'NRF_VBUS','CHG_ISET','CHG_TMR','CHG_ILIM','SYS_RAW','PACK_BAT','BRIDGE_GATE','BAT_SENSE',
  'IMU_REGOUT','IMU_CPOUT','ADC_CS','VBAT_A','VDD_3V0','CHARGE_EN1','CHARGE_STATUS','USB_POWER_GOOD','LED_A',
  'BRIDGE_EXC+','BR1_SIG_P','BR1_SIG_N','BR2_SIG_P','BR2_SIG_N','USB_CC1','USB_CC2','VBUS_RAW','VBUS_PROT',
  'I2C_SDA','I2C_SCL','SWDIO','SWDCLK','RESET']);
const graph = new Map();
const root=(p)=>graph.has(p)?root(graph.get(p)):p;
const candidatePairs=nodes.flatMap((a,i)=>nodes.slice(i+1)
  .filter(b=>a.net===b.net&&a.ref!==b.ref&&localNets.has(a.net)&&a.group===b.group)
  .map(b=>({a,b,d:Math.hypot(b.x-a.x,b.y-a.y)}))).filter(x=>x.d<=5).sort((a,b)=>a.d-b.d);
for(const {a,b} of candidatePairs) {
  if(root(a)===root(b))continue;
  const p=[a.x,a.y],q0=[b.x,b.y];
  const d=Math.min(Math.abs(b.x-a.x),Math.abs(b.y-a.y)), sx=Math.sign(b.x-a.x), sy=Math.sign(b.y-a.y);
  const options=[[a.x+d*sx,a.y+d*sy],[b.x-d*sx,b.y-d*sy],[a.x,b.y],[b.x,a.y]];
  const width=['SYS_RAW','PACK_BAT','VBAT_A','VDD_3V0'].includes(a.net)?.24:.13;
  for(const m of options) if(clear(p,m,a.net,width)&&clear(m,q0,a.net,width)) {
    track(a.net,[p,m,q0],width); graph.set(root(a),root(b)); break;
  }
}
const vias=[];
for(const p of nodes.filter(p=>p.net===g&&p.kind==='smd')) {
  const from=[p.x,p.y];
  const candidate=[];
  for(const d of [.55,.75,.95,1.15,1.35,1.55,1.8,2.1,2.4,2.8])for(let i=0;i<8;i++) {
    const a=i*Math.PI/4;
    candidate.push([p.x+d*Math.cos(a),p.y+d*Math.sin(a)]);
  }
  for(const pt of candidate) {
    const rad=Math.hypot(pt[0]-75,pt[1]-75);
    if(rad<27.65||rad>42.35)continue;
    if(nodes.some(k=>Math.abs(k.x-pt[0])<k.w/2+.46&&Math.abs(k.y-pt[1])<k.h/2+.46))continue;
    if(holes.some(h=>Math.hypot(h.x-pt[0],h.y-pt[1])<h.r+.525))continue;
    if(vias.some(k=>Math.hypot(k[0]-pt[0],k[1]-pt[1])<.72))continue;
    if(routes.some(r=>r.net!==g&&segmentGap(pt,r.a,r.b)<.43+r.width/2))continue;
    if(!clear(from,pt,g,.18))continue;
    track(g,[from,pt],.18);
    vias.push(pt);
    break;
  }
}

const layerNames=[[0,'F.Cu','signal'],[1,'In1.Cu','power'],[2,'In2.Cu','signal'],[31,'B.Cu','signal'],
  [32,'B.Adhes','user'],[33,'F.Adhes','user'],[34,'B.Paste','user'],[35,'F.Paste','user'],
  [36,'B.SilkS','user'],[37,'F.SilkS','user'],[38,'B.Mask','user'],[39,'F.Mask','user'],
  [40,'Dwgs.User','user'],[44,'Edge.Cuts','user'],[46,'B.CrtYd','user'],[47,'F.CrtYd','user'],
  [48,'B.Fab','user'],[49,'F.Fab','user']];
const circle=(r)=>T('gr_circle',XY('center',75,75),XY('end',75+r,75),
  T('stroke',T('width','0.05'),T('type','solid')),T('fill','none'),T('layer',q('Edge.Cuts')));
const label=(text,x,y,layer,size=1)=>T('gr_text',q(text),T('at',n(x),n(y)),T('layer',q(layer)),
  T('effects',T('font',XY('size',size,size),T('thickness','0.15'))));
const copper=routes.map((r,i)=>T('segment',XY('start',...r.a),XY('end',...r.b),T('width',n(r.width)),
  T('layer',q('F.Cu')),T('net',String(codes.get(r.net))),T('uuid',q(id('track'+i)))));
const viaItems=vias.map((pt,i)=>T('via',XY('at',...pt),T('size','0.55'),T('drill','0.25'),T('layers',q('F.Cu'),q('B.Cu')),
  T('net',String(codes.get(g))),T('uuid',q(id('gvia'+i)))));
const zone=T('zone',T('net',String(codes.get(g))),T('net_name',q('/'+g)),T('layer',q('In1.Cu')),
  T('uuid',q(id('plane'))),T('hatch','edge','0.5'),T('connect_pads',T('clearance','0.2')),
  T('min_thickness','0.18'),T('filled_areas_thickness','no'),T('fill','yes',T('thermal_gap','0.25'),T('thermal_bridge_width','0.25')),
  T('polygon',T('pts',...[[31,31],[119,31],[119,119],[31,119]].map(([x,y])=>XY('xy',x,y)))));
const board=T('kicad_pcb',T('version','20240108'),T('generator',q('spm')),T('general',T('thickness','1.0')),
  T('paper',q('A4')),T('title_block',T('title',q('Spider Rev A - routing review, not for fabrication')),T('rev',q('A-draft'))),
  T('layers',...layerNames.map(([i,k,t])=>T(String(i),q(k),t))),T('setup',T('pad_to_mask_clearance','0')),
  T('net','0',q('')),...[...codes].map(([net,code])=>T('net',String(code),q(netName(net)))),
  circle(43),circle(27),...footprints,...copper,...viaItems,zone,
  label('SPIDER / REV A',75,116,'F.SilkS',1.15),label('NOT FOR FAB',55,104,'F.SilkS'),
  label('ANALOG',40,95,'F.SilkS'),label('RF / SWD',108,95.2,'F.SilkS'),
  label('USB / LiPo',60,42,'F.SilkS'),label('86 OD / 54 ID - MECHANICAL TBC',75,75,'Dwgs.User',1.2));
fs.writeFileSync(path.join(out,name+'.kicad_pcb'),'('+board[0]+'\n'+board.slice(1).map(print).join('\n')+'\n)\n');
// A one-sheet pin/net review schematic shares the same identifiers and pad assignments.
const effects=(size=1,hide=false)=>T('effects',T('font',XY('size',size,size)),...(hide?[T('hide','yes')]:[]));
const sprop=(key,val,x,y,hide=false)=>T('property',q(key),q(val),T('at',n(x),n(y),'0'),effects(1,hide));
const title=(text,x,y)=>T('text',q(text),T('at',n(x),n(y),'0'),effects(2));
const symdefs=[], symitems=[], wireLabels=[];
const grid=(x)=>Math.round(x/1.27)*1.27;
const headings=[
  ['BRIDGE & ADC',46,24],['MCU & RF',240,24],['USB & CHARGER',456,24],['MOTION & TEMPERATURE',651,24]
];
const groups=[analog,radio,power,motion];
for(let group=0;group<groups.length;group++) {
  const x0=headings[group][1];
  const list=[...parts.values()].filter(p=>p.group===groups[group]);
  const main=list.filter(p=>p.ref.startsWith('U')||p.ref.startsWith('J')||p.ref==='Q1')
    .sort((a,b)=>Number(b.ref.startsWith('U'))-Number(a.ref.startsWith('U')));
  const rest=list.filter(p=>!main.includes(p));
  let y=40;
  for(const [i,p] of [...main,...rest].entries()) {
    const visible=physicalPins(p);
    const split=Math.ceil(visible.length/2), rows=Math.max(1,split);
    const height=Math.max(5.08,rows*2.54), half=main.includes(p)?13.97:5.08;
    const x=grid(i<main.length?x0+34:x0+(i-main.length)%2*87+19);
    const yy=grid(i<main.length?y+height/2:y+Math.floor((i-main.length)/2)*15+6);
    const key='SPM_'+p.ref, libId='Spider:'+key;
    const pins=visible.map((pin,j)=>{
      const left=j<split, row=j%split, dy=height/2-(row+.5)*2.54;
      const px=(left?-1:1)*(half+2.54), net=p.nets[pin];
      const pinName=p.ref==='U2'?PW_PINS.find(k=>String(k.number)===pin)?.function:'~';
      return {pin,net,px,dy,left,pinName:pinName||'~'};
    });
    symdefs.push(T('symbol',q(libId),T('pin_names',T('offset','0.5')),T('in_bom','yes'),T('on_board','yes'),
      sprop('Reference',p.ref.replace(/\d.*$/,'')||p.ref,0,height/2+2.54),sprop('Value',p.val,0,-height/2-2.54),
      sprop('Footprint','SPM:'+p.fp.name,0,0,true),sprop('Datasheet',p.fp.source,0,0,true),
      T('symbol',q(key+'_0_1'),T('rectangle',XY('start',-half,height/2),XY('end',half,-height/2),
        T('stroke',T('width','0.18'),T('type','default')),T('fill',T('type','background')))),
      T('symbol',q(key+'_1_1'),...pins.map(k=>T('pin','passive','line',T('at',n(k.px),n(k.dy),k.left?'0':'180'),T('length','2.54'),
        T('name',q(k.pinName),effects(.85)),T('number',q(k.pin),effects(.85)))))));
    symitems.push(T('symbol',T('lib_id',q(libId)),T('at',n(x),n(yy),'0'),T('unit','1'),
      T('in_bom','yes'),T('on_board','yes'),T('dnp',p.val.includes('DNI')?'yes':'no'),
      T('uuid',q(id('sch-'+p.ref))),sprop('Reference',p.ref,x,yy-height/2-2.1),sprop('Value',p.val,x,yy+height/2+2.1),
      sprop('Footprint','SPM:'+p.fp.name,x,yy,true),sprop('Datasheet',p.fp.source,x,yy,true),
      ...pins.map(k=>T('pin',q(k.pin),T('uuid',q(id('pin-'+p.ref+'-'+k.pin))))),
      T('instances',T('project',q(name),T('path',q('/'+id('schematic')),T('reference',q(p.ref)),T('unit','1'))))));
    for(const k of pins) {
      const xx=x+k.px, ypin=yy-k.dy;
      if(!k.net) {
        wireLabels.push(T('no_connect',XY('at',xx,ypin),T('uuid',q(id('nc-'+p.ref+k.pin)))));
      } else {
        const end=xx+(k.left?-3.81:3.81);
        wireLabels.push(T('wire',T('pts',XY('xy',xx,ypin),XY('xy',end,ypin)),
          T('stroke',T('width','0'),T('type','default')),T('uuid',q(id('wire-'+p.ref+k.pin)))));
        wireLabels.push(T('label',q(k.net),T('at',n(end),n(ypin),k.left?'180':'0'),
          T('effects',T('font',XY('size',.86,.86)),T('justify','left','bottom')),
          T('uuid',q(id('label-'+p.ref+k.pin)))));
      }
    }
    if(i<main.length)y+=height+13;
  }
}
const sch=T('kicad_sch',T('version','20231120'),T('generator',q('spm')),
  T('uuid',q(id('schematic'))),T('paper',q('A1')),T('title_block',T('title',q('Spider Rev A pin/net review - not for fabrication'))),
  T('lib_symbols',...symdefs),...headings.map(h=>title(...h)),...wireLabels,...symitems,
  T('sheet_instances',T('path',q('/'),T('page',q('1')))));
fs.writeFileSync(path.join(out,name+'.kicad_sch'),'('+sch[0]+'\n'+sch.slice(1).map(print).join('\n')+'\n)\n');
const symbolLibrary=symdefs.map(s=>[s[0],q(value(s[1]).split(':')[1]),...s.slice(2)]);
fs.writeFileSync(path.join(out,'Spider.kicad_sym'),'(kicad_symbol_lib (version 20231120) (generator "spm")\n'+
  symbolLibrary.map(print).join('\n')+'\n)\n');
fs.writeFileSync(path.join(out,'sym-lib-table'),'(sym_lib_table (version 7) (lib (name "Spider") (type "KiCad") (uri "${KIPRJMOD}/Spider.kicad_sym") (options "") (descr "RevA pin/net review symbols")))\n');
fs.writeFileSync(path.join(out,name+'.kicad_pro'),JSON.stringify({
  meta:{filename:name+'.kicad_pro',version:1},board:{design_settings:{rules:{
    min_clearance:.12,min_track_width:.12,min_copper_edge_clearance:.25,
    min_through_hole_diameter:.2,min_via_diameter:.45,min_via_annular_width:.125}}},
  net_settings:{classes:[{name:'Default',clearance:.15,track_width:.18,via_diameter:.5,via_drill:.25,
    diff_pair_width:.15,diff_pair_gap:.15,microvia_diameter:.3,microvia_drill:.1}],meta:{version:3}}
},null,2)+'\n');
fs.writeFileSync(path.join(out,'fp-lib-table'),'(fp_lib_table (version 7) (lib (name "SPM") (type "KiCad") (uri "${KIPRJMOD}/SPM.pretty") (options "") (descr "RevA project footprints")))\n');
const row=(cells)=>cells.map(q).join(',');
fs.writeFileSync(path.join(out,'PCB_Pad_Net_Map.csv'),'\ufeff'+row(['Reference','Pad','Net','X_mm','Y_mm','Group'])+'\n'+
  nodes.filter(p=>p.pad).map(p=>row([p.ref,p.pad,p.net||'NC',n(p.x),n(p.y),p.group])).join('\n')+'\n');
fs.writeFileSync(path.join(out,'PCB_BOM_Placed.csv'),'\ufeff'+row(['Ref','Value or MPN','Footprint','Group','Notes','Footprint source'])+'\n'+
  [...parts.values()].map(p=>row([p.ref,p.val,p.fp.name,p.group,p.notes,p.fp.source])).join('\n')+'\n');
fs.writeFileSync(path.join(out,'layout-audit.json'),JSON.stringify({state:'PLACED_PARTIALLY_ROUTED_NOT_FOR_FAB',
  file:name+'.kicad_pcb',outerDiameterMm:86,innerDiameterMm:54,copperLayers:4,
  footprints:parts.size,pads:nodes.length,nets:allNets.length,noConnectPads:ncNets.length,segments:routes.length,groundVias:vias.length,
  routedNets:[...new Set(routes.map(r=>r.net))],nativeEasyEdaImportVerified:false},null,2)+'\n');
console.log(`${parts.size} footprints, ${nodes.length} physical pads, ${allNets.length} logical nets, ${routes.length} local tracks`);

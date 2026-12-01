import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {parse, print, child, children, q, value} from './kicad_sexpr.mjs';

const [target, ...flags] = process.argv.slice(2);
const base = target.replace(/\.kicad_pcb$/, '');
const board = parse(fs.readFileSync(target, 'utf8'));
const num = n => String(+Number(n).toFixed(6));
const xy = (key, pt) => [key, ...pt.map(num)];
const uuid = () => ['uuid', q(randomUUID())];
const footprints = new Map(children(board,'footprint').map(f => [value(children(f,'property').find(x=>value(x[1])==='Reference')[2]),f]));
const nets = new Map(children(board,'net').map(n=>[value(n[2]).slice(1),n[1]]));
function pad(ref, pin) {
  const f=footprints.get(ref), [x,y,angle=0]=child(f,'at').slice(1).map(Number);
  const p=children(f,'pad').find(p=>value(p[1])===pin);
  if (!p) throw new Error(`Missing ${ref}.${pin}`);
  const [u,v]=child(p,'at').slice(1).map(Number), a=angle*Math.PI/180;
  return {at:[+(x+u*Math.cos(a)+v*Math.sin(a)).toFixed(6),+(y-u*Math.sin(a)+v*Math.cos(a)).toFixed(6)], net:child(p,'net')?.[1]};
}
function move(ref,x,y,angle) {
  const f=footprints.get(ref), at=child(f,'at'), delta=angle-(Number(at[3])||0);
  at.splice(1,3,num(x),num(y),num(angle));
  for(const p of children(f,'pad')) {
    const a=child(p,'at'); a[3]=num(((Number(a[3])||0)+delta+720)%360);
  }
}
function route(net, layer, width, points) {
  if(!nets.has(net)) throw new Error(`Missing net ${net}`);
  for(let i=1;i<points.length;i++) {
    if(points[i-1].join()===points[i].join()) continue;
    board.push(['segment',xy('start',points[i-1]),xy('end',points[i]),['width',num(width)],['layer',q(layer)],['net',nets.get(net)],uuid()]);
  }
}
function via(net, at, micro=false, diameter=.55) {
  board.push(['via',...(micro?['micro']:[]),xy('at',at),['size',micro?'0.35':num(diameter)],['drill',micro?'0.15':'0.25'],['layers',q('F.Cu'),q(micro?'In1.Cu':'B.Cu')],['net',nets.get(net)],uuid()]);
}
function micro(pin, points, endOnTop=true) {
  const p=pad('U1',pin), name=[...nets].find(([,n])=>n===p.net)[0];
  via(name,p.at,true);
  route(name,'In1.Cu',.15,[p.at,...points]);
  if(endOnTop) via(name,points.at(-1),true);
}
function end(ref, pin) {return pad(ref,pin).at;}
const F='F.Cu', L2='In1.Cu', B='B.Cu';
function launch(net, ref, pin, points, width=.145, diameter=.50) {
  route(net,F,width,[end(ref,pin),...points]);
  via(net,points.at(-1),false,diameter);
}

if(flags.includes('--finalize')) {
  const atIs=(node,key,pt)=>child(node,key)?.slice(1).every((n,i)=>Math.abs(+n-pt[i])<.000001);
  const named=(a,net)=>child(a,'net')?.[1]===nets.get(net);
  const remove=(kind,net,key,pt)=>{
    for(let i=board.length-1;i>=0;i--){
      const a=board[i];
      if(Array.isArray(a)&&a[0]===kind&&named(a,net)&&atIs(a,key,pt))board.splice(i,1);
    }
  };
  // Move the optional DC/DC transition clear of the USB pair without changing the net.
  const old=[106.05,71.55], replacement=[106.10,71.83];
  remove('via','REG1_DCC','at',old);
  remove('segment','REG1_DCC','end',old);
  remove('segment','REG1_DCC','end',[106.1,71.6]);
  via('REG1_DCC',replacement,false,.5);
  route('REG1_DCC',F,.145,[end('U1','B3'),replacement]);
  route('REG1_DCC','In2.Cu',.145,[[105.42,70.92],[105.42,71.15],replacement]);

  route('VDD_3V0',L2,.20,[[105.25,68.08],[104.70,68.63],[104.70,70.30],[105.35,70.95]]);
  route('VDD_3V0',L2,.20,[[107,70.56],[110.18,70.56],[110.81,71.19]]);
  route('VDD_3V0',L2,.145,[[103.94,78.38],[103.51,78.81],[103.51,80.09],[103.29,80.31],
    [103.29,80.72],[103.51,80.94],[103.51,81.81],[104.44,82.74]]);
  remove('via','DEC46','at',[106.6,71]);
  remove('segment','DEC46','end',[106.6,71]);
  remove('via','DEC46','at',[106.6,72.25]);
  remove('via','VDD_3V0','at',[103.94,78.38]);
  remove('via','SWDIO','at',[112.5,77.92]);
  // KiCad 8 stores the embedded footprint keepout's polygon in board coordinates.
  const j3=footprints.get('J3'), [jx,jy]=child(j3,'at').slice(1).map(Number);
  const shell=child(j3,'zone'), pts=child(child(shell,'polygon'),'pts');
  for(const p of children(pts,'xy')) p.splice(1,2,num(jx+Number(p[1])),num(jy+Number(p[2])));
  if(!child(shell,'uuid')) shell.push(uuid());
  remove('via','GND','at',[116.025,77.475]);
  remove('segment','GND','end',[116.025,77.475]);
  route('GND',F,.145,[[116.025,76.625],[116.025,75.80]]);
  via('GND',[116.025,75.80],false,.50);
} else {
  // Strip only seed copper in the block being re-placed, not the verified ADC input cell.
  for(let i=board.length-1;i>=0;i--) {
    const a=board[i]; if(!Array.isArray(a)||!['segment','via'].includes(a[0])) continue;
    const coords=(a[0]==='via'?['at']:['start','end']).map(k=>child(a,k).slice(1).map(Number));
    if(coords.every(([x,y])=>x>100&&x<118&&y>63.5&&y<83.3) ||
       (child(a,'net')[1]===nets.get('GND')&&coords.some(([x,y])=>[[76.85,40.79],[76.25,41.725],[73.85,112.92],[74.8,112.92],[80.2,44.3],[83.1,44.2]].some(([u,v])=>Math.hypot(x-u,y-v)<.001)))) board.splice(i,1);
  }
  move('X1',113.4,67.25,180);
  move('C10',116.16,66.65,90);
  move('C11',110.1,67.75,180);
  move('C14',105.6,69.5,0);
  move('C12',101.68,67.46,90);
  move('C13',103.55,71.4,270);
  move('C17',115,81.25,180);
  move('C18',108.8,81.5,90);
  move('C19',114.65,69.88,0);
  move('C20',112.4,81.2,0);
  move('C22',116.4,71.3,270);
  move('C24',108.0,66.8,90);
  move('C31',106.65,82.2,270);
  move('C36',113.7,73.52,90);
  move('L3',114.2,74.96,0);
  move('J3',115.55,78.1,0);
  move('C37',116.35,75.04,0);
  move('C3',45.72,73.1,0);
  move('C33',75.25,113.65,270);
  const r13=child(footprints.get('R13'),'at').slice(1).map(Number);
  const r14=child(footprints.get('R14'),'at').slice(1).map(Number);
  move('R13',...r14);
  move('R14',...r13);

  launch('ADC_DIN','U2','16',[[43.98,72.725]]);
  launch('ADC_DOUT','U2','15',[[44.45,73.375]]);
  launch('ADC_DRDY','U2','14',[[43.98,74.025]]);
  launch('BAT_NTC','U6','1',[[79.93,42.05],[79.86,41.98]]);
  launch('VDD_3V0','U3','8',[[74.25,112.36]],.145);
  route('GND',F,.145,[end('U3','9'),[74.75,111.96]]); via('GND',[74.75,111.96],true);
  launch('ADC_DRDY','U1','U24',[[112.53,76.25]]);
  launch('ADC_DOUT','U1','AD22',[[110.85,78.91],[110.89,78.95]]);
  launch('ADC_DIN','U1','AD20',[[110.35,78.67],[110.18,78.84]]);
  launch('REG1_DCC','U1','B3',[[106.10,71.60],[106.05,71.55]]);
  launch('SWDIO','U1','AC24',[[112.33,77.75],[112.50,77.92]]);
  via('I2C_SCL',end('U3','23'),true);
  route('I2C_SCL',L2,.145,[end('U3','23'),[74.25,106.05],[74.02,105.82]]);
  via('I2C_SCL',[74.02,105.82],false,.50);
  launch('I2C_SCL','U1','A14',[[108.85,71.12]]);
  launch('BAT_SENSE','U1','A8',[[107.35,71.26],[107.44,71.17]]);
  launch('USB_POWER_GOOD','U6','7',[[81.85,44.95]]);
  launch('VDD_3V0','C21','1',[[105.25,68.08]]);
  launch('VDD_3V0','C15','1',[[107.0,70.56]]);
  launch('VDD_3V0','U1','AD23',[[111.68,78.58],[111.68,78.88]]);
  launch('I2C_SDA','U1','AD12',[[108.35,78.68],[108.53,78.86]]);
  launch('VDD_3V0','U1','AD14',[[109.02,78.42],[109.02,79.33],[109.0,79.35]]);
  micro('AD2',[[105.03,79.07],[104.18,79.07]],false); via('NRF_VBUS',[104.18,79.07],false,.50);
  for(const ref of ['C13','C14','C15','C18','C21','C23','C24','C31','C32']) via('GND',end(ref,'2'),true);
  route('GND',F,.145,[end('U6','8'),[82.35,44.53]]); via('GND',[82.35,44.53],true);
  route('IMU_REGOUT',F,.145,[end('U3','10'),end('C33','1')]);

  // aQFN73 inner row: capped blind vias only span L1-L2; no long nets on L2.
  micro('B5',[[106.6,71.0]]);
  micro('B1',[[105.35,70.95],[105.74,70.56],[107.0,70.56]],false);
  micro('D2',[[104.75,73.0]]);
  micro('D23',[[111.60,72.75],[112.40,72.75]]);
  micro('E24',[[112.90,73.25]]);
  micro('F2',[[104.7,73.5]]);
  micro('M2',[[104.45,75.0]]);
  micro('T2',[[104.45,76.0]]);
  micro('Y2',[[104.83,78.02],[104.3,78.02],[103.94,78.38]],false); via('VDD_3V0',[103.94,78.38],false,.50);
  route('VDD_3V0',F,.145,[end('U1','W1'),[105.60,77.0],end('U1','Y2')]);
  micro('AC5',[[106.6,78.03],[106.52,78.11],[106.52,80.32],[106.6,80.4]]);
  micro('AC9',[[107.71,77.86],[107.71,79.05],[107.47,79.29],[107.47,80.12]]);
  micro('AC11',[[108.04,77.81],[108.04,80.0]]);
  micro('AC13',[[108.6,76.75],[113.55,76.75]],false); via('RESET',[113.55,76.75],false,.50);
  micro('AC15',[[109.48,78.13],[109.48,79.75]]);
  route('BRIDGE_EN',F,.145,[end('U1','AD8'),[107.30,78.25]]); via('BRIDGE_EN',[107.30,78.25],true);
  route('BRIDGE_EN',L2,.145,[[107.30,78.25],[107.18,78.13],[107.18,77.24],[106.44,76.5],[104.35,76.5]]);
  via('BRIDGE_EN',[104.35,76.5],true);
  micro('AA24',[[112.9,77.25]],false); via('SWDCLK',[112.9,77.25],false,.50);
  route('XL1',F,.145,[end('X2','1'),[104.25,67.15],[104.5,67.4],[104.5,72.75],[104.75,73]]);
  route('XL2',F,.145,[end('C13','1'),[102.9,71.57],[102.9,72.5],[103.9,73.5],[104.7,73.5]]);
  for(const pin of ['B7','F23']) {
    const pt=end('U1',pin), next=pin==='B7'?[pt[0],72.85]:[110.75,pt[1]];
    route('GND',F,.15,[pt,next]);
  }
  for(const pt of [[107.4,73.8],[108.6,73.8],[109.8,73.8],[107.4,75],[108.6,75],[109.8,75],[107.4,76.2],[108.6,76.2],[109.8,76.2]]) via('GND',pt);
  // Keep the matching section on F.Cu. Its short launch widens outside the package.
  route('RF_CHIP',F,.145,[end('U1','H23'),[111.6,73.75],[112.2,73.75],[112.45,74.0],end('C36','1')]);
  route('RF_CHIP',F,.18,[end('C36','1'),[113.7,74.945],end('L3','1')]);
  route('RF_ANT',F,.18,[end('L3','2'),[114.685,77.915],end('J3','1')]);
  route('RF_ANT',F,.16,[end('C37','1'),[114.765,75.04],[114.685,74.96]]);
  via('GND',[113.7,72.53]);
  via('GND',[116.83,74.51]);
  route('GND',F,.18,[end('C36','2'),[113.7,72.53]]);
  route('GND',F,.18,[end('C37','2'),[116.83,74.51]]);

  // USB-C mirrored USB2 pins meet at D3; short crossovers live on separate inner layers.
  const dp0=[76.43,40.875], dm0=[74.57,40.875];
  route('USB_DP',F,.145,[end('J4','A6'),[75.25,40.275],end('D3','1'),dp0]);
  route('USB_DM',F,.145,[end('J4','A7'),[74.75,40.475],end('D3','2'),dm0]);
  via('USB_DP',dp0,false,.50); via('USB_DM',dm0,false,.50);
  const b6=[74.25,39.92], b7=[75.75,39.92];
  launch('USB_DP','J4','B6',[b6]);
  route('USB_DM',F,.145,[end('J4','B7'),b7]); via('USB_DM',b7,true);
  route('USB_DP','In2.Cu',.145,[b6,[75.92,39.92],[76.43,40.43],dp0]);
  route('USB_DM',L2,.145,[b7,[74.97,39.92],[74.57,40.32],dm0]);

  const dm1=[106.01,79.25], dp1=[107.0,78.75];
  launch('USB_DM','U1','AD4',[[106.35,78.91],dm1]);
  launch('USB_DP','U1','AD6',[[106.85,78.60],dp1]);

  // Octilinear common spine; the L3 plane provides the reference on the long B.Cu run.
  const spine=[[75.4,44],[84.9,44],[106.1,65.2],[106.1,70.8],[103.35,73.55],[103.35,76.65],[105.55,78.85]];
  const offset=(points,d)=>points.map((p,i)=>{
    const normal=(a,b)=>{const x=b[0]-a[0],y=b[1]-a[1],l=Math.hypot(x,y);return [-y/l,x/l];};
    const a=normal(points[Math.max(0,i-1)],points[Math.max(1,i)]), z=normal(points[Math.min(i,points.length-2)],points[Math.min(i+1,points.length-1)]);
    const scale=d/(1+a[0]*z[0]+a[1]*z[1]);
    return [p[0]+(a[0]+z[0])*scale,p[1]+(a[1]+z[1])*scale];
  });
  const dmPath=offset(spine,.17),dpPath=offset(spine,-.17);
  route('USB_DM',B,.18,[dm0,[74.57,43.86],[74.88,44.17],[75.4,44.17],...dmPath,[105.779792,79.25],dm1]);
  route('USB_DP',B,.18,[dp0,[76.43,42.01],[75.4,43.04],[75.4,43.83],...dpPath,[105.738163,78.7],[106.95,78.7],dp1]);

  const l2=children(board,'zone').find(z=>value(child(z,'layer')?.[1])===L2);
  for(const layer of ['In2.Cu']) {
    const zone=structuredClone(l2);
    child(zone,'layer')[1]=q(layer);
    child(zone,'uuid')[1]=uuid()[1];
    board.push(zone);
  }
  function keepout(name,layers,points) {
    board.push(['zone',['net','0'],['net_name',q('')],['layers',...layers.map(q)],uuid(),['name',q(name)],
      ['hatch','edge','.5'],['connect_pads',['clearance','.2']],['min_thickness','.2'],
      ['keepout',['tracks','allowed'],['vias','allowed'],['pads','allowed'],['copperpour','not_allowed'],['footprints','allowed']],
      ['fill',['thermal_gap','.3'],['thermal_bridge_width','.3']],['polygon',['pts',...points.map(p=>xy('xy',p))]]]);
  }
  keepout('RF matching return window',[L2,'In2.Cu',B],[[112.2,73.78],[114.8,73.78],[114.8,75.28],[112.2,75.28]]);
  keepout('RF top clearance',[F],[[112.03,73.25],[115.18,73.25],[115.18,78.65],[112.03,78.65]]);

  const pro=JSON.parse(fs.readFileSync(base+'.kicad_pro','utf8'));
  Object.assign(pro.board.design_settings.rules,{min_microvia_diameter:.35,min_microvia_drill:.15,min_via_annular_width:.10});
  const cu=(layer,thickness)=>['layer',q(layer),['type',q('copper')],['thickness',num(thickness)]];
  const diel=(i,type,thickness,er)=>['layer',q('dielectric '+i),['type',q(type)],['thickness',num(thickness)],['material',q('FR4')],['epsilon_r',num(er)],['loss_tangent','0.02']];
  child(board,'setup').push(['stackup',cu(F,.035),diel(1,'prepreg',.103,4.2),cu(L2,.018),diel(2,'core',.688,4.4),cu('In2.Cu',.018),diel(3,'prepreg',.103,4.2),cu(B,.035),['dielectric_constraints','yes']]);
  fs.writeFileSync(base+'.kicad_pro',JSON.stringify(pro,null,2)+'\n');
  const title=child(board,'title_block');
  child(title,'title')[1]=q('Spider Rev A - routing engineering review');
  child(title,'rev')[1]=q('A-routing');
}
fs.writeFileSync(target,'(kicad_pcb\n'+board.slice(1).map(print).join('\n')+'\n)\n');

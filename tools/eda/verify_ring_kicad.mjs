import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PW_PINS } from './ads1220_pw.mjs';
import { parse, child, children, value } from './kicad_sexpr.mjs';

const dir = process.argv[2] || 'hardware/pcb/reva-20261111';
const file = path.join(dir,'Spider_RevA_Ring_REVIEW.kicad_pcb');
const data = fs.readFileSync(file);
const board = parse(data.toString('utf8'));
const parts = new Map(children(board,'footprint').map(fp=>[
  value(children(fp,'property').find(p=>value(p[1])==='Reference')[2]),fp
]));
assert.equal(parts.size,children(board,'footprint').length,'duplicate designators');
for(const r of ['U1','U2','U3','U4','U6','U7','Q1','J1','J2','J3','J4','J5','D1','D2','D3','D4','R17','X1','X2']) assert(parts.has(r),r);
const net=(ref,pin)=>{
  const pads=children(parts.get(ref),'pad').filter(p=>value(p[1])===String(pin));
  assert(pads.length,ref+'.'+pin);
  const nets=new Set(pads.map(p=>value(child(p,'net')?.[2])));
  assert.equal(nets.size,1,ref+'.'+pin);
  return [...nets][0];
};
for(const p of PW_PINS) assert.equal(net('U2',p.number),'/'+p.net);
assert.equal(children(parts.get('U2'),'pad').length,16);
assert.equal(new Set(children(parts.get('U2'),'pad').map(p=>value(p[1]))).size,16);
for(const [pin,n] of Object.entries({AD18:'ADC_SCK',AD20:'ADC_DIN',AD22:'ADC_DOUT',T2:'ADC_CS',
  U24:'ADC_DRDY',AD12:'I2C_SDA',A14:'I2C_SCL',D23:'DEC3',EP:'GND',AD2:'NRF_VBUS'})) assert.equal(net('U1',pin),'/'+n);
assert.equal(net('U6',12),net('R17',1));
assert.equal(net('R17',2),'/GND');
assert.equal(net('J4','A5'),'/USB_CC1');
assert.equal(net('J4','B5'),'/USB_CC2');
for(const [r,i] of [['R6',0],['R7',1],['R8',2],['R9',3]]) {
  assert.equal(net(r,2),'/ADC_AIN'+i);
  assert.notEqual(net(r,1),net(r,2),'input resistor shorted in netlist');
}
const edges=children(board,'gr_circle').filter(c=>value(child(c,'layer')[1])==='Edge.Cuts');
assert.deepEqual(edges.map(c=>+child(c,'end')[1]-+child(c,'center')[1]).sort((a,b)=>a-b),[27,43]);
assert.equal(child(board,'layers').slice(1).filter(x=>value(x[1]).endsWith('.Cu')).length,4);
const drc=JSON.parse(fs.readFileSync(path.join(dir,'pcb-drc.json'),'utf8'));
const erc=JSON.parse(fs.readFileSync(path.join(dir,'schematic-erc.json'),'utf8'));
assert.equal(drc.schematic_parity.length,0);
assert.equal(drc.violations.filter(v=>['shorting_items','courtyards_overlap','copper_edge_clearance'].includes(v.type)).length,0);
assert.equal(drc.unconnected_items.filter(v=>v.items.some(i=>i.description.includes('/ADC_AIN'))).length,0);
assert.equal(erc.sheets.flatMap(s=>s.violations).length,0);
const report={status:'EDITABLE_PLACEMENT_AND_PARTIAL_ROUTING_NOT_FOR_FAB',
  sha256:createHash('sha256').update(data).digest('hex'),footprints:parts.size,
  tracks:children(board,'segment').length,groundVias:children(board,'via').length,
  drcViolations:drc.violations.length,drcErrors:drc.violations.filter(x=>x.severity==='error').length,
  unconnectedItems:drc.unconnected_items.length,schematicParityIssues:0,
  schematicErcFindings:0,nativeEasyEdaImportVerified:false,fabricationApproved:false};
fs.writeFileSync(path.join(dir,'delivery-verification.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));

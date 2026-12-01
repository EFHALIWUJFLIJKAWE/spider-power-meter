import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const budget=[300,100,60,80,50,150,60,100,20,70];
assert.equal(budget.reduce((a,b)=>a+b,0),990);
const omega=2*Math.PI*95/60;
const points=[1000,1100].map(power=>({rpm:95,power,torque:power/omega,forceN:power/omega/.3,forceKgf:power/omega/.3/9.80665}));
const output={budgetTarget:990,pricesConfirmed:false,physicalValidation:false,rpmScope:'approximately 90-100 rpm single-speed',
  points,referenceFullScaleNm:50*9.80665*.3,sensorOnlyCombinedErrorExampleNm:50*9.80665*.3*.00023,
  heatPerHourAt1000W_J:1000*3600,noCoolingSteelRise_4kg_10min_K:1000*600/(4*460),
  idealAirHeatTransport_180m3h_20K_W:1.2*1005*(180/3600)*20,
  warnings:['Target budget is conditional, not a quote','Air heat capacity is not validated brake cooling','No system accuracy claim']};
assert.ok(points.every(p=>p.torque<120 && p.forceKgf<50));
await writeFile(new URL('./design-calculations.json',import.meta.url),JSON.stringify(output,null,2));
console.log(JSON.stringify(output,null,2));

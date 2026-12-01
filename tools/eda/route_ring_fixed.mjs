import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {parse, print, child, children, q, value} from './kicad_sexpr.mjs';

const format = 'spm-fixed-routing/1';
const routeTypes = new Set(['segment', 'via']);
const digest = nodes => createHash('sha256').update(nodes.map(print).join('\n')).digest('hex');
const isRoute = n => Array.isArray(n) && routeTypes.has(n[0]);
const routes = board => board.filter(isRoute);
const nodeId = node => value(child(node, 'uuid')?.[1]);
const drop = (node, key) => node.filter(n => !Array.isArray(n) || n[0] !== key);
const withoutFills = nodes => nodes.map(n => Array.isArray(n) && n[0] === 'zone' ? drop(n, 'filled_polygon') : n);
const baseHash = b => digest(withoutFills(b.filter(n => !isRoute(n))));
const routeHash = nodes => digest([...nodes].sort((a, b) => nodeId(a).localeCompare(nodeId(b), 'en')));

function loadBoard(file) {
  const board = parse(fs.readFileSync(file, 'utf8'));
  assert.equal(board[0], 'kicad_pcb');
  assert.equal(child(board, 'version')?.[1], '20240108', 'Expected the KiCad 8 import-compatible board');
  assert.equal(children(board, 'arc').length, 0, 'This ring uses straight copper segments only');
  return board;
}

const readNum = (node, key) => Number(child(node, key)?.[1]);
const point = (node, key) => child(node, key)?.slice(1).map(Number);
const copperLayers = b => child(b, 'layers').slice(1).map(n => value(n[1])).filter(l => l.endsWith('.Cu'));
const namedNets = b => new Map(children(b, 'net').filter(n => +n[1] > 0).map(n => [value(n[2]), n[1]]));
const save = (file, data) => fs.writeFileSync(file, data, {encoding: 'utf8', flag: 'wx'});
const saveBoard = (file, b) => save(file, '(kicad_pcb\n' + b.slice(1).map(print).join('\n') + '\n)\n');

function capture(board, revision) {
  assert(typeof revision === 'string' && revision.trim(), 'Give the board revision a name');
  const result = {format, revision, baseSha256: baseHash(board), nets: Object.create(null)};
  const names = new Map([...namedNets(board)].map(([name, n]) => [n, name]));
  for (const item of routes(board)) {
    const name = names.get(child(item, 'net')?.[1]);
    assert(name, 'Unassigned copper');
    const dest = result.nets[name] ??= {segments: [], vias: []};
    if (item[0] === 'segment') {
      dest.segments.push([value(child(item, 'layer')[1]), readNum(item, 'width'),
        ...point(item, 'start'), ...point(item, 'end'), nodeId(item)]);
    } else {
      const type = typeof item[1] === 'string' ? item[1] : 'through';
      dest.vias.push([type, ...point(item, 'at'), readNum(item, 'size'), readNum(item, 'drill'),
        ...child(item, 'layers').slice(1).map(value), nodeId(item)]);
    }
  }
  result.nets = Object.fromEntries(Object.entries(result.nets).sort(([a], [b]) => a.localeCompare(b, 'en')));
  // Refuse to drop unknown flags or silently round coordinates during capture.
  assert.equal(routeHash(materialize(board, result)), routeHash(routes(board)), 'Capture would alter copper data');
  return result;
}

function printPlan(plan) {
  const {nets, ...metadata} = plan;
  const blocks = Object.entries(nets).map(([net, {segments, vias}]) => {
    const rows = rows => rows.length ? '[\n' + rows.map(r => '        ' + JSON.stringify(r)).join(',\n') + '\n      ]' : '[]';
    return '    ' + JSON.stringify(net) + ': {\n      "segments": ' + rows(segments) +
      ',\n      "vias": ' + rows(vias) + '\n    }';
  });
  return JSON.stringify(metadata, null, 2).slice(0, -2) + ',\n  "nets": {\n' + blocks.join(',\n') + '\n  }\n}\n';
}

function materialize(board, plan) {
  assert.equal(plan?.format, format, 'Unsupported routing plan format');
  assert.equal(plan.baseSha256, baseHash(board), 'Board revision mismatch: placement, netlist or outline changed');
  assert(plan.nets && typeof plan.nets === 'object' && !Array.isArray(plan.nets), 'Invalid net table');
  const codes = namedNets(board), layers = copperLayers(board);
  const ids = new Set(), records = [];
  const xyz = (tag, x, y) => [tag, String(x), String(y)];
  const uniqueId = id => {
    assert(typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id), 'Invalid copper UUID');
    const key = id.toLowerCase();
    assert(!ids.has(key), 'Duplicate copper UUID: ' + id);
    ids.add(key);
    return ['uuid', q(id)];
  };
  for (const [name, group] of Object.entries(plan.nets)) {
    assert(codes.has(name), 'Unknown net: ' + name);
    assert(Array.isArray(group.segments) && Array.isArray(group.vias), 'Invalid route rows: ' + name);
    const net = ['net', codes.get(name)];
    for (const row of group.segments) {
      assert(Array.isArray(row) && row.length === 7, 'Invalid segment row: ' + name);
      const [layer, w, x, y, a, b, id] = row;
      assert(layers.includes(layer) && [w, x, y, a, b].every(Number.isFinite) && w > 0 &&
        (x !== a || y !== b), 'Invalid segment geometry: ' + name);
      records.push(['segment', xyz('start', x, y), xyz('end', a, b),
        ['width', String(w)], ['layer', q(layer)], net, uniqueId(id)]);
    }
    for (const row of group.vias) {
      assert(Array.isArray(row) && row.length === 8, 'Invalid via row: ' + name);
      const [type, x, y, size, drill, first, last, id] = row;
      const a = layers.indexOf(first), b = layers.indexOf(last);
      assert(a >= 0 && a < b && [x, y, size, drill].every(Number.isFinite) &&
        size > drill && drill > 0, 'Invalid via geometry: ' + name);
      assert((type === 'through' && a === 0 && b === layers.length - 1) ||
        (type === 'micro' && b === a + 1 && (a === 0 || b === layers.length - 1)), 'Invalid via span: ' + name);
      records.push(['via', ...(type === 'micro' ? ['micro'] : []), xyz('at', x, y),
        ['size', String(size)], ['drill', String(drill)], ['layers', q(first), q(last)], net, uniqueId(id)]);
    }
  }
  assert(records.length > 0, 'Routing plan is empty');
  return records;
}

const [cmd, input, second, third] = process.argv.slice(2);
if (cmd === 'capture' && input && second && third) {
  const board = loadBoard(input);
  const plan = capture(board, third);
  save(second, printPlan(plan));
  console.log('Captured ' + routes(board).length + ' fixed copper records across ' + Object.keys(plan.nets).length + ' nets');
} else if (cmd === 'blank' && input && second && !third) {
  const board = loadBoard(input);
  saveBoard(second, withoutFills(board.filter(n => !isRoute(n))));
  console.log('Created a new layout-only copy; original untouched');
} else if (cmd === 'apply' && input && second && third) {
  const board = loadBoard(input);
  const plan = JSON.parse(fs.readFileSync(second, 'utf8'));
  const planned = materialize(board, plan), existing = routes(board);
  // Keep zone fills only for an exact replay. A changed plan must use a blank copy.
  if (existing.length) assert.equal(routeHash(planned), routeHash(existing),
    'Input has different routing; create a separate blank copy first');
  const geometry = board.filter(n => !isRoute(n));
  saveBoard(third, [...(existing.length ? geometry : withoutFills(geometry)), ...planned]);
  console.log(plan.revision + ': ' + planned.filter(n => n[0] === 'segment').length + ' segments, ' +
    planned.filter(n => n[0] === 'via').length + ' vias; ' + (existing.length ? 'existing fill preserved' : 'refill before DRC'));
} else {
  console.error('Usage: route_ring_fixed.mjs capture <routed.kicad_pcb> <new-plan.json> <revision>\n' +
    '       route_ring_fixed.mjs blank <board.kicad_pcb> <new-blank.kicad_pcb>\n' +
    '       route_ring_fixed.mjs apply <board.kicad_pcb> <plan.json> <new-routed.kicad_pcb>');
  process.exitCode = 2;
}

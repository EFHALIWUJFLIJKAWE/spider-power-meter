import assert from 'node:assert/strict';
import test from 'node:test';
import {activeRecords, nativeLine, readNativeText} from './native.mjs';

test('native empty-body deletion supersedes the previous revision', () => {
  const id = JSON.stringify(['NET', 'UNCONNECTED-(D1-PAD5)']);
  const head = nativeLine('DOCHEAD', null, 1, {docType: 'PCB', uuid: 'r5', client: 'local'});
  const registered = nativeLine('NET', id, 8, {retLine: true});
  const removed = JSON.stringify({type: 'NET', id, ticket: 9}) + '|||';
  const retained = nativeLine('NET', 'GND', 10, {retLine: true});
  const doc = readNativeText([head, removed, registered, retained].join('\n')).get('PCB:r5');
  assert.deepEqual(activeRecords(doc, 'NET').map(r => r.id), ['GND']);
  assert.equal(doc.records.get('NET:' + id).body, '');
});

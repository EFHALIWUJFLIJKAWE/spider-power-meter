import fs from 'node:fs';

/** 还原 V3 增量文档。ticket 相同按 client 字典序取小者，与官方格式约定一致。 */
export function readNativeText(text) {
  const documents = new Map();
  let current;
  let client;
  for (const [index, line] of text.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const split = line.indexOf('||');
    if (split < 0) throw new Error(`Missing V3 separator at line ${index + 1}`);
    let header;
    let body;
    try {
      header = JSON.parse(line.slice(0, split));
      const rawBody = line.slice(split + 2).replace(/\|\s*$/, '');
      body = rawBody === '' ? '' : JSON.parse(rawBody);
    } catch (error) { throw new Error(`Invalid V3 JSON at line ${index + 1}: ${error.message}`); }
    if (header.type === 'DOCHEAD') {
      if (!body.docType || !body.uuid) throw new Error(`Invalid DOCHEAD at line ${index + 1}`);
      const key = `${body.docType}:${body.uuid}`;
      if (!documents.has(key)) documents.set(key, { type: body.docType, uuid: body.uuid, header: body, records: new Map() });
      current = documents.get(key);
      client = String(body.client || '');
      continue;
    }
    if (!current) throw new Error(`Record before DOCHEAD at line ${index + 1}`);
    const key = `${header.type}:${header.id ?? ''}`;
    const previous = current.records.get(key);
    const ticket = header.ticket ?? 0;
    if (!Number.isFinite(ticket)) throw new Error(`Invalid ticket at line ${index + 1}`);
    if (!previous || ticket > previous.ticket || (ticket === previous.ticket && client < previous.client)) {
      current.records.set(key, { type: header.type, id: header.id, ticket, client, body });
    }
  }
  return documents;
}

export function readNativeFile(file) { return readNativeText(fs.readFileSync(file, 'utf8')); }
export function activeRecords(document, type) {
  if (!document || [...document.records.values()].some((r) => r.type === 'DELETE_DOC' && r.body?.isDelete)) return [];
  return [...document.records.values()].filter((r) => r.body !== '' && (!type || r.type === type));
}
export function nativeLine(type, id, ticket, body) { return `${JSON.stringify({ type, ...(id == null ? {} : { id }), ticket })}||${JSON.stringify(body)}|`; }
export function componentAttributes(pcb, id) {
  return Object.fromEntries(activeRecords(pcb, 'ATTR').filter((r) => r.body.parentId === id).map((r) => [r.body.key, r.body.value]));
}
export function componentPadNets(pcb, id) {
  return activeRecords(pcb, 'PAD_NET').flatMap((r) => {
    let key;
    try { key = typeof r.id === 'string' ? JSON.parse(r.id) : r.id; } catch (_) { key = null; }
    if (Array.isArray(key) && key[1] === id) return [{ number: String(key[2]), padId: key[3], net: r.body.padNet, recordId: r.id }];
    if (r.id === id && r.body.padNum != null) return [{ number: String(r.body.padNum), padId: r.body.padId, net: r.body.padNet, recordId: r.id }];
    return [];
  });
}

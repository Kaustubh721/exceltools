// Parser worker: reading a workbook happens here, off the main thread, so
// parsing a big file never freezes the UI. Reading and writing live
// in core/ — they are pure and belong where they can be unit-tested. This file is the message
// plumbing for the typed WorkerRequest/WorkerResponse contract in core/types.
import { parseWorkbook } from '../core/readbook';
import { serializeSheetTo, serializeSheetsToWorkbook, XLSX_MIME } from '../core/serialize';
import { buildStyledWorkbooks } from '../core/styled';
import { combine, type Measure } from '../core/evidence';
import { measureFile } from '../core/measurefile';
import type { WorkerRequest, WorkerResponse } from '../core/types';

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  try {
    if (req.kind === 'parse') {
      const workbook = parseWorkbook(req.buffer, req.fileName, req.fileSize, req.previewRows);
      respond({ id: req.id, ok: true, kind: 'parse', workbook });
    } else if (req.kind === 'serialize') {
      const { blob, mime, ext } = serializeSheetTo(req.sheet, req.format);
      respond({ id: req.id, ok: true, kind: 'serialize', blob, mime, ext });
    } else if (req.kind === 'serializeWorkbook') {
      const { blob, mime, ext } = serializeSheetsToWorkbook(req.sheets);
      respond({ id: req.id, ok: true, kind: 'serializeWorkbook', blob, mime, ext });
    } else if (req.kind === 'serializeStyled') {
      const { files, warnings } = await buildStyledWorkbooks(req.books);
      const blobs = files.map((f) => new Blob([f as unknown as BlobPart], { type: XLSX_MIME }));
      respond({ id: req.id, ok: true, kind: 'serializeStyled', blobs, warnings });
    } else if (req.kind === 'measure') {
      const found: (Measure | null)[] = [];
      for (const f of req.files) found.push(measureFile(await f.blob.arrayBuffer(), f.name, f.sheets));
      respond({ id: req.id, ok: true, kind: 'measure', measure: found.includes(null) ? null : combine(found as Measure[]) });
    }
  } catch (e) {
    respond({ id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};

function respond(msg: WorkerResponse) {
  self.postMessage(msg);
}

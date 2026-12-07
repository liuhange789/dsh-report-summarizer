import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  appendJsonl,
  ensureDir,
  localDateStamp,
  nowIso,
  parseNumber,
  readJson,
  readJsonl,
  resolveDataDir,
  writeJsonAtomic,
} from './util.js';

function batchDir(dataDir) {
  return path.join(resolveDataDir(dataDir), 'batches');
}

function ledgerDir(dataDir) {
  return path.join(resolveDataDir(dataDir), 'ledger');
}

function makeBatchId(date = new Date()) {
  const stamp = date.toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `RPT-${stamp}-${rand}`;
}

export function batchPath(dataDir, batchId) {
  return path.join(batchDir(dataDir), `${batchId}.json`);
}

export function createBatch(input, config, dataDir) {
  const id = makeBatchId();
  const createdAt = nowIso();
  const items = [];
  let index = 0;
  const nextId = () => `${id}-${String(++index).padStart(3, '0')}`;
  for (const document of input.documents || []) {
    const base = {
      sourcePath: document.sourcePath,
      confidence: document.confidence ?? null,
      date: document.date,
      rawText: document.rawText || '',
      status: 'pending',
      anomalies: document.anomalies || [],
    };
    if (document.docType === 'material') {
      items.push({
        ...base,
        id: nextId(),
        kind: 'material',
        materials: (document.materials || []).map((material) => ({ ...material })),
        anomalies: (document.anomalies || []).filter((anomaly) => anomaly.recordIndex === undefined),
      });
    } else if (document.docType === 'inspection') {
      items.push({ ...base, id: nextId(), kind: 'inspection' });
    } else {
      (document.records || []).forEach((record, recordIndex) => {
        items.push({
          ...base,
          id: nextId(),
          kind: 'report',
          productName: record.productName || '',
          process: record.process || '',
          quantity: record.quantity ?? null,
          unit: record.unit || '',
          worker: record.worker || document.worker || '',
          machine: record.machine || document.machine || '',
          orderNo: record.orderNo || document.orderNo || '',
          date: record.date || document.date,
          rawText: record.raw || base.rawText,
          anomalies: (document.anomalies || []).filter(
            (anomaly) =>
              (anomaly.recordIndex === undefined || anomaly.recordIndex === recordIndex) &&
              anomaly.materialIndex === undefined,
          ),
        });
      });
      if (document.materials?.length) {
        items.push({
          ...base,
          id: nextId(),
          kind: 'material',
          date: document.date,
          materials: document.materials.map((material) => ({ ...material })),
          anomalies: (document.anomalies || []).filter((anomaly) => anomaly.recordIndex === undefined),
        });
      }
    }
  }

  const failedImages = input.failedImages || [];
  const batch = {
    id,
    createdAt,
    status: 'pending',
    title: input.title || `报工照片批次 ${createdAt.slice(0, 10)}`,
    images: input.images || [],
    failedImages,
    items,
    summary: { ...summarizeItems(items), failedImages: failedImages.length },
  };
  ensureDir(batchDir(dataDir));
  writeJsonAtomic(batchPath(dataDir, id), batch);
  return batch;
}

function summarizeItems(items) {
  return {
    total: items.length,
    report: items.filter((item) => item.kind === 'report').length,
    material: items.filter((item) => item.kind === 'material').length,
    inspection: items.filter((item) => item.kind === 'inspection').length,
    anomalies: items.reduce((sum, item) => sum + (item.anomalies || []).length, 0),
    errorAnomalies: items.reduce(
      (sum, item) => sum + (item.anomalies || []).filter((anomaly) => anomaly.severity === 'error').length,
      0,
    ),
  };
}

export function getBatch(dataDir, batchId) {
  if (!batchId) throw new Error('batchId 不能为空');
  const batch = readJson(batchPath(dataDir, batchId), null);
  if (!batch) {
    const err = new Error(`批次不存在: ${batchId}`);
    err.code = 'E_BATCH_NOT_FOUND';
    throw err;
  }
  return batch;
}

export function listBatches(dataDir, options = {}) {
  const dir = batchDir(dataDir);
  if (!fs.existsSync(dir)) return [];
  const rows = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => readJson(path.join(dir, name), null))
    .filter(Boolean)
    .filter((batch) => !options.status || batch.status === options.status)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return options.limit ? rows.slice(0, options.limit) : rows;
}

function normalizeMaterialOverrides(materials) {
  if (!Array.isArray(materials)) return null;
  return materials.map((material) => ({
    name: String(material.name || '').trim(),
    spec: String(material.spec || '').trim(),
    quantity: parseNumber(material.quantity),
    unit: String(material.unit || '').trim(),
  }));
}

function applyOverrides(item, overrides = {}) {
  const out = { ...item };
  for (const field of ['date', 'productName', 'process', 'unit', 'worker', 'machine', 'orderNo']) {
    if (overrides[field] !== undefined) out[field] = String(overrides[field]).trim();
  }
  if (overrides.quantity !== undefined) {
    const quantity = parseNumber(overrides.quantity);
    if (quantity === null) throw new Error(`数量修正值无法解析: ${overrides.quantity}`);
    out.quantity = quantity;
  }
  const materials = normalizeMaterialOverrides(overrides.materials);
  if (materials) out.materials = materials;
  return out;
}

export function confirmBatch(dataDir, batchId, decisions, options = {}) {
  const batch = getBatch(dataDir, batchId);
  if (batch.status === 'confirmed') {
    return { alreadyConfirmed: true, batchId: batch.id, confirmedAt: batch.confirmedAt, written: 0, rejected: 0, dates: batch.dates || [] };
  }
  const decisionMap = new Map((decisions || []).map((decision) => [decision.itemId, decision]));
  if (!decisionMap.size && !options.confirmAll) {
    throw new Error('请提供 decisions（逐条 approve/reject），或显式设置 confirmAll=true');
  }

  const approved = [];
  const rejected = [];
  for (const item of batch.items) {
    const decision = decisionMap.get(item.id) || (options.confirmAll ? { itemId: item.id, action: 'approve' } : null);
    if (!decision) continue;
    if (decision.action === 'reject') {
      rejected.push(item.id);
      continue;
    }
    if (decision.action !== 'approve') throw new Error(`未知动作: ${decision.action}（只支持 approve/reject）`);
    const itemToWrite = applyOverrides(item, decision.overrides || {});
    approved.push({
      ...itemToWrite,
      status: 'confirmed',
      batchId: batch.id,
      confirmedAt: nowIso(),
    });
  }

  const byDate = new Map();
  for (const item of approved) {
    const date = item.date || localDateStamp();
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(item);
  }
  let written = 0;
  for (const [date, items] of byDate) {
    const file = path.join(ledgerDir(dataDir), `${date}.jsonl`);
    const existing = new Set(readJsonl(file).map((row) => row.id));
    const fresh = items.filter((item) => !existing.has(item.id));
    if (fresh.length) {
      appendJsonl(file, fresh);
      written += fresh.length;
    }
  }

  batch.status = 'confirmed';
  batch.confirmedAt = nowIso();
  batch.decisions = decisions || [];
  batch.dates = [...byDate.keys()];
  batch.summary = summarizeItems(batch.items);
  writeJsonAtomic(batchPath(dataDir, batch.id), batch);
  return {
    batchId: batch.id,
    confirmedAt: batch.confirmedAt,
    approved: approved.length,
    rejected: rejected.length,
    written,
    dates: [...byDate.keys()],
  };
}

export function readLedgerDay(dataDir, date) {
  return readJsonl(path.join(ledgerDir(dataDir), `${date}.jsonl`));
}

export function listLedgerDays(dataDir) {
  const dir = ledgerDir(dataDir);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
    .map((name) => name.replace('.jsonl', ''))
    .sort();
}

export function listPending(dataDir) {
  return listBatches(dataDir, { status: 'pending' });
}

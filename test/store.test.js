import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG } from '../lib/config.js';
import { parseReportText } from '../lib/parser.js';
import { confirmBatch, createBatch, getBatch, listPending, readLedgerDay } from '../lib/store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => fs.readFileSync(path.join(here, 'fixtures', name), 'utf8');

function tempDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-report-store-'));
}

function seedBatch(dataDir) {
  const documents = [
    parseReportText(fixture('report-keyvalue.txt'), DEFAULT_CONFIG, { confidence: 88, sourcePath: 'a.png', defaultDate: '2026-12-07' }),
    parseReportText(fixture('material.txt'), DEFAULT_CONFIG, { confidence: 92, sourcePath: 'b.png', defaultDate: '2026-12-07' }),
  ];
  return createBatch({ title: '测试批次', documents, images: [] }, DEFAULT_CONFIG, dataDir);
}

test('生成批次后处于 pending，可被列出', () => {
  const dataDir = tempDataDir();
  const batch = seedBatch(dataDir);
  assert.equal(batch.status, 'pending');
  assert.equal(batch.items.length, 3);
  assert.equal(batch.items[0].kind, 'report');
  assert.ok(batch.items.slice(1).every((item) => item.kind === 'material'));
  assert.equal(listPending(dataDir).length, 1);
  assert.equal(getBatch(dataDir, batch.id).id, batch.id);
});

test('确认时可覆盖字段并写入当天台账', () => {
  const dataDir = tempDataDir();
  const batch = seedBatch(dataDir);
  const reportItem = batch.items.find((item) => item.kind === 'report');
  const result = confirmBatch(
    dataDir,
    batch.id,
    [{ itemId: reportItem.id, action: 'approve', overrides: { quantity: 130, productName: '法兰盘 A 型' } }],
    {},
  );
  assert.equal(result.approved, 1);
  assert.equal(result.written, 1);
  assert.deepEqual(result.dates, ['2026-12-07']);
  const rows = readLedgerDay(dataDir, '2026-12-07');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].quantity, 130);
  assert.equal(rows[0].productName, '法兰盘 A 型');
  assert.equal(rows[0].status, 'confirmed');
  assert.equal(getBatch(dataDir, batch.id).status, 'confirmed');
});

test('确认后重复确认不会重复入账', () => {
  const dataDir = tempDataDir();
  const batch = seedBatch(dataDir);
  confirmBatch(dataDir, batch.id, [], { confirmAll: true });
  const second = confirmBatch(dataDir, batch.id, [], { confirmAll: true });
  assert.equal(second.alreadyConfirmed, true);
  assert.equal(readLedgerDay(dataDir, '2026-12-07').length, 3);
});

test('未提供 decisions 且未 confirmAll 时拒绝写入', () => {
  const dataDir = tempDataDir();
  const batch = seedBatch(dataDir);
  assert.throws(() => confirmBatch(dataDir, batch.id, [], {}), /confirmAll/);
  assert.equal(readLedgerDay(dataDir, '2026-12-07').length, 0);
});

test('reject 的条目不会写入台账', () => {
  const dataDir = tempDataDir();
  const batch = seedBatch(dataDir);
  const decisions = batch.items.map((item) => ({
    itemId: item.id,
    action: item.kind === 'report' ? 'reject' : 'approve',
  }));
  const result = confirmBatch(dataDir, batch.id, decisions, {});
  assert.equal(result.approved, 2);
  assert.equal(result.rejected, 1);
  const rows = readLedgerDay(dataDir, '2026-12-07');
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.kind === 'material'));
});

test('同一批次的条目 id 稳定且不重复', () => {
  const dataDir = tempDataDir();
  const batch = seedBatch(dataDir);
  const ids = batch.items.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => id.startsWith(batch.id)));
});

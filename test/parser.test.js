import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG } from '../lib/config.js';
import {
  applyFieldMapping,
  classifyDocument,
  detectAnomalies,
  extractLineFields,
  parseMaterials,
  parseReportText,
} from '../lib/parser.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => fs.readFileSync(path.join(here, 'fixtures', name), 'utf8');

test('逐行多标签解析不会把下一个标签吃进值里', () => {
  const fields = extractLineFields('报工人:李强 机台:CNC-03 数量:120', DEFAULT_CONFIG);
  assert.equal(fields.worker, '李强');
  assert.equal(fields.machine, 'CNC-03');
  assert.equal(fields.quantity, '120');
});

test('键值型报工单解析产品、工序、数量、日期与领料', () => {
  const parsed = parseReportText(fixture('report-keyvalue.txt'), DEFAULT_CONFIG, {
    confidence: 88,
    defaultDate: '2026-12-07',
  });
  assert.equal(parsed.docType, 'report');
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.records[0].productName, '法兰盘 A');
  assert.equal(parsed.records[0].process, 'CNC粗车');
  assert.equal(parsed.records[0].quantity, 120);
  assert.equal(parsed.records[0].worker, '李强');
  assert.equal(parsed.records[0].machine, 'CNC-03');
  assert.equal(parsed.records[0].date, '2026-12-07');
  assert.equal(parsed.materials.length, 1);
  assert.equal(parsed.materials[0].quantity, 12);
  assert.equal(parsed.materials[0].unit, '根');
  assert.deepEqual(parsed.anomalies, []);
});

test('表格式报工单按行解析，产品名中的空格不会错位', () => {
  const parsed = parseReportText(fixture('report-table.txt'), DEFAULT_CONFIG, { confidence: 90 });
  assert.equal(parsed.docType, 'report');
  assert.equal(parsed.records.length, 3);
  assert.deepEqual(
    parsed.records.map((row) => [row.productName, row.process, row.quantity, row.unit]),
    [
      ['法兰盘 A', 'CNC粗车', 120, '件'],
      ['轴承座', '精车', 60, '件'],
      ['端盖', '钻孔', 240, '件'],
    ],
  );
  assert.equal(parsed.materials.length, 2);
  assert.equal(parsed.materials[1].name, '螺栓 M8');
  assert.equal(parsed.materials[1].quantity, 200);
});

test('领料单解析多种物料，不会把规格数字当数量', () => {
  const parsed = parseReportText(fixture('material.txt'), DEFAULT_CONFIG, { confidence: 92 });
  assert.equal(parsed.docType, 'material');
  assert.equal(parsed.records.length, 0);
  assert.equal(parsed.materials.length, 3);
  assert.deepEqual(
    parsed.materials.map((row) => [row.name, row.quantity, row.unit]),
    [
      ['45#钢棒料 Φ60', 12, '根'],
      ['螺栓 M8', 200, '个'],
      ['切削液', 2, '桶'],
    ],
  );
  assert.deepEqual(parsed.anomalies, []);
});

test('巡检表识别为 inspection，不生成报工记录', () => {
  const parsed = parseReportText(fixture('inspection.txt'), DEFAULT_CONFIG);
  assert.equal(parsed.docType, 'inspection');
  assert.equal(parsed.records.length, 0);
  assert.equal(parsed.materials.length, 0);
  assert.match(parsed.rawText, /1号机台温度/);
});

test('用户字段映射把 OCR 原值映射为工厂规范值', () => {
  const config = {
    ...DEFAULT_CONFIG,
    productMap: { 法兰盘A: '法兰盘 A 型' },
    processMap: { 'CNC粗车': 'CNC 粗车' },
    materialMap: { '45#钢棒料 Φ60': '45# 钢棒料' },
  };
  const parsed = parseReportText(fixture('report-keyvalue.txt'), config);
  assert.equal(parsed.records[0].productName, '法兰盘 A 型');
  assert.equal(parsed.records[0].process, 'CNC 粗车');
  assert.equal(parsed.materials[0].name, '45# 钢棒料');
});

test('异常检测覆盖缺字段、超上限、重复与低置信度', () => {
  const parsed = {
    docType: 'report',
    confidence: 40,
    records: [
      { productName: '', process: '粗车', quantity: null, date: '2026-12-07' },
      { productName: 'A', process: '精车', quantity: 999999, date: '2026-12-07' },
      { productName: 'A', process: '精车', quantity: 10, date: '2026-12-07' },
      { productName: 'A', process: '精车', quantity: 10, date: '2026-12-07' },
    ],
    materials: [{ name: '棒料', quantity: null, unit: '' }],
  };
  const codes = detectAnomalies(parsed, DEFAULT_CONFIG).map((item) => item.code);
  assert.ok(codes.includes('low_ocr_confidence'));
  assert.ok(codes.includes('missing_productName'));
  assert.ok(codes.includes('missing_quantity'));
  assert.ok(codes.includes('quantity_over_limit'));
  assert.ok(codes.includes('duplicate_record'));
  assert.ok(codes.includes('material_quantity_missing'));
});

test('分类器能区分报工、领料、巡检', () => {
  assert.equal(classifyDocument(fixture('report-keyvalue.txt'), DEFAULT_CONFIG), 'report');
  assert.equal(classifyDocument(fixture('report-table.txt'), DEFAULT_CONFIG), 'report');
  assert.equal(classifyDocument(fixture('material.txt'), DEFAULT_CONFIG), 'material');
  assert.equal(classifyDocument(fixture('inspection.txt'), DEFAULT_CONFIG), 'inspection');
});

test('parseMaterials 支持无单位与中文分号', () => {
  const rows = parseMaterials('领料：砂纸 50；切削液 2桶', DEFAULT_CONFIG);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, '砂纸');
  assert.equal(rows[0].quantity, 50);
  assert.equal(rows[1].unit, '桶');
});

test('applyFieldMapping 不改动未命中的字段', () => {
  const mapped = applyFieldMapping(
    { productName: '未登记件', process: '粗车', unit: '件', materials: [] },
    { productMap: { A: 'B' }, processMap: {}, unitMap: {} },
  );
  assert.equal(mapped.productName, '未登记件');
  assert.equal(mapped.process, '粗车');
});

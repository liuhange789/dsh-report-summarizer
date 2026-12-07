import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG } from '../lib/config.js';
import { parseReportText } from '../lib/parser.js';
import { confirmBatch, createBatch } from '../lib/store.js';
import { buildDailyReport, dailyCsv, dailyMarkdown, exportDaily } from '../lib/report.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => fs.readFileSync(path.join(here, 'fixtures', name), 'utf8');

function seededDataDir() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-report-daily-'));
  const documents = [
    parseReportText(fixture('report-keyvalue.txt'), DEFAULT_CONFIG, { confidence: 90, sourcePath: 'a.png', defaultDate: '2026-12-07' }),
    parseReportText(fixture('report-table.txt'), DEFAULT_CONFIG, { confidence: 90, sourcePath: 'b.png', defaultDate: '2026-12-07' }),
    parseReportText(fixture('material.txt'), DEFAULT_CONFIG, { confidence: 90, sourcePath: 'c.png', defaultDate: '2026-12-07' }),
  ];
  const batch = createBatch({ title: '日报测试', documents }, DEFAULT_CONFIG, dataDir);
  confirmBatch(dataDir, batch.id, [], { confirmAll: true });
  return dataDir;
}

test('日报按产品+工序汇总数量，并汇总领料', () => {
  const dataDir = seededDataDir();
  const report = buildDailyReport(dataDir, '2026-12-07', DEFAULT_CONFIG);
  assert.equal(report.counts.reportItems, 4);
  assert.equal(report.counts.materialItems, 3);
  assert.equal(report.totals.length, 3);
  const flange = report.totals.find((row) => row.productName === '法兰盘 A');
  assert.equal(flange.quantity, 240);
  assert.equal(report.materials.length, 3);
  assert.equal(report.materials.find((row) => row.name === '螺栓 M8').quantity, 400);
});

test('Markdown 日报包含三张核心表格与来源', () => {
  const dataDir = seededDataDir();
  const report = buildDailyReport(dataDir, '2026-12-07', DEFAULT_CONFIG);
  const markdown = dailyMarkdown(report, DEFAULT_CONFIG);
  assert.match(markdown, /^# 车间日报 2026-12-07/m);
  assert.match(markdown, /## 报工汇总/);
  assert.match(markdown, /## 领料明细/);
  assert.match(markdown, /## 异常标记/);
  assert.match(markdown, /法兰盘 A/);
  assert.match(markdown, /螺栓 M8/);
  assert.match(markdown, /a\.png/);
});

test('CSV 带 BOM、表头与转义', () => {
  const dataDir = seededDataDir();
  const report = buildDailyReport(dataDir, '2026-12-07', DEFAULT_CONFIG);
  report.reports[0].productName = '法兰盘, A "加长"';
  const csv = dailyCsv(report);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /日期,类型,产品,工序,数量,单位,物料,规格,报工人,机台,工单,来源,异常/);
  assert.match(csv, /"法兰盘, A ""加长"""/);
});

test('导出同时生成 Markdown 与 CSV 文件', () => {
  const dataDir = seededDataDir();
  const outDir = path.join(dataDir, 'out');
  const exported = exportDaily(dataDir, '2026-12-07', outDir, DEFAULT_CONFIG);
  assert.ok(fs.existsSync(exported.markdownFile));
  assert.ok(fs.existsSync(exported.csvFile));
  assert.ok(exported.bytes.markdown > 100);
  assert.ok(exported.bytes.csv > 100);
  const csv = fs.readFileSync(exported.csvFile, 'utf8');
  assert.match(csv, /报工/);
  assert.match(csv, /领料/);
});

test('空日期返回空报表而不是抛错', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-report-empty-'));
  const report = buildDailyReport(dataDir, '2020-01-01', DEFAULT_CONFIG);
  assert.equal(report.counts.records, 0);
  assert.equal(report.totals.length, 0);
  assert.match(dailyMarkdown(report, DEFAULT_CONFIG), /暂无已确认报工记录/);
});

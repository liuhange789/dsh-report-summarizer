import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ocrSummary, recognizeImages } from '../lib/ocr.js';
import { DEFAULT_CONFIG } from '../lib/config.js';
import { parseReportText } from '../lib/parser.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const image = path.join(here, 'fixtures', 'sample-report.png');

test('本地 Tesseract 真实识别中文报工照片', { timeout: 120000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-report-ocr-'));
  const results = await recognizeImages([image], { dataDir });
  assert.equal(results.length, 1);
  assert.equal(results[0].error, null);
  assert.ok(results[0].confidence > 0);
  assert.match(results[0].text, /120/);
  assert.match(results[0].text, /法\s*兰\s*盘/);
  const summary = ocrSummary(results);
  assert.equal(summary.succeeded, 1);
  assert.equal(summary.failed, 0);
});

test('真实 OCR 文本能被解析成报工记录', { timeout: 120000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-report-ocr2-'));
  const [result] = await recognizeImages([image], { dataDir });
  const parsed = parseReportText(result.text, DEFAULT_CONFIG, {
    confidence: result.confidence,
    sourcePath: image,
    defaultDate: '2026-12-07',
  });
  assert.equal(parsed.docType, 'report');
  assert.equal(parsed.records.length, 1);
  assert.match(parsed.records[0].productName, /法兰盘/);
  assert.equal(parsed.records[0].quantity, 120);
  assert.equal(parsed.records[0].date, '2026-12-07');
});

test('不存在的文件与不支持的格式返回逐项错误，不中断整批', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-report-ocr3-'));
  const missing = path.join(dataDir, 'missing.png');
  const textFile = path.join(dataDir, 'note.txt');
  fs.writeFileSync(textFile, 'hello');
  const results = await recognizeImages([missing, textFile], { dataDir });
  assert.equal(results.length, 2);
  assert.ok(results.every((item) => item.error));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply } from '../lib/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const image = path.join(here, 'fixtures', 'sample-report.png');

function createContext() {
  const tools = [];
  return {
    tools,
    ctx: {
      tools: {
        register(tool) {
          tools.push(tool);
        },
      },
    },
  };
}

test('插件注册 6 个工具且名称稳定', () => {
  const { ctx, tools } = createContext();
  apply(ctx, {});
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['report_ocr_scan', 'report_batch_get', 'report_confirm', 'report_daily', 'report_export', 'report_config'],
  );
  for (const tool of tools) {
    assert.equal(typeof tool.execute, 'function');
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.parameters);
  }
});

test('扫描 → 查看 → 确认 → 日报 → 导出 全链路可跑', { timeout: 180000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-report-e2e-'));
  const { ctx, tools } = createContext();
  apply(ctx, { dataDir });
  const find = (name) => tools.find((tool) => tool.name === name);

  const scan = await find('report_ocr_scan').execute({ imagePaths: [image], date: '2026-12-07', title: '端到端' });
  assert.equal(scan.ok, true);
  assert.equal(scan.status, 'pending');
  assert.ok(scan.batchId);
  assert.ok(scan.summary.report >= 1);

  const pending = await find('report_batch_get').execute({});
  assert.equal(pending.ok, true);
  assert.equal(pending.batches.length, 1);

  const batch = await find('report_batch_get').execute({ batchId: scan.batchId, includeRawText: true });
  assert.equal(batch.ok, true);
  assert.ok(batch.batch.items[0].rawText.length > 0);

  const confirmed = await find('report_confirm').execute({ batchId: scan.batchId, confirmAll: true });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.result.written, scan.summary.report + scan.summary.material + scan.summary.inspection);

  const daily = await find('report_daily').execute({ date: '2026-12-07' });
  assert.equal(daily.ok, true);
  assert.ok(daily.report.counts.reportItems >= 1);
  assert.match(daily.markdown, /车间日报 2026-12-07/);

  const exported = await find('report_export').execute({ date: '2026-12-07', outDir: path.join(dataDir, 'out') });
  assert.equal(exported.ok, true);
  assert.ok(fs.existsSync(exported.files.markdownFile));
  assert.ok(fs.existsSync(exported.files.csvFile));
});

test('配置工具可写入并读取产品映射', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-report-config-'));
  const { ctx, tools } = createContext();
  apply(ctx, { dataDir });
  const configTool = tools.find((tool) => tool.name === 'report_config');
  const set = await configTool.execute({ action: 'set', patch: { productMap: { 法兰盘A: '法兰盘 A 型' } } });
  assert.equal(set.ok, true);
  assert.equal(set.config.productMap['法兰盘A'], '法兰盘 A 型');
  const get = await configTool.execute({ action: 'get' });
  assert.equal(get.ok, true);
  assert.equal(get.config.productMap['法兰盘A'], '法兰盘 A 型');
});

test('扫描空路径返回结构化错误', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-report-err-'));
  const { ctx, tools } = createContext();
  apply(ctx, { dataDir });
  const scan = await tools.find((tool) => tool.name === 'report_ocr_scan').execute({ imagePaths: [] });
  assert.equal(scan.ok, false);
  assert.equal(scan.error.code, 'NO_IMAGES');
});

import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, saveConfig, DEFAULT_CONFIG } from './config.js';
import { ocrSummary, recognizeImages } from './ocr.js';
import { parseReportText } from './parser.js';
import { createBatch, confirmBatch, getBatch, listBatches } from './store.js';
import { buildDailyReport, dailyMarkdown, exportDaily } from './report.js';
import { isImageFile, localDateStamp, resolveDataDir } from './util.js';

export const name = 'dsh-report-summarizer';
export const inject = ['tools'];

function textResult(value) {
  const lines = [];
  if (value?.ok === false) lines.push(`失败：${value.error?.message || value.error || '未知错误'}`);
  else lines.push(`完成：${value.summary || value.message || ''}`);
  return [{ type: 'text', text: lines.join('\n') }];
}

function expandImages(input) {
  const paths = [];
  const invalid = [];
  const list = Array.isArray(input) ? input : [input];
  for (const raw of list.flat().filter(Boolean)) {
    const resolved = path.resolve(String(raw));
    if (!fs.existsSync(resolved)) {
      invalid.push({ path: resolved, error: '路径不存在' });
      continue;
    }
    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(resolved)) {
        const candidate = path.join(resolved, entry);
        if (fs.statSync(candidate).isFile() && isImageFile(candidate)) paths.push(candidate);
      }
      continue;
    }
    if (!isImageFile(resolved)) {
      invalid.push({ path: resolved, error: '不是支持的图片格式' });
      continue;
    }
    paths.push(resolved);
  }
  return { paths: [...new Set(paths)], invalid };
}

function stripItem(item, includeRawText) {
  const base = {
    itemId: item.id,
    kind: item.kind,
    date: item.date,
    source: item.sourcePath ? path.basename(item.sourcePath) : '',
    confidence: item.confidence,
    anomalies: item.anomalies || [],
  };
  if (item.kind === 'report') {
    Object.assign(base, {
      productName: item.productName,
      process: item.process,
      quantity: item.quantity,
      unit: item.unit,
      worker: item.worker,
      machine: item.machine,
      orderNo: item.orderNo,
    });
  }
  if (item.kind === 'material') base.materials = item.materials || [];
  if (includeRawText) base.rawText = String(item.rawText || '').slice(0, 2000);
  return base;
}

export function apply(ctx, config = {}) {
  const baseConfig = { ...config };
  const dataDirOf = (args = {}) => resolveDataDir(args.dataDir || baseConfig.dataDir);
  const configOf = (args = {}) => loadConfig(dataDirOf(args));

  ctx.tools.register({
    name: 'report_ocr_scan',
    description:
      '批量识别车间报工/领料/巡检照片：本地 Tesseract OCR，解析产品名、工序、数量、领料物料，生成待确认批次。输出只进入 pending，不会直接写入日报。',
    parameters: {
      type: 'object',
      properties: {
        imagePaths: {
          type: 'array',
          items: { type: 'string' },
          description: '照片路径数组；也支持传一个包含照片的目录',
        },
        date: { type: 'string', description: '业务日期 YYYY-MM-DD，缺省用今天' },
        title: { type: 'string', description: '批次备注，例如“12月7日上午报工”' },
        lang: { type: 'string', description: 'OCR 语言，默认 chi_sim' },
        dataDir: { type: 'string', description: '可选：覆盖本地数据目录' },
      },
      required: ['imagePaths'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          batchId: { type: 'string' },
          status: { type: 'string' },
          summary: { type: 'object' },
          ocr: { type: 'object' },
          items: { type: 'array' },
          failedImages: { type: 'array' },
          instruction: { type: 'string' },
          error: { type: 'object' },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: value?.ok
            ? `已生成待确认批次 ${value.batchId}：识别 ${value.summary?.report || 0} 条报工、${value.summary?.material || 0} 条领料、${value.summary?.inspection || 0} 条巡检；异常 ${value.summary?.errorAnomalies || 0} 条。${value.instruction || ''}`
            : `扫描失败：${value?.error?.message || '未知错误'}`,
        },
      ],
    },
    async execute(args = {}) {
      try {
        const dataDir = dataDirOf(args);
        const conf = configOf(args);
        const expanded = expandImages(args.imagePaths);
        if (expanded.paths.length === 0 && expanded.invalid.length === 0) {
          return { ok: false, error: { code: 'NO_IMAGES', message: '没有提供可识别的照片路径' } };
        }
        const ocrResults = expanded.paths.length
          ? await recognizeImages(expanded.paths, { lang: args.lang || 'chi_sim', dataDir })
          : [];
        const defaultDate = args.date || localDateStamp();
        const documents = [];
        const failedImages = [...expanded.invalid];
        for (const result of ocrResults) {
          if (result.error) {
            failedImages.push({ path: result.sourcePath, error: result.error });
            continue;
          }
          const parsed = parseReportText(result.text, conf, {
            confidence: result.confidence,
            sourcePath: result.sourcePath,
            defaultDate,
          });
          documents.push(parsed);
        }
        const batch = createBatch(
          {
            title: args.title,
            images: ocrResults,
            failedImages,
            documents,
          },
          conf,
          dataDir,
        );
        return {
          ok: true,
          batchId: batch.id,
          status: batch.status,
          summary: batch.summary,
          ocr: ocrSummary(ocrResults),
          items: batch.items.slice(0, 30).map((item) => stripItem(item, false)),
          failedImages,
          instruction: `请用 report_batch_get 查看记录，确认或修正后调用 report_confirm（batchId=${batch.id}）。`,
        };
      } catch (error) {
        return { ok: false, error: { code: error.code || 'SCAN_FAILED', message: error.message } };
      }
    },
  });

  ctx.tools.register({
    name: 'report_batch_get',
    description: '查看待确认批次；不传 batchId 时列出最近的待确认批次。可查看 OCR 原文以核对识别错误。',
    parameters: {
      type: 'object',
      properties: {
        batchId: { type: 'string', description: '批次号；不传则列出 pending 批次' },
        includeRawText: { type: 'boolean', description: '是否返回 OCR 原文（截断 2000 字）' },
        dataDir: { type: 'string' },
      },
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, batches: { type: 'array' }, batch: { type: 'object' }, error: { type: 'object' } } },
      render: (_args, value) => [
        {
          type: 'text',
          text: value?.ok
            ? value.batch
              ? `批次 ${value.batch.id}（${value.batch.status}）：${value.batch.items.length} 条记录`
              : `共有 ${value.batches.length} 个待确认批次`
            : `读取失败：${value?.error?.message || '未知错误'}`,
        },
      ],
    },
    async execute(args = {}) {
      try {
        const dataDir = dataDirOf(args);
        if (!args.batchId) {
          const batches = listBatches(dataDir, { status: 'pending', limit: 20 }).map((batch) => ({
            batchId: batch.id,
            title: batch.title,
            createdAt: batch.createdAt,
            summary: batch.summary,
          }));
          return { ok: true, batches };
        }
        const batch = getBatch(dataDir, args.batchId);
        return {
          ok: true,
          batch: {
            ...batch,
            items: batch.items.map((item) => stripItem(item, Boolean(args.includeRawText))),
          },
        };
      } catch (error) {
        return { ok: false, error: { code: error.code || 'BATCH_READ_FAILED', message: error.message } };
      }
    },
  });

  ctx.tools.register({
    name: 'report_confirm',
    description:
      '确认或修正 OCR 结果后写入日报台账。逐条 approve/reject；可覆盖产品名、工序、数量、单位、日期、领料明细。没有 decision 的条目默认不写入，除非 confirmAll=true。',
    parameters: {
      type: 'object',
      properties: {
        batchId: { type: 'string' },
        confirmAll: { type: 'boolean', description: '为 true 时所有未单独处理的条目按 approve 写入' },
        decisions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              itemId: { type: 'string' },
              action: { type: 'string', enum: ['approve', 'reject'] },
              overrides: {
                type: 'object',
                properties: {
                  date: { type: 'string' },
                  productName: { type: 'string' },
                  process: { type: 'string' },
                  quantity: { type: 'number' },
                  unit: { type: 'string' },
                  worker: { type: 'string' },
                  machine: { type: 'string' },
                  orderNo: { type: 'string' },
                  materials: { type: 'array', items: { type: 'object' } },
                },
              },
            },
            required: ['itemId', 'action'],
          },
        },
        dataDir: { type: 'string' },
      },
      required: ['batchId'],
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, result: { type: 'object' }, error: { type: 'object' } } },
      render: (_args, value) => [
        {
          type: 'text',
          text: value?.ok
            ? value.result.alreadyConfirmed
              ? `批次 ${value.result.batchId} 已确认过，无需重复写入`
              : `已确认：通过 ${value.result.approved} 条，驳回 ${value.result.rejected} 条，新写入 ${value.result.written} 条（日期：${value.result.dates.join('、') || '无'}）`
            : `确认失败：${value?.error?.message || '未知错误'}`,
        },
      ],
    },
    async execute(args = {}) {
      try {
        if (!args.batchId) return { ok: false, error: { code: 'BATCH_ID_REQUIRED', message: 'batchId 不能为空' } };
        const dataDir = dataDirOf(args);
        const result = confirmBatch(dataDir, args.batchId, args.decisions, { confirmAll: Boolean(args.confirmAll) });
        return { ok: true, result };
      } catch (error) {
        return { ok: false, error: { code: error.code || 'CONFIRM_FAILED', message: error.message } };
      }
    },
  });

  ctx.tools.register({
    name: 'report_daily',
    description: '查看某天的已确认日报：报工数量汇总、领料明细、异常标记，并返回 Markdown 表格。',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD，缺省今天' },
        dataDir: { type: 'string' },
      },
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, report: { type: 'object' }, markdown: { type: 'string' }, error: { type: 'object' } } },
      render: (_args, value) => [
        {
          type: 'text',
          text: value?.ok
            ? `${value.date}：报工 ${value.report.counts.reportItems} 条，领料 ${value.report.counts.materialItems} 条，异常 ${value.report.counts.errorAnomalies} 条\n\n${value.markdown}`
            : `读取失败：${value?.error?.message || '未知错误'}`,
        },
      ],
    },
    async execute(args = {}) {
      try {
        const dataDir = dataDirOf(args);
        const conf = configOf(args);
        const date = args.date || localDateStamp();
        const report = buildDailyReport(dataDir, date, conf);
        return { ok: true, date, report, markdown: dailyMarkdown(report, conf) };
      } catch (error) {
        return { ok: false, error: { code: error.code || 'DAILY_FAILED', message: error.message } };
      }
    },
  });

  ctx.tools.register({
    name: 'report_export',
    description: '导出某天的 Markdown 日报和 CSV（UTF-8 BOM，Excel 直接打开），返回文件路径。',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD，缺省今天' },
        outDir: { type: 'string', description: '导出目录；缺省为数据目录/exports/日期' },
        dataDir: { type: 'string' },
      },
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, files: { type: 'object' }, error: { type: 'object' } } },
      render: (_args, value) => [
        {
          type: 'text',
          text: value?.ok
            ? `已导出：\n- Markdown: ${value.files.markdownFile}\n- CSV: ${value.files.csvFile}`
            : `导出失败：${value?.error?.message || '未知错误'}`,
        },
      ],
    },
    async execute(args = {}) {
      try {
        const dataDir = dataDirOf(args);
        const conf = configOf(args);
        const date = args.date || localDateStamp();
        const exported = exportDaily(dataDir, date, args.outDir, conf);
        return {
          ok: true,
          files: {
            date: exported.date,
            markdownFile: exported.markdownFile,
            csvFile: exported.csvFile,
            bytes: exported.bytes,
          },
          report: exported.report,
        };
      } catch (error) {
        return { ok: false, error: { code: error.code || 'EXPORT_FAILED', message: error.message } };
      }
    },
  });

  ctx.tools.register({
    name: 'report_config',
    description: '读取或更新车间字段映射配置（产品名/工序/数量/领料别名、产品映射表、必填字段、数量上限、OCR 置信度阈值）。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'set'], description: 'get 读取；set 合并写入' },
        patch: { type: 'object', description: 'set 时的配置补丁，例如 {"productMap":{"法兰盘A":"法兰盘 A 型"}}' },
        dataDir: { type: 'string' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, config: { type: 'object' }, configFile: { type: 'string' }, error: { type: 'object' } } },
      render: (_args, value) => [
        { type: 'text', text: value?.ok ? `配置${value.action === 'set' ? '已更新' : '如下'}：${value.configFile}` : `配置失败：${value?.error?.message || '未知错误'}` },
      ],
    },
    async execute(args = {}) {
      try {
        const dataDir = dataDirOf(args);
        if (args.action === 'get') {
          return { ok: true, action: 'get', config: loadConfig(dataDir), configFile: path.join(dataDir, 'config.json') };
        }
        if (!args.patch || typeof args.patch !== 'object' || Array.isArray(args.patch)) {
          return { ok: false, error: { code: 'INVALID_PATCH', message: 'patch 必须是对象' } };
        }
        const updated = saveConfig(dataDir, args.patch);
        return { ok: true, action: 'set', config: updated, configFile: path.join(dataDir, 'config.json') };
      } catch (error) {
        return { ok: false, error: { code: error.code || 'CONFIG_FAILED', message: error.message } };
      }
    },
  });
}

export { DEFAULT_CONFIG };

import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, localDateStamp, safeFileStem, toCsv } from './util.js';
import { readLedgerDay } from './store.js';

function sourceName(item) {
  return item.sourcePath ? path.basename(item.sourcePath) : '';
}

function round(value) {
  return Math.round((Number(value) + Number.EPSILON) * 1000) / 1000;
}

export function buildDailyReport(dataDir, date = localDateStamp(), config = {}) {
  const rows = readLedgerDay(dataDir, date);
  const reports = rows.filter((row) => row.kind === 'report');
  const materialsRows = rows.filter((row) => row.kind === 'material');
  const inspections = rows.filter((row) => row.kind === 'inspection');

  const totalsMap = new Map();
  const workerMap = new Map();
  for (const row of reports) {
    const key = [row.productName || '未命名', row.process || '未填工序'].join('|');
    if (!totalsMap.has(key)) {
      totalsMap.set(key, {
        productName: row.productName || '未命名',
        process: row.process || '未填工序',
        units: new Set(),
        quantity: 0,
        count: 0,
        sources: new Set(),
      });
    }
    const entry = totalsMap.get(key);
    if (row.unit) entry.units.add(row.unit);
    entry.quantity = round(entry.quantity + Number(row.quantity || 0));
    entry.count += 1;
    if (row.sourcePath) entry.sources.add(path.basename(row.sourcePath));
    const worker = row.worker || '未填';
    workerMap.set(worker, round((workerMap.get(worker) || 0) + Number(row.quantity || 0)));
  }

  const materialMap = new Map();
  for (const row of materialsRows) {
    for (const material of row.materials || []) {
      const key = [material.name || '未命名物料', material.spec || '', material.unit || ''].join('|');
      if (!materialMap.has(key)) {
        materialMap.set(key, {
          name: material.name || '未命名物料',
          spec: material.spec || '',
          unit: material.unit || '',
          quantity: 0,
          count: 0,
          sources: new Set(),
        });
      }
      const entry = materialMap.get(key);
      entry.quantity = round(entry.quantity + Number(material.quantity || 0));
      entry.count += 1;
      if (row.sourcePath) entry.sources.add(path.basename(row.sourcePath));
    }
  }

  const anomalies = [];
  for (const row of rows) {
    for (const anomaly of row.anomalies || []) {
      anomalies.push({
        code: anomaly.code,
        severity: anomaly.severity || 'warn',
        message: anomaly.message,
        itemId: row.id,
        source: sourceName(row),
      });
    }
  }

  return {
    date,
    generatedAt: new Date().toISOString(),
    counts: {
      records: rows.length,
      reportItems: reports.length,
      materialItems: materialsRows.length,
      inspectionItems: inspections.length,
      photos: new Set(rows.map((row) => row.sourcePath).filter(Boolean)).size,
      errorAnomalies: anomalies.filter((anomaly) => anomaly.severity === 'error').length,
      warnAnomalies: anomalies.filter((anomaly) => anomaly.severity === 'warn').length,
    },
    totals: [...totalsMap.values()]
      .map((row) => ({ ...row, unit: [...row.units].sort().join('/'), sources: [...row.sources].sort() }))
      .sort((a, b) => b.quantity - a.quantity),
    materials: [...materialMap.values()]
      .map((row) => ({ ...row, sources: [...row.sources].sort() }))
      .sort((a, b) => b.quantity - a.quantity),
    byWorker: [...workerMap.entries()].map(([worker, quantity]) => ({ worker, quantity })),
    anomalies,
    reports,
    materialRows: materialsRows,
    inspections: inspections.map((row) => ({
      itemId: row.id,
      date: row.date,
      source: sourceName(row),
      text: row.rawText,
      anomalies: row.anomalies || [],
    })),
  };
}

function mdCell(value) {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, '<br>')
    .trim();
}

export function dailyMarkdown(report, config = {}) {
  const lines = [];
  lines.push(`# 车间日报 ${report.date}`);
  lines.push('');
  lines.push(`生成时间：${report.generatedAt}`);
  lines.push('');
  lines.push('## 今日概览');
  lines.push('');
  lines.push('| 指标 | 数值 |');
  lines.push('| --- | ---: |');
  lines.push(`| 已确认记录 | ${report.counts.records} |`);
  lines.push(`| 报工条目 | ${report.counts.reportItems} |`);
  lines.push(`| 领料单 | ${report.counts.materialItems} |`);
  lines.push(`| 巡检表 | ${report.counts.inspectionItems} |`);
  lines.push(`| 来源照片 | ${report.counts.photos} |`);
  lines.push(`| 异常（错误/提醒） | ${report.counts.errorAnomalies} / ${report.counts.warnAnomalies} |`);
  lines.push('');

  lines.push('## 报工汇总');
  lines.push('');
  if (report.totals.length === 0) {
    lines.push('_今日暂无已确认报工记录。_');
  } else {
    lines.push('| 产品 | 工序 | 数量 | 单位 | 条目数 | 来源 |');
    lines.push('| --- | --- | ---: | --- | ---: | --- |');
    for (const row of report.totals) {
      lines.push(`| ${mdCell(row.productName)} | ${mdCell(row.process)} | ${row.quantity} | ${mdCell(row.unit)} | ${row.count} | ${mdCell((row.sources || []).join('<br>'))} |`);
    }
  }
  lines.push('');

  lines.push('## 领料明细');
  lines.push('');
  if (report.materials.length === 0) {
    lines.push('_今日暂无已确认领料记录。_');
  } else {
    lines.push('| 物料 | 规格 | 数量 | 单位 | 条目数 | 来源 |');
    lines.push('| --- | --- | ---: | --- | ---: | --- |');
    for (const row of report.materials) {
      lines.push(`| ${mdCell(row.name)} | ${mdCell(row.spec)} | ${row.quantity} | ${mdCell(row.unit)} | ${row.count} | ${mdCell((row.sources || []).join('<br>'))} |`);
    }
  }
  lines.push('');

  lines.push('## 异常标记');
  lines.push('');
  if (report.anomalies.length === 0) {
    lines.push('_无异常。_');
  } else {
    lines.push('| 级别 | 类型 | 说明 | 来源 |');
    lines.push('| --- | --- | --- | --- |');
    for (const anomaly of report.anomalies) {
      lines.push(`| ${mdCell(anomaly.severity)} | ${mdCell(anomaly.code)} | ${mdCell(anomaly.message)} | ${mdCell(anomaly.source)} |`);
    }
  }
  lines.push('');

  if (report.inspections.length) {
    lines.push('## 巡检表摘录');
    lines.push('');
    for (const inspection of report.inspections) {
      lines.push(`### ${inspection.source || inspection.itemId}`);
      lines.push('');
      lines.push('```text');
      lines.push(String(inspection.text || '').trim());
      lines.push('```');
      lines.push('');
    }
  }

  if (report.byWorker.length) {
    lines.push('## 按报工人');
    lines.push('');
    lines.push('| 报工人 | 数量合计 |');
    lines.push('| --- | ---: |');
    for (const row of report.byWorker) lines.push(`| ${mdCell(row.worker)} | ${row.quantity} |`);
    lines.push('');
  }

  lines.push('---');
  lines.push('');
  lines.push('由 `dsh-report-summarizer` 在本机生成；仅统计已确认记录。');
  lines.push('');
  return lines.join('\n');
}

export function dailyCsv(report) {
  const headers = ['日期', '类型', '产品', '工序', '数量', '单位', '物料', '规格', '报工人', '机台', '工单', '来源', '异常'];
  const rows = [];
  for (const row of report.reports) {
    rows.push({
      日期: row.date || report.date,
      类型: '报工',
      产品: row.productName || '',
      工序: row.process || '',
      数量: row.quantity ?? '',
      单位: row.unit || '',
      物料: '',
      规格: '',
      报工人: row.worker || '',
      机台: row.machine || '',
      工单: row.orderNo || '',
      来源: sourceName(row),
      异常: (row.anomalies || []).map((anomaly) => anomaly.code).join(';'),
    });
  }
  for (const row of report.materialRows) {
    for (const material of row.materials || []) {
      rows.push({
        日期: row.date || report.date,
        类型: '领料',
        产品: '',
        工序: '',
        数量: material.quantity ?? '',
        单位: material.unit || '',
        物料: material.name || '',
        规格: material.spec || '',
        报工人: '',
        机台: '',
        工单: '',
        来源: sourceName(row),
        异常: (row.anomalies || []).map((anomaly) => anomaly.code).join(';'),
      });
    }
  }
  for (const row of report.inspections) {
    rows.push({
      日期: row.date || report.date,
      类型: '巡检',
      产品: '',
      工序: '',
      数量: '',
      单位: '',
      物料: '',
      规格: '',
      报工人: '',
      机台: '',
      工单: '',
      来源: row.source,
      异常: (row.anomalies || []).map((anomaly) => anomaly.code).join(';'),
    });
  }
  return toCsv(headers, rows);
}

export function exportDaily(dataDir, date = localDateStamp(), outDir, config = {}) {
  const report = buildDailyReport(dataDir, date, config);
  const target = ensureDir(outDir ? path.resolve(outDir) : path.join(dataDir || '.', 'exports', date));
  const stem = safeFileStem(`车间日报-${date}`, 'report');
  const mdFile = path.join(target, `${stem}.md`);
  const csvFile = path.join(target, `${stem}.csv`);
  const markdown = dailyMarkdown(report, config);
  const csv = dailyCsv(report);
  fs.writeFileSync(mdFile, markdown, 'utf8');
  fs.writeFileSync(csvFile, csv, 'utf8');
  return {
    date,
    markdownFile: mdFile,
    csvFile,
    bytes: { markdown: Buffer.byteLength(markdown), csv: Buffer.byteLength(csv) },
    report,
  };
}

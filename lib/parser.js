import { compactCjkSpaces, normalizeText, parseDateFromText, parseNumber } from './util.js';

const UNIT_WORDS = [
  '根', '件', '个', '只', '套', '张', '片', '块', '箱', '包', '桶', '卷', '米', '公斤', '千克', '吨', '升',
  'kg', 'KG', 'Kg', 'g', 'G', 'm', 'M', 'L', 'l', 'pcs', 'PCS',
];
const UNIT_PATTERN = '根|件|个|只|套|张|片|块|箱|包|桶|卷|米|公斤|千克|吨|升|kg|KG|Kg|g|G|m|M|L|l|pcs|PCS';

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function aliasList(config, field) {
  const aliases = config?.fieldAliases?.[field];
  return Array.isArray(aliases) && aliases.length ? aliases.filter(Boolean) : [];
}

function allLabelAliases(config) {
  const pairs = [];
  for (const [field, aliases] of Object.entries(config?.fieldAliases || {})) {
    for (const alias of aliases || []) {
      if (alias && alias.length >= 1) pairs.push({ field, alias });
    }
  }
  return pairs.sort((a, b) => b.alias.length - a.alias.length);
}

export function normalizeValue(value) {
  return String(value ?? '')
    .replace(/\s+/g, '')
    .replace(/[：:]/g, '')
    .toLowerCase();
}

/**
 * 单行多标签解析：支持 "产品:法兰盘A 工序:CNC粗车 数量:120" 与单标签行。
 * 值会在下一个已知标签处截断，避免把 "报工人:李强机台:CNC-03" 读成 "李强机台"。
 */
export function extractLineFields(line, config) {
  const text = normalizeText(line);
  const aliases = allLabelAliases(config).filter((item) => item.field !== 'material');
  const matches = [];
  for (const { field, alias } of aliases) {
    const regex = new RegExp(escapeRegExp(alias), 'gi');
    let match;
    while ((match = regex.exec(text))) {
      matches.push({ field, alias, index: match.index, end: match.index + match[0].length });
    }
  }
  if (!matches.length) return null;
  matches.sort((a, b) => a.index - b.index || b.alias.length - a.alias.length);
  const deduped = [];
  for (const item of matches) {
    if (deduped.some((prev) => item.index >= prev.index && item.index < prev.end)) continue;
    deduped.push(item);
  }
  const fields = {};
  for (let i = 0; i < deduped.length; i += 1) {
    const current = deduped[i];
    const next = deduped[i + 1];
    let value = text.slice(current.end, next ? next.index : text.length);
    value = compactCjkSpaces(value.replace(/^\s*[:：]?\s*/, '').replace(/[,;，；]+$/, ''));
    if (!value) continue;
    if (fields[current.field] === undefined) fields[current.field] = value;
  }
  return Object.keys(fields).length ? fields : null;
}

export function extractLabeledFields(rawText, config) {
  const fields = {};
  for (const line of normalizeText(rawText).split('\n')) {
    const lineFields = extractLineFields(line, config);
    if (!lineFields) continue;
    for (const [field, value] of Object.entries(lineFields)) {
      if (fields[field] === undefined) fields[field] = value;
    }
  }
  return fields;
}

export function classifyDocument(rawText, config) {
  const text = normalizeText(rawText);
  const labeled = extractLabeledFields(text, config);
  const reportSignals = ['productName', 'process', 'quantity'].filter((field) => labeled[field] !== undefined).length;
  const hasTableHeader = text.split('\n').some((line) => {
    const header = buildHeaderMap(line, config);
    return Object.keys(header).length >= 2 && Object.values(header).includes('quantity');
  });
  const materialHits = (config?.documentKeywords?.materialDoc || []).filter((word) => text.includes(word)).length;
  const inspectionHits = (config?.documentKeywords?.inspectionDoc || []).filter((word) => text.includes(word)).length;
  const hasMaterialLine = aliasList(config, 'material').some((alias) =>
    new RegExp(`${escapeRegExp(alias)}\\s*[:：]`).test(text),
  );
  if (reportSignals >= 2 || hasTableHeader) return 'report';
  if (inspectionHits >= 1 && materialHits === 0) return 'inspection';
  if (materialHits >= 1 || (hasMaterialLine && reportSignals === 0)) return 'material';
  return 'report';
}

function isUnitToken(token) {
  return UNIT_WORDS.includes(String(token || '').replace(/[^\w\u4e00-\u9fff]/g, ''));
}

function splitQuantityUnit(value) {
  const text = String(value || '').trim();
  const match = text.match(/(-?\d+(?:\.\d+)?)\s*([^\d\s]{0,6})?/);
  if (!match) return { quantity: null, unit: '' };
  const quantity = Number(match[1]);
  let unit = (match[2] || '').trim();
  if (!isUnitToken(unit)) unit = '';
  return { quantity: Number.isFinite(quantity) ? quantity : null, unit };
}

export function mapFieldValue(value, map) {
  if (value === null || value === undefined || !map) return value;
  if (map[value] !== undefined) return map[value];
  const normalized = normalizeValue(value);
  for (const [key, mapped] of Object.entries(map)) {
    if (normalizeValue(key) === normalized) return mapped;
  }
  return value;
}

export function applyFieldMapping(record, config) {
  const out = { ...record };
  out.productName = mapFieldValue(out.productName, config?.productMap);
  out.process = mapFieldValue(out.process, config?.processMap);
  out.unit = mapFieldValue(out.unit, config?.unitMap);
  out.records = (out.records || []).map((row) => ({
    ...row,
    productName: mapFieldValue(row.productName, config?.productMap),
    process: mapFieldValue(row.process, config?.processMap),
    unit: mapFieldValue(row.unit, config?.unitMap),
  }));
  out.materials = (out.materials || []).map((material) => ({
    ...material,
    name: mapFieldValue(material.name, config?.materialMap),
    unit: mapFieldValue(material.unit, config?.unitMap),
  }));
  return out;
}

function extractSpec(name) {
  const match = String(name || '').match(/[Φφ]\s*\d+(?:\.\d+)?|M\d+(?:\.\d+)?/);
  return match ? match[0].replace(/\s+/g, '') : '';
}

function parseMaterialSegment(segment) {
  const text = segment.replace(/^[,，、;；\s]+/, '').replace(/[,，、;；\s]+$/, '').trim();
  if (!text) return [];
  const withUnit = [...text.matchAll(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${UNIT_PATTERN})`, 'gi'))];
  const rows = [];
  if (withUnit.length) {
    let lastEnd = 0;
    for (const match of withUnit) {
      const name = text.slice(lastEnd, match.index).replace(/^[,，、;；\s]+/, '').trim();
      const cleanName = compactCjkSpaces(name) || '未命名物料';
      rows.push({
        name: cleanName,
        spec: extractSpec(cleanName),
        quantity: Number(match[1]),
        unit: match[2],
        raw: text,
      });
      lastEnd = match.index + match[0].length;
    }
    return rows;
  }
  const bareNumbers = [...text.matchAll(/(?<![\wΦφ#.-])(\d+(?:\.\d+)?)(?![\w#-])/g)];
  if (bareNumbers.length) {
    const last = bareNumbers[bareNumbers.length - 1];
    const cleanName = compactCjkSpaces(text.slice(0, last.index).replace(/[,，、;；\s]+$/, '')) || '未命名物料';
    return [{
      name: cleanName,
      spec: extractSpec(cleanName),
      quantity: Number(last[1]),
      unit: '',
      raw: text,
    }];
  }
  const cleanName = compactCjkSpaces(text) || '未命名物料';
  return [{ name: cleanName, spec: extractSpec(cleanName), quantity: null, unit: '', raw: text }];
}

export function parseMaterials(rawText, config) {
  const text = normalizeText(rawText);
  const materialAliases = aliasList(config, 'material');
  if (!materialAliases.length) return [];
  const materials = [];
  for (const line of text.split('\n')) {
    const alias = materialAliases.find((word) => line.includes(word));
    if (!alias) continue;
    const idx = line.indexOf(alias);
    const after = line.slice(idx + alias.length);
    if (/^\s*(人|员|单|清单|明细|记录|日期|时间|部门)/.test(after)) continue;
    const body = after.replace(/^\s*[:：]?\s*/, '').trim();
    if (!body) continue;
    for (const segment of body.split(/[;；]+/)) {
      materials.push(...parseMaterialSegment(segment));
    }
  }
  return materials;
}

function buildHeaderMap(line, config) {
  const tokens = line.split(/\s+/).filter(Boolean);
  const map = {};
  const headers = config?.tableHeaders || {};
  tokens.forEach((token, index) => {
    for (const [field, aliases] of Object.entries(headers)) {
      if (!Array.isArray(aliases)) continue;
      if (aliases.some((alias) => token.includes(alias) || alias.includes(token))) {
        if (map[index] === undefined) map[index] = field;
      }
    }
  });
  return map;
}

function parseTableRow(line, headerMap) {
  const tokens = line.split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return null;
  let quantity = null;
  let unit = '';
  let quantityIndex = -1;
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const parsed = splitQuantityUnit(tokens[i]);
    if (parsed.quantity !== null && /^\d/.test(tokens[i])) {
      quantity = parsed.quantity;
      unit = parsed.unit;
      quantityIndex = i;
      break;
    }
  }
  if (quantity === null || quantityIndex < 0) return null;
  if (quantityIndex === 0) return null;
  if (!unit && tokens[quantityIndex + 1] && isUnitToken(tokens[quantityIndex + 1])) unit = tokens[quantityIndex + 1];
  const before = tokens.slice(0, quantityIndex);
  // 产品名可能带空格（如“法兰盘 A”），因此从右侧取工序：最后一个 token；
  // 若倒数第二个是英文/数字（如“CNC 粗车”），工序取最后两个 token。
  let processTokens = before.length ? [before[before.length - 1]] : [];
  const prevToken = before.length >= 2 ? before[before.length - 2] : '';
  const lastToken = before.length ? before[before.length - 1] : '';
  const isProcessCode = prevToken.length >= 2 && /^[A-Za-z][A-Za-z0-9#_.-]*$/.test(prevToken);
  if (isProcessCode && /[\u4e00-\u9fff]/.test(lastToken)) {
    processTokens = [prevToken, lastToken];
  }
  const productName = before.slice(0, before.length - processTokens.length).join(' ');
  return { productName: compactCjkSpaces(productName), process: compactCjkSpaces(processTokens.join(' ')), quantity, unit };
}

function makeRecord(fields, defaults, raw) {
  const parsedQty = splitQuantityUnit(fields.quantity || '');
  return {
    productName: compactCjkSpaces(fields.productName || ''),
    process: compactCjkSpaces(fields.process || ''),
    quantity: parsedQty.quantity,
    unit: compactCjkSpaces(fields.unit || parsedQty.unit || ''),
    worker: compactCjkSpaces(fields.worker || defaults.worker || ''),
    machine: compactCjkSpaces(fields.machine || defaults.machine || ''),
    orderNo: compactCjkSpaces(fields.orderNo || defaults.orderNo || ''),
    date: parseDateFromText(fields.date || defaults.date, defaults.date),
    raw,
  };
}

export function parseReportText(rawText, config, meta = {}) {
  const text = normalizeText(rawText);
  const docType = classifyDocument(text, config);
  const labeled = extractLabeledFields(text, config);
  const defaultDate = parseDateFromText(labeled.date || text, meta.defaultDate);
  const defaults = { worker: labeled.worker || '', machine: labeled.machine || '', orderNo: labeled.orderNo || '', date: defaultDate };
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const records = [];
  let headerMap = null;
  let current = null;

  const pushCurrent = () => {
    if (current && (current.productName || current.process || current.quantity !== null)) records.push(current);
    current = null;
  };

  for (const line of lines) {
    if (aliasList(config, 'material').some((alias) => line.includes(alias))) {
      pushCurrent();
      headerMap = null;
      continue;
    }
    const header = buildHeaderMap(line, config);
    if (Object.keys(header).length >= 2 && Object.values(header).includes('quantity')) {
      pushCurrent();
      headerMap = header;
      continue;
    }
    if (headerMap) {
      const row = parseTableRow(line, headerMap);
      if (row) {
        records.push(makeRecord(row, defaults, line));
        continue;
      }
      headerMap = null;
    }

    const fields = extractLineFields(line, config);
    if (fields?.productName) {
      pushCurrent();
      current = makeRecord(fields, defaults, line);
      if (fields.quantity !== undefined) pushCurrent();
      continue;
    }
    if (current) {
      let touched = false;
      for (const field of ['process', 'worker', 'machine', 'orderNo', 'date']) {
        if (fields?.[field] !== undefined && !current[field]) {
          current[field] = fields[field];
          touched = true;
        }
      }
      if (fields?.quantity !== undefined) {
        const parsedQty = splitQuantityUnit(fields.quantity);
        current.quantity = parsedQty.quantity;
        current.unit = fields.unit || parsedQty.unit || current.unit;
        touched = true;
      } else if (fields?.unit !== undefined) {
        current.unit = fields.unit;
        touched = true;
      }
      if (touched) {
        current.raw += `\n${line}`;
        if (fields?.quantity !== undefined) pushCurrent();
        continue;
      }
    }
    if (fields && (fields.process || fields.quantity)) {
      pushCurrent();
      const record = makeRecord(fields, defaults, line);
      records.push(record);
    }
  }
  pushCurrent();

  if (records.length === 0 && docType === 'report') {
    const fields = extractLineFields(text.replace(/\n/g, ' '), config);
    if (fields) records.push(makeRecord(fields, defaults, text));
  }

  const materials = docType === 'material' || aliasList(config, 'material').some((alias) => text.includes(alias))
    ? parseMaterials(text, config)
    : [];
  const merged = applyFieldMapping(
    {
      docType,
      date: defaultDate,
      worker: defaults.worker,
      machine: defaults.machine,
      orderNo: defaults.orderNo,
      records,
      materials,
      rawText: text,
      confidence: meta.confidence ?? null,
      sourcePath: meta.sourcePath || '',
    },
    config,
  );
  merged.anomalies = detectAnomalies(merged, config);
  return merged;
}

export function detectAnomalies(parsed, config) {
  const anomalies = [];
  const required = config?.requiredFields || [];
  const maxQuantity = Number(config?.maxQuantity ?? 100000);
  const minConfidence = Number(config?.minOcrConfidence ?? 60);
  const seen = new Map();

  if (parsed.confidence !== null && parsed.confidence !== undefined && parsed.confidence < minConfidence) {
    anomalies.push({ code: 'low_ocr_confidence', severity: 'warn', message: `OCR 置信度 ${parsed.confidence} 低于阈值 ${minConfidence}，请核对原图` });
  }
  if (parsed.docType === 'report' && parsed.records.length === 0) {
    anomalies.push({ code: 'no_report_record', severity: 'error', message: '未从照片中识别出报工记录' });
  }

  parsed.records.forEach((record, index) => {
    for (const field of required) {
      if (record[field] === undefined || record[field] === null || record[field] === '') {
        anomalies.push({ code: `missing_${field}`, severity: 'error', message: `第 ${index + 1} 条记录缺少${fieldLabel(field)}`, recordIndex: index });
      }
    }
    if (record.quantity === null || record.quantity === undefined) {
      anomalies.push({ code: 'missing_quantity', severity: 'error', message: `第 ${index + 1} 条记录数量无法识别`, recordIndex: index });
    } else if (!(record.quantity > 0)) {
      anomalies.push({ code: 'invalid_quantity', severity: 'error', message: `第 ${index + 1} 条记录数量应大于 0`, recordIndex: index });
    } else if (record.quantity > maxQuantity) {
      anomalies.push({ code: 'quantity_over_limit', severity: 'error', message: `第 ${index + 1} 条记录数量 ${record.quantity} 超过上限 ${maxQuantity}`, recordIndex: index });
    }
    const key = [record.date, record.productName, record.process, record.quantity].join('|');
    if (seen.has(key)) {
      anomalies.push({ code: 'duplicate_record', severity: 'warn', message: `第 ${index + 1} 条记录与第 ${seen.get(key) + 1} 条重复（同日期/产品/工序/数量）`, recordIndex: index });
    } else {
      seen.set(key, index);
    }
  });

  parsed.materials.forEach((material, index) => {
    if (material.quantity === null || material.quantity === undefined) {
      anomalies.push({ code: 'material_quantity_missing', severity: 'warn', message: `第 ${index + 1} 条领料缺少数量`, materialIndex: index });
    } else if (material.quantity <= 0) {
      anomalies.push({ code: 'material_quantity_invalid', severity: 'warn', message: `第 ${index + 1} 条领料数量应大于 0`, materialIndex: index });
    }
  });

  if (parsed.docType === 'material' && parsed.materials.length === 0) {
    anomalies.push({ code: 'no_material_record', severity: 'error', message: '识别为领料单，但未解析出物料明细' });
  }
  return anomalies;
}

export function fieldLabel(field) {
  const labels = { productName: '产品名', process: '工序', quantity: '数量', date: '日期', worker: '报工人', unit: '单位' };
  return labels[field] || field;
}

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const PACKAGE_NAME = 'dsh-report-summarizer';

export function resolveDataDir(explicit) {
  if (explicit && String(explicit).trim()) return path.resolve(String(explicit));
  if (process.env.DSH_WORKSHOP_DATA_DIR) return path.resolve(process.env.DSH_WORKSHOP_DATA_DIR);
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(home, 'storages', 'dsh-report-summarizer');
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(file, value) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

export function appendJsonl(file, rows) {
  ensureDir(path.dirname(file));
  const text = rows.map((row) => JSON.stringify(row)).join('\n');
  if (text) fs.appendFileSync(file, `${text}\n`, 'utf8');
  return file;
}

export function readJsonl(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function localDateStamp(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function nowIso() {
  return new Date().toISOString();
}

export function normalizeText(input) {
  let text = String(input ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 65248))
    .replace(/[Ａ-Ｚａ-ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 65248))
    .replace(/[：]/g, ':')
    .replace(/[，、]/g, ',')
    .replace(/[；]/g, ';')
    .replace(/[．]/g, '.')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/[－—–]/g, '-')
    .replace(/[　]/g, ' ');
  // 保留词间空格给表格行使用；字段值在 compactCjkSpaces 里再压缩汉字间空格。
  return text
    .split(/\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line, index, lines) => line || (index > 0 && lines[index - 1]))
    .join('\n')
    .trim();
}

/** 只压缩汉字之间的空格（Tesseract 逐字分词造成），保留英文/数字与汉字之间的分隔。 */
export function compactCjkSpaces(value) {
  return String(value ?? '')
    .replace(/([\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff])/g, '$1')
    .replace(/([\u4e00-\u9fff])[ \t]+(?=[:;,.])/g, '$1')
    .replace(/([:;,.])\s+(?=[\u4e00-\u9fff])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseDateFromText(text, fallback = localDateStamp()) {
  const source = normalizeText(text);
  let match = source.match(/(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?/);
  if (!match) {
    match = source.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    if (match) {
      const year = new Date().getFullYear();
      return `${year}-${String(Number(match[1])).padStart(2, '0')}-${String(Number(match[2])).padStart(2, '0')}`;
    }
    return fallback;
  }
  return `${match[1]}-${String(Number(match[2])).padStart(2, '0')}-${String(Number(match[3])).padStart(2, '0')}`;
}

export function parseNumber(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value)
    .replace(/,/g, '')
    .replace(/[约大概]\s*/g, '')
    .trim();
  const match = text.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const num = Number(match[0]);
  return Number.isFinite(num) ? num : null;
}

export function escapeCsv(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function toCsv(headers, rows) {
  const lines = [headers.map(escapeCsv).join(',')];
  for (const row of rows) lines.push(headers.map((h) => escapeCsv(row[h])).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function safeFileStem(text, fallback = 'report') {
  return String(text || fallback)
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .slice(0, 80) || fallback;
}

export function hashFile(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

export function isImageFile(file) {
  return /\.(png|jpe?g|bmp|webp|tiff?)$/i.test(String(file));
}

export function assertFile(file, label = 'file') {
  const resolved = path.resolve(String(file));
  if (!fs.existsSync(resolved)) {
    const err = new Error(`${label} 不存在: ${resolved}`);
    err.code = 'ENOENT_INPUT';
    throw err;
  }
  return resolved;
}

export function deepMerge(base, extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return base;
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && base[key] && typeof base[key] === 'object') {
      out[key] = deepMerge(base[key], value);
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

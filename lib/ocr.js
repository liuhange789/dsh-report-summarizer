import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createWorker } from 'tesseract.js';
import { ensureDir, isImageFile, resolveDataDir } from './util.js';

const require = createRequire(import.meta.url);
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

export function resolveTessdataDir() {
  if (process.env.DSH_TESSDATA_DIR) {
    const dir = path.resolve(process.env.DSH_TESSDATA_DIR);
    if (fs.existsSync(dir)) return dir;
  }
  try {
    const entry = require.resolve('@tesseract.js-data/chi_sim');
    const base = path.dirname(entry);
    for (const candidate of ['4.0.0_best_int', '4.0.0']) {
      const dir = path.join(base, candidate);
      if (fs.existsSync(path.join(dir, 'chi_sim.traineddata.gz'))) return dir;
    }
  } catch {
    // 语言包不存在时继续尝试本地 assets。
  }
  const local = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'assets', 'tessdata');
  if (fs.existsSync(local)) return local;
  const err = new Error('找不到本地 chi_sim 语言数据：请安装 @tesseract.js-data/chi_sim 或设置 DSH_TESSDATA_DIR');
  err.code = 'E_TESSDATA_MISSING';
  throw err;
}

function resolveCorePath() {
  try {
    return path.dirname(require.resolve('tesseract.js-core/package.json'));
  } catch {
    return undefined;
  }
}

function validateImage(file) {
  const resolved = path.resolve(String(file));
  if (!fs.existsSync(resolved)) return { path: resolved, error: '文件不存在' };
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) return { path: resolved, error: '不是文件' };
  if (!isImageFile(resolved)) return { path: resolved, error: '不支持的图片格式（支持 png/jpg/jpeg/bmp/webp/tif）' };
  if (stat.size > MAX_IMAGE_BYTES) return { path: resolved, error: `图片超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)}MB 上限` };
  return { path: resolved, size: stat.size };
}

export async function recognizeImages(imagePaths, options = {}) {
  const images = (Array.isArray(imagePaths) ? imagePaths : [imagePaths]).filter(Boolean).map(validateImage);
  const results = [];
  const valid = images.filter((item) => !item.error);
  for (const item of images.filter((entry) => entry.error)) {
    results.push({ sourcePath: item.path, text: '', confidence: null, error: item.error, durationMs: 0 });
  }
  if (valid.length === 0) return results;

  const lang = options.lang || 'chi_sim';
  const langPath = `${resolveTessdataDir()}${path.sep}`;
  const cachePath = ensureDir(options.cachePath || path.join(resolveDataDir(options.dataDir), 'cache', 'tesseract'));
  const started = Date.now();
  let worker;
  try {
    const workerOptions = {
      langPath,
      gzip: true,
      cachePath,
      corePath: resolveCorePath(),
    };
    if (typeof options.logger === 'function') workerOptions.logger = options.logger;
    if (typeof options.errorHandler === 'function') workerOptions.errorHandler = options.errorHandler;
    worker = await createWorker(lang, 1, workerOptions);
  } catch (error) {
    for (const item of valid) {
      results.push({
        sourcePath: item.path,
        text: '',
        confidence: null,
        error: `OCR 引擎初始化失败: ${error.message}`,
        durationMs: Date.now() - started,
      });
    }
    return results;
  }

  for (const item of valid) {
    const imageStarted = Date.now();
    try {
      const { data } = await worker.recognize(item.path);
      results.push({
        sourcePath: item.path,
        text: data.text || '',
        confidence: typeof data.confidence === 'number' ? Math.round(data.confidence * 10) / 10 : null,
        error: null,
        durationMs: Date.now() - imageStarted,
        bytes: item.size,
      });
    } catch (error) {
      results.push({
        sourcePath: item.path,
        text: '',
        confidence: null,
        error: `识别失败: ${error.message}`,
        durationMs: Date.now() - imageStarted,
        bytes: item.size,
      });
    }
  }
  try {
    await worker.terminate();
  } catch {
    // 终止失败不影响已完成的识别结果。
  }
  return results;
}

export function ocrSummary(results) {
  return {
    images: results.length,
    succeeded: results.filter((item) => !item.error).length,
    failed: results.filter((item) => item.error).length,
    totalDurationMs: results.reduce((sum, item) => sum + (item.durationMs || 0), 0),
    engine: 'tesseract.js',
  };
}

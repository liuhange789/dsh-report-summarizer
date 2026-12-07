import fs from 'node:fs';
import path from 'node:path';
import { deepMerge, ensureDir, readJson, resolveDataDir, writeJsonAtomic } from './util.js';

export const DEFAULT_CONFIG = {
  fieldAliases: {
    productName: ['产品', '品名', '产品名', '零件', '工件', '加工件'],
    process: ['工序', '工艺', '加工工序', '作业'],
    quantity: ['数量', '报工数', '完工数', '产出', '完成数', '件数'],
    unit: ['单位', '计量单位'],
    material: ['领料', '领料物料', '材料', '用料', '领材', '领导', '领科', '领科物料'],
    worker: ['员工', '工人', '报工人', '姓名', '操作员', '作业员'],
    machine: ['机台', '设备', '机床', '机号'],
    date: ['日期', '生产日期', '报工日期'],
    orderNo: ['单号', '工单', '工单号', '任务单', '订单号'],
  },
  productMap: {},
  processMap: {},
  materialMap: {},
  unitMap: {},
  requiredFields: ['productName', 'process', 'quantity'],
  maxQuantity: 100000,
  minOcrConfidence: 60,
  tableHeaders: {
    productName: ['产品', '品名', '零件'],
    process: ['工序', '工艺'],
    quantity: ['数量', '报工数', '完工数'],
    unit: ['单位'],
  },
  documentKeywords: {
    materialDoc: ['领料单', '领料', '领材', '出库', '领用'],
    inspectionDoc: ['巡检', '点检', '检查表', '检查项', '温度'],
  },
};

export function configPath(dataDir) {
  return path.join(resolveDataDir(dataDir), 'config.json');
}

export function loadConfig(dataDir) {
  const file = configPath(dataDir);
  const raw = readJson(file, {});
  return deepMerge(DEFAULT_CONFIG, raw && typeof raw === 'object' ? raw : {});
}

export function saveConfig(dataDir, patch) {
  const dir = resolveDataDir(dataDir);
  ensureDir(dir);
  const merged = deepMerge(loadConfig(dir), patch || {});
  writeJsonAtomic(path.join(dir, 'config.json'), merged);
  return merged;
}

export function configExists(dataDir) {
  return fs.existsSync(configPath(dataDir));
}

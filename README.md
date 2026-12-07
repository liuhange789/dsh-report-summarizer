# 车间报工日报汇总 · dsh-report-summarizer

把微信群里的报工照片、领料单照片、纸质巡检表照片批量拖进来，在本机 OCR，按你配置的工厂字段整理成结构化日报。**图片不出本机。**

## 它解决什么

车间每天在群里发几十张手写/打印报工单，晚上要有人一张张抄进 Excel：

- 产品名、工序、数量散在不同格式的单子上；
- 领料物料和报工数量对不上，月底才发现；
- 巡检表是纸质的，拍照后没人愿意再录一遍。

这个插件把「拍照 → 识别 → 待确认 → 日报」串起来，识别结果先不落账，必须由你勾选或修正后才写入日报。

## 三步用法

1. **扫描**：把照片路径交给 `report_ocr_scan`。插件用本地 Tesseract 识别，生成一批 `pending` 记录。
2. **确认**：`report_batch_get` 查看待确认记录；`report_confirm` 逐条 `approve` / `reject`，可直接覆盖产品名、工序、数量、日期等字段。
3. **出报表**：`report_daily` 查看当日汇总，`report_export` 导出 Markdown 表格和 CSV。

确认后的记录按天追加到 `$DSH_HOME/storages/dsh-report-summarizer/ledger/YYYY-MM-DD.jsonl`，重复确认同一批不会重复入账。

## 字段映射

在数据目录（默认 `$DSH_HOME/storages/dsh-report-summarizer/`）放 `config.json`：

```json
{
  "fieldAliases": {
    "productName": ["产品", "品名", "零件"],
    "process": ["工序", "工艺"],
    "quantity": ["数量", "报工数"],
    "material": ["领料", "领材", "领导"]
  },
  "productMap": { "法兰盘A": "法兰盘 A 型" },
  "processMap": { "CNC粗车": "CNC 粗车" },
  "materialMap": { "45#钢 棒料": "45# 钢棒料" },
  "requiredFields": ["productName", "process", "quantity"],
  "maxQuantity": 100000,
  "minOcrConfidence": 60
}
```

`领导` 这类 Tesseract 常见误识别已经内置为别名，也可以在 `fieldAliases` 里继续补。

## 工具

| 工具 | 作用 |
| --- | --- |
| `report_ocr_scan` | 批量识别照片，生成待确认批次 |
| `report_batch_get` | 查看批次与待确认记录 |
| `report_confirm` | 勾选/修正后写入日报台账 |
| `report_daily` | 汇总某天的报工数量、领料明细、异常标记 |
| `report_export` | 导出 Markdown + CSV |

## 本地与隐私

- OCR 使用本地 `tesseract.js` + 随包安装的 `chi_sim` 语言数据，识别过程不发起网络请求。
- 图片只读取路径，不复制到云端；照片归档能力由同包的巡店插件负责。
- 所有台账都在本机 `$DSH_HOME` 下，可用 `DSH_HOME` 或 `DSH_WORKSHOP_DATA_DIR` 改变位置。

## 安装

```bash
dsh plugin --profile web add dsh-report-summarizer
```

## 已知边界

- 手写体、严重反光、低分辨率照片的识别率取决于原图质量；低置信度记录会被标为异常，请人工确认。
- 一张照片里有多个产品块时按行解析；复杂合并单元格表格建议先裁成单块再拍。

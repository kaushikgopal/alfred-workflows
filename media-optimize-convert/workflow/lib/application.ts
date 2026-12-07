import { executeBatch, type ExecutionResult } from "./engine.ts";
import { executePdfBatch, type PdfBatchResult } from "./pdf.ts";
import { planBatch, type OperationConfig, type PlannedItem } from "./planner.ts";
import { probeMediaBatch, type MediaInfo } from "./probe.ts";
import type { AvailableTools } from "./tools.ts";

export type BatchRun =
  | {
      readonly kind: "pdf";
      readonly items: MediaInfo[];
      readonly plans: PlannedItem[];
      readonly result: PdfBatchResult;
    }
  | {
      readonly kind: "items";
      readonly items: MediaInfo[];
      readonly plans: PlannedItem[];
      readonly results: ExecutionResult[];
    };

export async function runBatch(
  paths: readonly string[],
  config: OperationConfig,
  tools: AvailableTools,
  dryRunMeasure: boolean,
  existsFn: (candidate: string) => boolean,
): Promise<BatchRun> {
  const items = await probeMediaBatch(paths, tools);
  const plans = planBatch(items, config, tools, existsFn);

  if (config.mode === "convert" && config.targetFormat === "pdf") {
    return {
      kind: "pdf",
      items,
      plans,
      result: await executePdfBatch(plans, config, tools, dryRunMeasure),
    };
  }

  return {
    kind: "items",
    items,
    plans,
    results: await executeBatch(plans, config, tools, dryRunMeasure),
  };
}

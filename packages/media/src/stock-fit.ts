import { parseAspectRatio, readProjectManifest, type BrollLayout } from "@shilp/core";
import type { SearchStockOptions, StockOrientation } from "./stock.js";

// Allow small differences from rounding or encoding, e.g. 478x850 vs 9:16.
const MIN_VISIBLE_FRACTION = 0.95;

export function stockTargetRatio(frameRatio: number, layout: BrollLayout): number | undefined {
  if (layout === "card") return undefined;
  if (layout === "split") {
    // The compositor stacks portrait frames and puts landscape frames side by side.
    return frameRatio <= 1 ? frameRatio * 2 : frameRatio / 2;
  }
  return frameRatio;
}

export async function stockSearchRatio(options: SearchStockOptions): Promise<number | undefined> {
  const aspect = options.aspect?.trim().toLowerCase() ?? (options.workspaceDir ? "source" : undefined);
  if (aspect === undefined) return undefined;

  let ratio: number;
  if (aspect === "source") {
    if (!options.workspaceDir) throw new Error("Stock search with aspect 'source' requires a workspace.");
    const { metadata } = await readProjectManifest(options.workspaceDir);
    ratio = metadata.width / metadata.height;
  } else {
    ratio = parseAspectRatio(aspect, 1, 1).ratio;
  }
  return stockTargetRatio(ratio, options.layout ?? "cutaway");
}

export function visibleFraction(width: number, height: number, ratio: number): number {
  const assetRatio = width / height;
  return Math.min(assetRatio / ratio, ratio / assetRatio);
}

export function matchesStockFrame(
  width: number,
  height: number,
  ratio: number | undefined,
  orientation: StockOrientation = "any",
): boolean {
  if (ratio === undefined && orientation === "any") return true;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return false;
  if (orientation === "vertical" && height <= width) return false;
  if (orientation === "horizontal" && width <= height) return false;
  return ratio === undefined || visibleFraction(width, height, ratio) >= MIN_VISIBLE_FRACTION;
}

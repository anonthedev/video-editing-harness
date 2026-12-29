import { z } from "zod";

const timing = {
  atMs: z.number().int().min(0).max(60000).optional()
    .describe("Earliest start in milliseconds from the start of the clip. Defaults to immediately after the previous action."),
};
const target = {
  ...timing,
  selector: z.string().trim().min(1).max(512)
    .describe("Unique CSS selector from the image preview's controls."),
};

export const WebCaptureActionSchema = z.discriminatedUnion("type", [
  z.object({
    ...target,
    type: z.literal("type"),
    text: z.string().min(1).max(256).regex(/^[^\r\n]+$/).describe("Public demo text only. Replaces the field contents one character at a time."),
    delayMs: z.number().int().min(20).max(1000).optional().describe("Delay between characters (default 85 ms)."),
  }).strict(),
  z.object({ ...target, type: z.literal("click") }).strict(),
  z.object({
    ...timing,
    type: z.literal("clickAt"),
    x: z.number().int().nonnegative().describe("Viewport X in CSS pixels for a custom control without a selector."),
    y: z.number().int().nonnegative().describe("Viewport Y in CSS pixels. Divide coordinates from a 2x screenshot by two."),
  }).strict(),
  z.object({
    ...timing,
    type: z.literal("waitFor"),
    selector: target.selector.optional(),
    text: z.string().trim().min(1).max(256).optional()
      .describe("Exact visible result text, or text within the selected element when selector is provided."),
    holdMs: z.number().int().min(0).max(60000).optional()
      .describe("Keep the result on screen before continuing (default 1000 ms)."),
  }).strict(),
  z.object({ ...target, type: z.literal("hover") }).strict(),
  z.object({
    ...target,
    type: z.literal("press"),
    key: z.enum(["Enter", "Tab", "Escape", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Space"]),
  }).strict(),
  z.object({
    ...target,
    type: z.literal("select"),
    label: z.string().min(1).max(256),
  }).strict(),
  z.object({
    ...timing,
    type: z.literal("scroll"),
    scrollPx: z.number().int().min(-50000).max(50000),
    durationMs: z.number().int().positive().max(60000),
  }).strict(),
]).refine(
  (action) => action.type !== "waitFor" || Boolean(action.selector || action.text),
  "waitFor requires selector or text.",
);

export const WebCaptureActionsSchema = z.array(WebCaptureActionSchema).min(1).max(32);
export type WebCaptureAction = z.infer<typeof WebCaptureActionSchema>;

import { z } from "zod";
import { RECORDER_NOTE_CODES, type RecorderMessage } from "../agent/recorder-messages.ts";

/**
 * Checks what the in-page recorder sent. The page being recorded is not trusted: its scripts run
 * beside the recorder, so a message is data with limits, and everything else is dropped.
 */
const coordinate = z.number().finite().min(-100_000).max(100_000);
const point = z.object({ x: coordinate, y: coordinate });
const target = z.object({
  selector: z.string().min(1).max(1000),
  confidence: z.enum(["high", "medium", "low"]),
  name: z.string().max(100).nullable(),
  tag: z.string().max(100),
});
const count = z.number().int().min(0).max(1_000_000);
const motion = z.object({
  animations: count,
  endless: count,
  scroll: count,
  pixels: count,
  elements: z.array(z.string().max(200)).max(5),
  settled: z.boolean(),
});

const marks = z.array(z.string().min(1).max(300)).max(400);

const messageSchema: z.ZodType<RecorderMessage> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("document"), url: z.url({ protocol: /^https?$/ }).max(8000) }),
  z.object({ type: z.literal("leaving"), after: count, marks }),
  z.object({ type: z.literal("loaded"), motion, marks }),
  z.object({
    type: z.literal("click"),
    target,
    button: z.enum(["left", "right", "middle"]),
    clickCount: z.number().int().min(1).max(3),
    position: point.optional(),
  }),
  z.object({ type: z.literal("hover"), target, motion }),
  z.object({ type: z.literal("fill"), target, value: z.string().max(10_000).nullable() }),
  z.object({ type: z.literal("press"), key: z.string().min(1).max(60) }),
  z.object({
    type: z.literal("wheel"),
    target: target.nullable(),
    deltaX: z.number().int(),
    deltaY: z.number().int(),
    steps: z.number().int().min(1).max(100),
    interval: z.number().int().min(0).max(1000),
    position: point.optional(),
  }),
  z.object({
    type: z.literal("settled"),
    motion,
    late: z
      .object({ after: z.number().int().min(0).max(60_000), appeared: target.nullable() })
      .optional(),
  }),
  z.object({
    type: z.literal("note"),
    code: z.enum(RECORDER_NOTE_CODES),
    detail: z.string().max(200).optional(),
  }),
]);

export function parseRecorderMessage(value: unknown): RecorderMessage | null {
  const result = messageSchema.safeParse(value);
  return result.success ? result.data : null;
}

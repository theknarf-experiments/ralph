import { z } from "zod";

// --- CLI ---

export const CliOpts = z.object({
  hours: z.number(),
  prompt: z.string(),
  check: z.string().optional(),
  resume: z.boolean().optional(),
});
export type CliOpts = z.infer<typeof CliOpts>;

// --- Database ---

export const RunRow = z.object({
  id: z.number(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
  prompt_file: z.string(),
  hours: z.number(),
  session_id: z.string().nullable(),
  iterations: z.number(),
  status: z.string(),
  project: z.string().nullable(),
  pid: z.number().nullable(),
  tmux_session: z.string().nullable(),
  tmux_window: z.string().nullable(),
  tmux_pane: z.string().nullable(),
});
export type RunRow = z.infer<typeof RunRow>;

export const EventRow = z.object({
  id: z.number(),
  run_id: z.number(),
  iteration: z.number(),
  timestamp: z.string(),
  type: z.string(),
  detail: z.string().nullable(),
});
export type EventRow = z.infer<typeof EventRow>;

export const SessionIdRow = z.object({
  session_id: z.string(),
});

export const RunStatusCheck = z.object({
  status: z.string(),
});

// --- Stream JSON ---

export const ContentBlock = z.object({
  type: z.string(),
  name: z.string().optional(),
  input: z.record(z.any()).optional(),
  text: z.string().optional(),
});

export const AssistantEvent = z.object({
  type: z.literal("assistant"),
  session_id: z.string().optional(),
  message: z.object({
    content: z.array(ContentBlock).default([]),
  }),
});

export const ResultEvent = z.object({
  type: z.literal("result"),
  session_id: z.string().optional(),
  result: z.string().default(""),
});

export const BaseEvent = z.object({
  type: z.string(),
  session_id: z.string().optional(),
});

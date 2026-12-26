import { z } from "zod/v4";

export const massSnapSettingsDefault = {
  enabled: false,
  min: 1,
  max: 1,
  activatePctMin: 100,
  activatePctMax: 100,
  maxMassSnapsEnabled: false,
  maxMassSnapsMin: 1,
  maxMassSnapsMax: 2,
  ignoreRowsEnabled: false,
  ignoreRowsPerBatch: 210,
  directoryPath: "",
  selectAtRandom: false,
  addLink: false,
  linkUrl: "",
  linkCardDragPixels: null,
  caption: "",
};

export const massSnapSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  min: z.number().int().min(1).default(1),
  max: z.number().int().min(1).default(1),
  activatePctMin: z.number().int().min(0).max(100).default(100),
  activatePctMax: z.number().int().min(0).max(100).default(100),
  maxMassSnapsEnabled: z.boolean().default(false),
  maxMassSnapsMin: z.number().int().min(0).default(1),
  maxMassSnapsMax: z.number().int().min(0).default(2),
  ignoreRowsEnabled: z.boolean().default(false),
  ignoreRowsPerBatch: z.number().int().min(200).max(6000).default(210),
  directoryPath: z.string().max(4096).default(""),
  selectAtRandom: z.boolean().default(false),
  addLink: z.boolean().default(false),
  linkUrl: z.string().max(2048).default(""),
  linkCardDragPixels: z.number().int().min(1).max(9999).nullable().default(null),
  caption: z.string().default(""),
}).default(massSnapSettingsDefault);

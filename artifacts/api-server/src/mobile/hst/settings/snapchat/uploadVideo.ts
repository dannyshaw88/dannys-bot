import { z } from "zod/v4";
import { snapchatWeeklyScheduleSchema } from "./weeklySchedule";

export const uploadVideoSettingsDefault = {
  enabled: false,
  daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
  randomizeDays: false,
  min: 1,
  max: 1,
  activatePctMin: 100,
  activatePctMax: 100,
  maxUploadsEnabled: false,
  maxUploadsMin: 1,
  maxUploadsMax: 2,
  directoryPath: "",
  selectAtRandom: false,
  addLink: false,
  linkUrl: "",
  linkCardDragPixels: null,
  caption: "",
};

export const uploadVideoSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  ...snapchatWeeklyScheduleSchema,
  min: z.number().int().min(1).default(1),
  max: z.number().int().min(1).default(1),
  activatePctMin: z.number().int().min(0).max(100).default(100),
  activatePctMax: z.number().int().min(0).max(100).default(100),
  maxUploadsEnabled: z.boolean().default(false),
  maxUploadsMin: z.number().int().min(0).default(1),
  maxUploadsMax: z.number().int().min(0).default(2),
  directoryPath: z.string().max(4096).default(""),
  selectAtRandom: z.boolean().default(false),
  addLink: z.boolean().default(false),
  linkUrl: z.string().max(2048).default(""),
  linkCardDragPixels: z.number().int().min(1).max(9999).nullable().default(null),
  caption: z.string().default(""),
}).default(uploadVideoSettingsDefault);

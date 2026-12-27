import { z } from "zod/v4";

export const snapchatWeeklyScheduleSchema = {
  daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7).default([0, 1, 2, 3, 4, 5, 6]),
  randomizeDays: z.boolean().default(false),
};

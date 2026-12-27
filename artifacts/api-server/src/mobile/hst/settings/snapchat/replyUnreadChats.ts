import { z } from "zod/v4";
import { snapchatWeeklyScheduleSchema } from "./weeklySchedule";

export const replyUnreadChatsSettingsDefault = {
  enabled: false,
  daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
  randomizeDays: false,
  min: 1,
  max: 1,
  activatePctMin: 100,
  activatePctMax: 100,
  replyGoal: "",
  replyToEverything: false,
  blockSpammers: false,
  respondAfterAgeEnabled: false,
  respondAfterMinHours: 1,
  respondAfterMaxHours: 1,
  maxRepliesEnabled: false,
  maxRepliesMin: 5,
  maxRepliesMax: 10,
  messageNewFriends: false,
  newFriendMessage: "",
};

export const replyUnreadChatsSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  ...snapchatWeeklyScheduleSchema,
  min: z.number().int().min(0).default(1),
  max: z.number().int().min(0).default(1),
  activatePctMin: z.number().int().min(0).max(100).default(100),
  activatePctMax: z.number().int().min(0).max(100).default(100),
  replyGoal: z.string().default(""),
  replyToEverything: z.boolean().default(false),
  blockSpammers: z.boolean().default(false),
  respondAfterAgeEnabled: z.boolean().default(false),
  respondAfterMinHours: z.number().int().min(0).default(1),
  respondAfterMaxHours: z.number().int().min(0).default(1),
  maxRepliesEnabled: z.boolean().default(false),
  maxRepliesMin: z.number().int().min(1).default(5),
  maxRepliesMax: z.number().int().min(1).default(10),
  messageNewFriends: z.boolean().default(false),
  newFriendMessage: z.string().default(""),
}).default(replyUnreadChatsSettingsDefault);

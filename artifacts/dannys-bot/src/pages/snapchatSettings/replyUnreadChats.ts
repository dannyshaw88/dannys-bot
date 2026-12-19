export type ReplyUnreadChatsSettings = {
  enabled: boolean;
  min: number;
  max: number;
  activatePctMin: number;
  activatePctMax: number;
  replyGoal: string;
  replyToEverything: boolean;
  blockSpammers: boolean;
  respondAfterAgeEnabled: boolean;
  respondAfterMinHours: number;
  respondAfterMaxHours: number;
  maxRepliesEnabled: boolean;
  maxRepliesMin: number;
  maxRepliesMax: number;
  messageNewFriends: boolean;
  newFriendMessage: string;
};

export const replyUnreadChatsSettingsDefault: ReplyUnreadChatsSettings = {
  enabled: false,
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

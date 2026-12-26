export type AddFriendsSettings = {
  enabled: boolean;
  daysOfWeek: number[];
  randomizeDays: boolean;
  min: number;
  max: number;
  splitAdds: boolean;
  delayMinSeconds: number;
  delayMaxSeconds: number;
  skipAdded: boolean;
  maxFollowsEnabled: boolean;
  maxFollowsMin: number;
  maxFollowsMax: number;
  dismissNonEnglish: boolean;
  onlyUsersContainingEnabled: boolean;
  onlyUsersContainingWords: string;
  onlyUsersContainingFileName: string;
  avoidUsersContainingEnabled: boolean;
  avoidUsersContainingWords: string;
  avoidUsersContainingFileName: string;
  activatePctMin: number;
  activatePctMax: number;
};

export const addFriendsSettingsDefault: AddFriendsSettings = {
  enabled: false,
  daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
  randomizeDays: false,
  min: 1,
  max: 2,
  splitAdds: false,
  delayMinSeconds: 1,
  delayMaxSeconds: 3,
  skipAdded: false,
  maxFollowsEnabled: false,
  maxFollowsMin: 50,
  maxFollowsMax: 100,
  dismissNonEnglish: false,
  onlyUsersContainingEnabled: false,
  onlyUsersContainingWords: "",
  onlyUsersContainingFileName: "",
  avoidUsersContainingEnabled: false,
  avoidUsersContainingWords: "",
  avoidUsersContainingFileName: "",
  activatePctMin: 100,
  activatePctMax: 100,
};

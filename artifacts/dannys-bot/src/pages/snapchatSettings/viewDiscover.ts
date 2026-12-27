export type ViewDiscoverSettings = {
  enabled: boolean;
  daysOfWeek: number[];
  randomizeDays: boolean;
  min: number;
  max: number;
  activatePctMin: number;
  activatePctMax: number;
  likePercentMin: number;
  likePercentMax: number;
  watchSecondsMin: number;
  watchSecondsMax: number;
};

export const viewDiscoverSettingsDefault: ViewDiscoverSettings = {
  enabled: false,
  daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
  randomizeDays: false,
  min: 1,
  max: 3,
  activatePctMin: 100,
  activatePctMax: 100,
  likePercentMin: 0,
  likePercentMax: 0,
  watchSecondsMin: 5,
  watchSecondsMax: 10,
};

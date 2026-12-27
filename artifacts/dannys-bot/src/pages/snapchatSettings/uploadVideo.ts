export type UploadVideoSettings = {
  enabled: boolean;
  daysOfWeek: number[];
  randomizeDays: boolean;
  min: number;
  max: number;
  activatePctMin: number;
  activatePctMax: number;
  maxUploadsEnabled: boolean;
  maxUploadsMin: number;
  maxUploadsMax: number;
  directoryPath: string;
  selectAtRandom: boolean;
  addLink: boolean;
  linkUrl: string;
  linkCardDragPixels: number | null;
  caption: string;
};

export const uploadVideoSettingsDefault: UploadVideoSettings = {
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

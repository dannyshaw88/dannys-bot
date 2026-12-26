export type MassSnapSettings = {
  enabled: boolean;
  min: number;
  max: number;
  activatePctMin: number;
  activatePctMax: number;
  maxMassSnapsEnabled: boolean;
  maxMassSnapsMin: number;
  maxMassSnapsMax: number;
  ignoreRowsEnabled: boolean;
  ignoreRowsPerBatch: number;
  directoryPath: string;
  selectAtRandom: boolean;
  addLink: boolean;
  linkUrl: string;
  linkCardDragPixels: number | null;
  caption: string;
};

export const massSnapSettingsDefault: MassSnapSettings = {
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

import { createContext, useCallback, useContext, useState, type SetStateAction } from "react";

export type ToolSettingsExpansionContextValue = {
  expandedKeys: ReadonlySet<string>;
  setExpandedKey: (key: string, next: SetStateAction<boolean>) => void;
};

export const ToolSettingsExpansionContext =
  createContext<ToolSettingsExpansionContextValue | null>(null);

export function useToolSettingsExpansion(key: string) {
  const context = useContext(ToolSettingsExpansionContext);
  const [fallbackExpanded, setFallbackExpanded] = useState(false);
  const expanded = context?.expandedKeys.has(key) ?? fallbackExpanded;
  const setExpanded = useCallback((next: SetStateAction<boolean>) => {
    if (context) context.setExpandedKey(key, next);
    else setFallbackExpanded(next);
  }, [context, key]);

  return [expanded, setExpanded] as const;
}

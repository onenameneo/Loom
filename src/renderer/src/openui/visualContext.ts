import { createContext, useContext } from "react";
import { isElementNode, type ElementNode } from "@openuidev/lang-core";
import type { FileArtifactRef } from "../../../common/fileArtifacts";
import type { Density } from "../message/Message";

export interface OpenUiVisualContextValue {
  density: Density;
  artifacts: FileArtifactRef[];
  onArtifactOpen?: (id: string) => void;
  canSubmitFollowUp?: boolean;
}

export const OpenUiVisualContext = createContext<OpenUiVisualContextValue>({
  density: "comfortable",
  artifacts: [],
  canSubmitFollowUp: false,
});

export function useOpenUiVisualContext() {
  return useContext(OpenUiVisualContext);
}

export function extractElementProps<T>(item: T | ElementNode): T {
  return isElementNode(item) ? (item.props as T) : item;
}

import { createContext, useContext } from 'react';
import type { Me } from '@prismpop/shared';

export interface Studio {
  me: Me;
  navigate: (path: string) => void;
  unlock: (after?: () => void | Promise<void>) => void;
  guard: (error: unknown, retry?: () => void | Promise<void>) => boolean;
  refresh: () => Promise<void>;
}
export const StudioContext = createContext<Studio | null>(null);
export function useStudio() {
  const value = useContext(StudioContext);
  if (!value) throw new Error('Studio context missing');
  return value;
}

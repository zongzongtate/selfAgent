import type { WorkbenchApi } from '../preload/index';

declare global {
  interface Window {
    workbench: WorkbenchApi;
  }
}

export {};

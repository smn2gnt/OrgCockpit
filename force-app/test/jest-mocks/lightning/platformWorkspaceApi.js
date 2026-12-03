import { createTestWireAdapter } from '@salesforce/wire-service-jest-util';

export const EnclosingTabId = createTestWireAdapter(jest.fn());
export const IsConsoleNavigation = createTestWireAdapter(jest.fn());
export const getFocusedTabInfo = jest.fn(() => Promise.resolve(null));
export const getAllTabInfo = jest.fn(() => Promise.resolve([]));
export const openSubtab = jest.fn(() => Promise.resolve('subtab_1'));
export const openTab = jest.fn(() => Promise.resolve('tab_1'));
export const refreshTab = jest.fn(() => Promise.resolve());
export const setTabLabel = jest.fn(() => Promise.resolve());
export const setTabIcon = jest.fn(() => Promise.resolve());

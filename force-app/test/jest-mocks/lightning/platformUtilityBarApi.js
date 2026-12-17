import { createTestWireAdapter } from '@salesforce/wire-service-jest-util';

export const EnclosingUtilityId = createTestWireAdapter(jest.fn());
export const getInfo = jest.fn(() => Promise.resolve({ panelWidth: 1150, panelHeight: 680 }));
export const minimize = jest.fn(() => Promise.resolve(true));
export const updatePanel = jest.fn(() => Promise.resolve());
export const updateUtility = jest.fn(() => Promise.resolve());

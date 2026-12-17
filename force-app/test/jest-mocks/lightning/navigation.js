import { createTestWireAdapter } from '@salesforce/wire-service-jest-util';

export const CurrentPageReference = createTestWireAdapter(jest.fn());
export const mockNavigate = jest.fn();

export function emitPageReference(value) {
    CurrentPageReference.emit(value);
}

const Navigate = Symbol('Navigate');
const GenerateUrl = Symbol('GenerateUrl');
export const NavigationMixin = (Base) => {
    return class extends Base {
        [Navigate](pageRef) {
            mockNavigate(pageRef);
        }
        [GenerateUrl]() {
            return Promise.resolve('/lightning/n/OrgCockpit');
        }
    };
};
NavigationMixin.Navigate = Navigate;
NavigationMixin.GenerateUrl = GenerateUrl;

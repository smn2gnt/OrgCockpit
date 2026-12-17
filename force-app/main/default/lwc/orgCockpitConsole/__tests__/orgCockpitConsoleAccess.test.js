import { createElement } from 'lwc';
import OrgCockpitConsole from 'c/orgCockpitConsole';

jest.mock('@salesforce/customPermission/OrgCockpit_Access', () => ({ default: false }), { virtual: true });

describe('c-org-cockpit-console (access restricted)', () => {
    afterEach(() => {
        while (document.body.firstChild) {
            document.body.removeChild(document.body.firstChild);
        }
    });

    it('displays access restricted message and does not render bridge iframe when permission is missing', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await Promise.resolve();

        expect(element.shadowRoot.querySelector('iframe.bridge-iframe')).toBeNull();
        expect(element.shadowRoot.textContent).toContain('Developer Tools Access Restricted');
    });
});

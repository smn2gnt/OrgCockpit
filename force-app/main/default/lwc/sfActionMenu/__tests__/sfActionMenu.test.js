import { createElement } from 'lwc';
import SfActionMenu from 'c/sfActionMenu';

const flushPromises = () => Promise.resolve().then(() => Promise.resolve());

describe('c-sf-action-menu', () => {
    afterEach(() => {
        while (document.body.firstChild) {
            document.body.removeChild(document.body.firstChild);
        }
    });

    it('opens menu on trigger click, dispatches select event, and closes', async () => {
        const el = createElement('c-sf-action-menu', { is: SfActionMenu });
        el.label = 'Export';
        el.iconName = 'utility:download';
        el.items = [
            { id: 'json', label: 'Export JSON', iconName: 'utility:download' },
            { id: 'csv', label: 'Export CSV', iconName: 'utility:spread', dividerBefore: true }
        ];
        const onSelect = jest.fn();
        el.addEventListener('select', onSelect);
        document.body.appendChild(el);

        expect(el.shadowRoot.querySelector('.oc-menu-panel')).toBeNull();

        el.shadowRoot.querySelector('button[data-action="menu-trigger"]').click();
        await flushPromises();

        const items = el.shadowRoot.querySelectorAll('button[role="menuitem"]');
        expect(items.length).toBe(2);
        expect(el.shadowRoot.querySelector('.oc-menu-divider')).not.toBeNull();

        items[1].click();
        await flushPromises();

        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(onSelect.mock.calls[0][0].detail).toEqual({ id: 'csv' });
        expect(el.shadowRoot.querySelector('.oc-menu-panel')).toBeNull();
    });

    it('closes on Escape key and backdrop click', async () => {
        const el = createElement('c-sf-action-menu', { is: SfActionMenu });
        el.items = [{ id: 'one', label: 'One' }];
        document.body.appendChild(el);

        el.shadowRoot.querySelector('button[data-action="menu-trigger"]').click();
        await flushPromises();
        expect(el.shadowRoot.querySelector('.oc-menu-panel')).not.toBeNull();

        el.shadowRoot.querySelector('.oc-menu-wrap').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await flushPromises();
        expect(el.shadowRoot.querySelector('.oc-menu-panel')).toBeNull();

        el.shadowRoot.querySelector('button[data-action="menu-trigger"]').click();
        await flushPromises();
        el.shadowRoot.querySelector('.oc-menu-backdrop').click();
        await flushPromises();
        expect(el.shadowRoot.querySelector('.oc-menu-panel')).toBeNull();
    });
});

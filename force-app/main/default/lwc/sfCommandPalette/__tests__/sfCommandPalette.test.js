import { createElement } from 'lwc';
import SfCommandPalette from 'c/sfCommandPalette';

async function flushPromises(ticks = 4) {
    for (let i = 0; i < ticks; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Promise.resolve();
    }
}

describe('c-sf-command-palette', () => {
    afterEach(() => {
        jest.useRealTimers();
        while (document.body.firstChild) {
            document.body.removeChild(document.body.firstChild);
        }
    });

    it('detects Salesforce Record IDs, filters objects/saved queries, and executes commands with keyboard navigation', async () => {
        const el = createElement('c-sf-command-palette', { is: SfCommandPalette });
        el.bridgeReady = true;
        el.keyPrefixMap = { '001': 'Account' };
        el.allObjectsList = [
            { name: 'Account', label: 'Account', keyPrefix: '001' },
            { name: 'Contact', label: 'Contact', keyPrefix: '003' }
        ];
        el.savedQueries = [{ id: '1', label: 'Active Accounts', query: 'SELECT Id FROM Account' }];
        document.body.appendChild(el);
        await flushPromises();

        const execHandler = jest.fn();
        el.addEventListener('executecommand', execHandler);

        const input = el.shadowRoot.querySelector('.cmd-search-input');
        input.value = '0015g00000ABCDE';
        input.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('Inspect Record 0015g00000ABCDEAA5');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await flushPromises();

        expect(execHandler).toHaveBeenCalledTimes(1);
        expect(execHandler.mock.calls[0][0].detail).toMatchObject({
            type: 'inspect-record',
            recordId: '0015g00000ABCDEAA5'
        });

        // Search with meta prefix and move highlight down then Enter
        input.value = 'meta Contact';
        input.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('Metadata Explorer: Contact (Contact)');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await flushPromises();
        expect(execHandler).toHaveBeenLastCalledWith(
            expect.objectContaining({
                detail: expect.objectContaining({
                    type: 'open-metadata',
                    objectName: 'Contact'
                })
            })
        );
    });

    it('supports login intent prefix, debounced user search, and Escape dismissal', async () => {
        jest.useFakeTimers();
        const el = createElement('c-sf-command-palette', { is: SfCommandPalette });
        el.bridgeReady = true;
        el.users = [
            {
                id: '005000000000002AAA',
                name: 'Jordan Taylor',
                username: 'jordan@example.com',
                profileName: 'System Administrator',
                canLoginAs: true,
                loginAsUrl: 'https://acme.my.salesforce.com/servlet/servlet.su?oid=00D1&suorgadminid=005000000000002AAA'
            }
        ];
        document.body.appendChild(el);
        await flushPromises();

        const searchHandler = jest.fn();
        const closeHandler = jest.fn();
        el.addEventListener('searchusers', searchHandler);
        el.addEventListener('close', closeHandler);

        const input = el.shadowRoot.querySelector('.cmd-search-input');
        input.value = 'login Jordan';
        input.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('Login As: Jordan Taylor');
        jest.advanceTimersByTime(210);
        expect(searchHandler).toHaveBeenCalledWith(
            expect.objectContaining({
                detail: { searchTerm: 'Jordan' }
            })
        );

        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(closeHandler).toHaveBeenCalledTimes(1);
    });

    it('does not dispatch searchusers for non-user intent prefixes or non-User record IDs', async () => {
        jest.useFakeTimers();
        const el = createElement('c-sf-command-palette', { is: SfCommandPalette });
        el.bridgeReady = true;
        document.body.appendChild(el);
        await flushPromises();

        const searchHandler = jest.fn();
        el.addEventListener('searchusers', searchHandler);

        const input = el.shadowRoot.querySelector('.cmd-search-input');
        input.value = 'meta Account';
        input.dispatchEvent(new CustomEvent('input'));
        jest.advanceTimersByTime(250);

        input.value = 'soql Case';
        input.dispatchEvent(new CustomEvent('input'));
        jest.advanceTimersByTime(250);

        input.value = '0015g00000ABCDE';
        input.dispatchEvent(new CustomEvent('input'));
        jest.advanceTimersByTime(250);

        expect(searchHandler).not.toHaveBeenCalled();
    });

    it('supports event, cdc, and publish intent prefixes for Platform Events and ChangeEvent objects', async () => {
        const el = createElement('c-sf-command-palette', { is: SfCommandPalette });
        el.bridgeReady = true;
        el.allObjectsList = [
            { name: 'Account', label: 'Account', keyPrefix: '001', queryable: true, createable: true },
            { name: 'Order_Created__e', label: 'Order Created', custom: true, queryable: false, createable: true },
            { name: 'AccountChangeEvent', label: 'Account Change Event', queryable: false, createable: false }
        ];
        document.body.appendChild(el);
        await flushPromises();

        const execHandler = jest.fn();
        el.addEventListener('executecommand', execHandler);

        const input = el.shadowRoot.querySelector('.cmd-search-input');
        input.value = 'cdc AccountChangeEvent';
        input.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('Stream CDC /data/AccountChangeEvent');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await flushPromises();

        expect(execHandler).toHaveBeenLastCalledWith(
            expect.objectContaining({
                detail: expect.objectContaining({
                    type: 'open-events',
                    channel: '/data/AccountChangeEvent',
                    channelType: 'cdc',
                    openPublisher: false
                })
            })
        );

        input.value = 'publish Order_Created__e';
        input.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('Publish Order_Created__e');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await flushPromises();

        expect(execHandler).toHaveBeenLastCalledWith(
            expect.objectContaining({
                detail: expect.objectContaining({
                    type: 'open-events',
                    channel: '/event/Order_Created__e',
                    eventApiName: 'Order_Created__e',
                    openPublisher: true
                })
            })
        );
    });

    it('surfaces Org Health, Limits, Async Apex, and Scheduled Jobs actions', async () => {
        const el = createElement('c-sf-command-palette', { is: SfCommandPalette });
        el.bridgeReady = true;
        document.body.appendChild(el);
        await flushPromises();

        const execHandler = jest.fn();
        el.addEventListener('executecommand', execHandler);

        const input = el.shadowRoot.querySelector('.cmd-search-input');
        input.value = 'View Scheduled Jobs';
        input.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('View Scheduled Jobs (CronTrigger)');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await flushPromises();

        expect(execHandler).toHaveBeenLastCalledWith(
            expect.objectContaining({
                detail: expect.objectContaining({
                    type: 'open-health',
                    section: 'scheduled'
                })
            })
        );
    });

    it('surfaces Utility Bar expand/restore and pop-out window actions based on context', async () => {
        const el = createElement('c-sf-command-palette', { is: SfCommandPalette });
        el.bridgeReady = true;
        el.isInUtilityBar = true;
        el.isUtilityExpanded = false;
        document.body.appendChild(el);
        await flushPromises();

        const execHandler = jest.fn();
        el.addEventListener('executecommand', execHandler);

        const input = el.shadowRoot.querySelector('.cmd-search-input');
        input.value = 'Expand Utility Bar';
        input.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('Expand Utility Bar Panel');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await flushPromises();

        expect(execHandler).toHaveBeenLastCalledWith(
            expect.objectContaining({
                detail: expect.objectContaining({
                    type: 'toggle-utility-expand'
                })
            })
        );

        input.value = 'Separate Window';
        input.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        expect(el.shadowRoot.textContent).toContain('Pop Out to Separate Window');
    });

    it('supports global record search with Records category, find prefix, and theme toggle command', async () => {
        jest.useFakeTimers();
        const el = createElement('c-sf-command-palette', { is: SfCommandPalette });
        el.bridgeReady = true;
        el.isDarkMode = false;
        el.recordResults = [
            {
                id: '0015g00000ABCDEAA5',
                objectName: 'Account',
                title: 'Burlington Textiles Corp',
                subtitle: 'Customer - Direct'
            }
        ];
        document.body.appendChild(el);
        await flushPromises();

        const searchRecordsHandler = jest.fn();
        const execHandler = jest.fn();
        el.addEventListener('searchrecords', searchRecordsHandler);
        el.addEventListener('executecommand', execHandler);

        // Toggle Dark Mode command
        const input = el.shadowRoot.querySelector('.cmd-search-input');
        input.value = 'Dark Mode';
        input.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        expect(el.shadowRoot.textContent).toContain('Switch to Dark Mode');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await flushPromises();
        expect(execHandler).toHaveBeenLastCalledWith(
            expect.objectContaining({
                detail: expect.objectContaining({ type: 'toggle-theme' })
            })
        );

        // Select Records category chip and search with find prefix
        const recordsChip = el.shadowRoot.querySelector('button[data-cat="records"]');
        expect(recordsChip).not.toBeNull();
        recordsChip.click();
        await flushPromises();

        input.value = 'find Burlington';
        input.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        jest.advanceTimersByTime(260);
        expect(searchRecordsHandler).toHaveBeenCalledWith(
            expect.objectContaining({
                detail: { searchTerm: 'Burlington' }
            })
        );

        expect(el.shadowRoot.textContent).toContain('Burlington Textiles Corp');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await flushPromises();
        expect(execHandler).toHaveBeenLastCalledWith(
            expect.objectContaining({
                detail: expect.objectContaining({
                    type: 'inspect-record',
                    recordId: '0015g00000ABCDEAA5'
                })
            })
        );
    });
});

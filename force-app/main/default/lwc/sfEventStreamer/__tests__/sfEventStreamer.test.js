import { createElement } from 'lwc';
import { subscribe, unsubscribe, onError, isEmpEnabled } from 'lightning/empApi';
import SfEventStreamer from 'c/sfEventStreamer';

async function flushPromises(ticks = 8) {
    for (let i = 0; i < ticks; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Promise.resolve();
    }
}

const SAMPLE_OBJECTS = [
    { name: 'Account', label: 'Account', queryable: true, createable: true },
    { name: 'Order_Created__e', label: 'Order Created', custom: true, queryable: false, createable: true },
    { name: 'BatchApexErrorEvent', label: 'Batch Apex Error Event', queryable: false, createable: false },
    { name: 'AccountChangeEvent', label: 'Account Change Event', queryable: false, createable: false }
];

const ORDER_EVENT_DESCRIBE = {
    name: 'Order_Created__e',
    label: 'Order Created',
    fields: [
        { name: 'ReplayId', label: 'Replay ID', type: 'string', createable: false },
        {
            name: 'Order_Id__c',
            label: 'Order ID',
            type: 'string',
            length: 40,
            nillable: false,
            defaultedOnCreate: false,
            createable: true
        },
        {
            name: 'Amount__c',
            label: 'Amount',
            type: 'double',
            precision: 10,
            scale: 2,
            nillable: true,
            createable: true
        },
        {
            name: 'Priority__c',
            label: 'Priority',
            type: 'picklist',
            nillable: true,
            createable: true,
            picklistValues: [
                { value: 'High', label: 'High', active: true },
                { value: 'Normal', label: 'Normal', active: true }
            ]
        },
        {
            name: 'Is_Rush__c',
            label: 'Is Rush',
            type: 'boolean',
            defaultValue: false,
            nillable: false,
            createable: true
        }
    ]
};

describe('c-sf-event-streamer', () => {
    let channelCallbacks;
    let errorCallback;

    beforeEach(() => {
        jest.clearAllMocks();
        channelCallbacks = new Map();
        errorCallback = null;

        isEmpEnabled.mockResolvedValue(true);
        onError.mockImplementation((cb) => {
            errorCallback = cb;
            return Promise.resolve(cb);
        });
        subscribe.mockImplementation((channel, replayId, cb) => {
            channelCallbacks.set(channel, cb);
            return Promise.resolve({ channel, replayId, id: `sub_${channel}` });
        });
        unsubscribe.mockResolvedValue({});
    });

    afterEach(() => {
        while (document.body.firstChild) {
            document.body.removeChild(document.body.firstChild);
        }
    });

    function createStreamer(props = {}) {
        const el = createElement('c-sf-event-streamer', { is: SfEventStreamer });
        el.allObjectsList = SAMPLE_OBJECTS;
        el.restRequestFn = jest.fn(async (path, method = 'GET') => {
            const decoded = decodeURIComponent(path || '');
            if (path.startsWith('/query/?q=') && decoded.includes('FROM PushTopic')) {
                return {
                    body: {
                        records: [
                            {
                                Id: '0PT000000000001AAA',
                                Name: 'AccountUpdates',
                                Query: 'SELECT Id, Name FROM Account',
                                IsActive: true,
                                NotifyForOperationCreate: true,
                                NotifyForOperationUpdate: true
                            }
                        ]
                    }
                };
            }
            if (path.startsWith('/tooling/query/?q=') && decoded.includes('PlatformEventChannelMember')) {
                return { body: { records: [{ Id: '0Pe000000000001AAA', SelectedEntity: 'AccountChangeEvent' }] } };
            }
            if (path === '/sobjects/Order_Created__e' && method === 'POST') {
                return { body: { id: 'e00xx0000000001AAA', success: true, errors: [] }, durationMs: 37 };
            }
            return { body: {} };
        });
        el.getObjectDescribeFn = jest.fn(async (objName) => {
            if (objName === 'Order_Created__e') return ORDER_EVENT_DESCRIBE;
            return null;
        });
        el.confirmWriteFn = jest.fn().mockResolvedValue(true);
        Object.assign(el, props);
        document.body.appendChild(el);
        return el;
    }

    function findButton(root, label) {
        return Array.from(root.querySelectorAll('lightning-button')).find(
            (b) => b.label === label || b.getAttribute('label') === label
        );
    }

    it('subscribes across PE, CDC, and PushTopics, streams live events, filters, pauses/resumes, and cleans up on disconnect', async () => {
        const el = createStreamer({ bridgeReady: true, isActiveTab: true });
        await flushPromises(10);

        expect(isEmpEnabled).toHaveBeenCalledTimes(1);
        expect(onError).toHaveBeenCalledTimes(1);

        const statusEvents = [];
        const inspectEvents = [];
        el.addEventListener('streamstatuschange', (e) => statusEvents.push(e.detail));
        el.addEventListener('inspectrecord', (e) => inspectEvents.push(e.detail));

        // Subscribe to default Platform Event (/event/Order_Created__e)
        findButton(el.shadowRoot, 'Subscribe').click();
        await flushPromises();
        expect(subscribe).toHaveBeenCalledWith('/event/Order_Created__e', -1, expect.any(Function));

        // Switch to CDC category, select -2 replayId, and subscribe to /data/AccountChangeEvent
        el.shadowRoot.querySelector('button[data-category="cdc"]').click();
        await flushPromises();
        const channelSelect = el.shadowRoot.querySelector('.channel-select');
        channelSelect.value = '/data/AccountChangeEvent';
        channelSelect.dispatchEvent(new CustomEvent('change'));
        const replaySelect = el.shadowRoot.querySelector('.replay-mode-select');
        replaySelect.value = '-2';
        replaySelect.dispatchEvent(new CustomEvent('change'));
        await flushPromises();

        findButton(el.shadowRoot, 'Subscribe').click();
        await flushPromises();
        expect(subscribe).toHaveBeenCalledWith('/data/AccountChangeEvent', -2, expect.any(Function));

        // Switch to PushTopics and subscribe with custom Replay ID
        el.shadowRoot.querySelector('button[data-category="pushtopic"]').click();
        await flushPromises();
        replaySelect.value = 'custom';
        replaySelect.dispatchEvent(new CustomEvent('change'));
        await flushPromises();
        const customReplayInput = el.shadowRoot.querySelector('.replay-custom-input');
        customReplayInput.value = '55';
        customReplayInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        findButton(el.shadowRoot, 'Subscribe').click();
        await flushPromises();
        expect(subscribe).toHaveBeenCalledWith('/topic/AccountUpdates', 55, expect.any(Function));

        // Emit incoming Platform Event and CDC Event
        channelCallbacks.get('/event/Order_Created__e')({
            channel: '/event/Order_Created__e',
            data: {
                event: { replayId: 101, EventUuid: 'uuid-101' },
                payload: { Order_Id__c: 'ORD-101', Amount__c: 250, Priority__c: 'High' }
            }
        });
        channelCallbacks.get('/data/AccountChangeEvent')({
            channel: '/data/AccountChangeEvent',
            data: {
                event: { replayId: 102 },
                payload: {
                    ChangeEventHeader: {
                        entityName: 'Account',
                        changeType: 'UPDATE',
                        recordIds: ['0015g00000ABCDE'],
                        changedFields: ['Name']
                    },
                    Name: 'Acme Renamed'
                }
            }
        });
        await flushPromises();

        expect(el.shadowRoot.querySelectorAll('.stream-row')).toHaveLength(2);
        expect(statusEvents[statusEvents.length - 1]).toMatchObject({
            activeSubscriptionCount: 3,
            totalEventCount: 2
        });

        // Click CDC Record ID chip -> dispatches inspectrecord with 18-char ID
        const recLink = el.shadowRoot.querySelector('.stream-row .id-link');
        recLink.click();
        expect(inspectEvents).toEqual([{ recordId: '0015g00000ABCDEAA5' }]);

        // Filter live payload using dot-path expression
        const filterInput = el.shadowRoot.querySelector('.stream-filter-input');
        filterInput.value = 'Amount__c>200';
        filterInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('.stream-row')).toHaveLength(1);
        expect(el.shadowRoot.textContent).toContain('ORD-101');

        filterInput.value = '';
        filterInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('.stream-row')).toHaveLength(2);

        // Pause stream -> new events buffer with queued count -> Resume flushes
        findButton(el.shadowRoot, 'Pause Stream').click();
        await flushPromises();
        channelCallbacks.get('/event/Order_Created__e')({
            channel: '/event/Order_Created__e',
            data: {
                event: { replayId: 103 },
                payload: { Order_Id__c: 'ORD-103', Amount__c: 500, Priority__c: 'Normal' }
            }
        });
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('.stream-row')).toHaveLength(2);
        expect(el.shadowRoot.textContent).toContain('1 incoming event(s) buffered');

        findButton(el.shadowRoot, 'Resume (1 queued)').click();
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('.stream-row')).toHaveLength(3);
        expect(el.shadowRoot.textContent).toContain('ORD-103');

        // Trigger EMP error callback -> shows banner
        errorCallback({ error: '403::Handshake error', channel: '/meta/handshake' });
        await flushPromises();
        expect(el.shadowRoot.querySelector('.error-banner').textContent).toContain('403::Handshake error');

        // Clear events
        el.shadowRoot.querySelector('button[data-action="clear-events"]').click();
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('.stream-row')).toHaveLength(0);

        // Remove element -> unsubscribes all 3 active subscriptions
        document.body.removeChild(el);
        await flushPromises();
        expect(unsubscribe).toHaveBeenCalledTimes(3);
    });

    it('compares two events in JSON Diff (Diff Prev, Swap, Changed Only, Unified JSON)', async () => {
        const el = createStreamer({ bridgeReady: true, isActiveTab: true });
        await flushPromises(8);

        findButton(el.shadowRoot, 'Subscribe').click();
        await flushPromises();

        const cb = channelCallbacks.get('/event/Order_Created__e');
        cb({
            channel: '/event/Order_Created__e',
            data: {
                event: { replayId: 1 },
                payload: { Order_Id__c: 'ORD-1', Amount__c: 100, Priority__c: 'Normal' }
            }
        });
        cb({
            channel: '/event/Order_Created__e',
            data: {
                event: { replayId: 2 },
                payload: { Order_Id__c: 'ORD-1', Amount__c: 250, Priority__c: 'High' }
            }
        });
        await flushPromises();

        // Click "Diff Prev" on newest row (replayId 2)
        const rows = el.shadowRoot.querySelectorAll('.stream-row');
        const diffPrevBtn = Array.from(rows[0].querySelectorAll('button')).find((b) =>
            b.textContent.includes('Diff Prev')
        );
        diffPrevBtn.click();
        await flushPromises();

        expect(el.shadowRoot.querySelector('.workbench-tab[data-tab="diff"].active')).not.toBeNull();
        expect(el.shadowRoot.textContent).toContain('~2 Changed');
        expect(el.shadowRoot.textContent).toContain('1 Unchanged');

        // Enable Changed Only -> hides Order_Id__c row
        const changedOnlyBtn = Array.from(el.shadowRoot.querySelectorAll('.filter-chip')).find((b) =>
            b.textContent.includes('Changed Only')
        );
        changedOnlyBtn.click();
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('.diff-table-wrap tbody tr')).toHaveLength(2);

        // Switch to Unified JSON view
        el.shadowRoot.querySelector('button[data-mode="unified"]').click();
        await flushPromises();
        expect(el.shadowRoot.querySelector('.unified-diff-box')).not.toBeNull();
        expect(el.shadowRoot.querySelectorAll('.unified-added').length).toBeGreaterThan(0);
        expect(el.shadowRoot.querySelectorAll('.unified-removed').length).toBeGreaterThan(0);

        // Swap A and B
        el.shadowRoot.querySelector('.diff-swap-btn').click();
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('.unified-added').length).toBeGreaterThan(0);
    });

    it('auto-generates Publish Event form from Describe, validates, replays captured PE, enforces Safe Mode & Prod gates, and publishes via POST', async () => {
        const el = createStreamer({
            bridgeReady: true,
            isActiveTab: true,
            readOnlyMode: true,
            isProduction: true
        });
        await flushPromises(10);

        // Open Publish Event tab -> fields loaded from ORDER_EVENT_DESCRIBE
        el.shadowRoot.querySelector('.workbench-tab[data-tab="publisher"]').click();
        await flushPromises(8);

        expect(el.getObjectDescribeFn).toHaveBeenCalledWith('Order_Created__e', {
            useToolingApi: false,
            allowUiFallback: false
        });
        expect(el.shadowRoot.textContent).toContain('Order_Id__c');
        expect(el.shadowRoot.textContent).toContain('Is_Rush__c');

        // Safe mode locks Publish button
        expect(findButton(el.shadowRoot, 'Publish Event').disabled).toBe(true);
        expect(el.shadowRoot.textContent).toContain('Read-Only Safe Mode is active');

        // Unlock Safe Mode -> missing required Order_Id__c triggers validation error
        el.readOnlyMode = false;
        await flushPromises();
        findButton(el.shadowRoot, 'Publish Event').click();
        await flushPromises();
        expect(el.shadowRoot.textContent).toContain('Order ID (Order_Id__c) is required.');

        // Fill sample values -> syncs to form and Raw JSON -> Publish in Production calls confirmWriteFn + POST
        Array.from(el.shadowRoot.querySelectorAll('button.icon-btn'))
            .find((b) => b.textContent.includes('Fill Sample Values'))
            .click();
        await flushPromises();

        // Switch to Raw JSON mode and back to Form mode to verify two-way sync
        el.shadowRoot.querySelector('button[data-mode="json"]').click();
        await flushPromises();
        const jsonEditor = el.shadowRoot.querySelector('.raw-json-editor');
        expect(jsonEditor.value).toContain('Sample Order ID');
        jsonEditor.value = JSON.stringify({ Order_Id__c: 'ORD-CUSTOM', Amount__c: 777, Priority__c: 'High' }, null, 2);
        jsonEditor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        el.shadowRoot.querySelector('button[data-mode="form"]').click();
        await flushPromises();
        expect(el.shadowRoot.querySelector('input[data-field="Order_Id__c"]').value).toBe('ORD-CUSTOM');

        findButton(el.shadowRoot, 'Publish Event').click();
        await flushPromises(10);

        expect(el.confirmWriteFn).toHaveBeenCalledWith({
            operationType: 'event_publish',
            objectName: 'Order_Created__e',
            recordCount: 1
        });
        expect(el.restRequestFn).toHaveBeenCalledWith('/sobjects/Order_Created__e', 'POST', {
            Order_Id__c: 'ORD-CUSTOM',
            Amount__c: 777,
            Priority__c: 'High'
        });
        expect(el.shadowRoot.textContent).toContain('e00xx0000000001AAA');

        // Subscribe via quick shortcut, receive event, and Replay in Publisher
        Array.from(el.shadowRoot.querySelectorAll('button.icon-btn'))
            .find((b) => b.textContent.includes('Subscribe to /event/Order_Created__e'))
            .click();
        await flushPromises();

        channelCallbacks.get('/event/Order_Created__e')({
            channel: '/event/Order_Created__e',
            data: {
                event: { replayId: 999 },
                payload: { Order_Id__c: 'ORD-REPLAYED', Amount__c: 321, Is_Rush__c: true }
            }
        });
        await flushPromises();

        const replayBtn = Array.from(el.shadowRoot.querySelectorAll('.stream-row button')).find(
            (b) => b.textContent.trim() === 'Replay'
        );
        replayBtn.click();
        await flushPromises();

        expect(el.shadowRoot.querySelector('input[data-field="Order_Id__c"]').value).toBe('ORD-REPLAYED');
        expect(el.shadowRoot.querySelector('input[data-field="Is_Rush__c"]').checked).toBe(true);
    });

    it('disables subscribing when EMP API reports disabled and no CometD bridge fallback is provided', async () => {
        isEmpEnabled.mockResolvedValue(false);
        const el = createStreamer({ bridgeReady: true, isActiveTab: true });
        await flushPromises(8);

        expect(el.shadowRoot.textContent).toContain('EMP API Unavailable');
        expect(findButton(el.shadowRoot, 'Subscribe').disabled).toBe(true);
    });

    it('falls back to VF CometD bridge when empApi throws Invalid or missing onMessageCallback (e.g. popped-out Utility Bar)', async () => {
        subscribe.mockRejectedValue(new Error('Invalid or missing onMessageCallback `undefined`'));
        const cometdSubscribeFn = jest.fn().mockResolvedValue({
            channel: '/event/Order_Created__e',
            replayId: -1,
            transport: 'cometd_bridge'
        });
        const cometdUnsubscribeFn = jest.fn().mockResolvedValue({});
        const cometdDisconnectFn = jest.fn().mockResolvedValue({});

        const el = createStreamer({
            bridgeReady: true,
            isActiveTab: true,
            cometdSubscribeFn,
            cometdUnsubscribeFn,
            cometdDisconnectFn
        });
        await flushPromises(10);

        findButton(el.shadowRoot, 'Subscribe').click();
        await flushPromises(10);

        expect(subscribe).toHaveBeenCalledTimes(1);
        expect(cometdSubscribeFn).toHaveBeenCalledWith('/event/Order_Created__e', -1);
        expect(el.shadowRoot.textContent).toContain('CometD Bridge Live (1 channel)');

        // Deliver event pushed from VF Bridge CometD loop
        el.receiveBridgeEvent({
            channel: '/event/Order_Created__e',
            data: {
                event: { replayId: 777 },
                payload: { Order_Id__c: 'ORD-BRIDGE-777' }
            }
        });
        await flushPromises();

        expect(el.shadowRoot.querySelectorAll('.stream-row')).toHaveLength(1);
        expect(el.shadowRoot.textContent).toContain('ORD-BRIDGE-777');

        // Unsubscribe individual bridge channel
        el.shadowRoot.querySelector('.sub-close-btn').click();
        await flushPromises();
        expect(cometdUnsubscribeFn).toHaveBeenCalledWith('/event/Order_Created__e');

        // Subsequent subscription reuses bridge transport directly and disconnects on unmount
        findButton(el.shadowRoot, 'Subscribe').click();
        await flushPromises(8);
        expect(cometdSubscribeFn).toHaveBeenCalledTimes(2);
        expect(subscribe).toHaveBeenCalledTimes(1);

        document.body.removeChild(el);
        await flushPromises();
        expect(cometdDisconnectFn).toHaveBeenCalledTimes(1);
    });

    it('uses CometD bridge fallback directly when isEmpEnabled returns false and cometdSubscribeFn is available', async () => {
        isEmpEnabled.mockResolvedValue(false);
        const cometdSubscribeFn = jest.fn().mockResolvedValue({
            channel: '/event/Order_Created__e',
            replayId: -1,
            transport: 'cometd_bridge'
        });
        const el = createStreamer({
            bridgeReady: true,
            isActiveTab: true,
            cometdSubscribeFn
        });
        await flushPromises(10);

        expect(el.shadowRoot.textContent).toContain('CometD Bridge Fallback');
        expect(findButton(el.shadowRoot, 'Subscribe').disabled).toBe(false);

        findButton(el.shadowRoot, 'Subscribe').click();
        await flushPromises(8);
        expect(cometdSubscribeFn).toHaveBeenCalledWith('/event/Order_Created__e', -1);
        expect(subscribe).not.toHaveBeenCalled();
    });

    it('emits streamerror telemetry on EMP error, bridge error, subscribe failure, and CDC GAP events', async () => {
        const el = createStreamer({ bridgeReady: true, isActiveTab: true });
        await flushPromises(10);

        const streamErrors = [];
        el.addEventListener('streamerror', (e) => streamErrors.push(e.detail));

        // 1. Subscribe to CDC channel and receive GAP_OVERFLOW event
        const cdcBtn = Array.from(el.shadowRoot.querySelectorAll('.subview-tab')).find((b) =>
            b.textContent.includes('Change Data Capture')
        );
        if (cdcBtn) {
            cdcBtn.click();
            await flushPromises();
        }
        findButton(el.shadowRoot, 'Subscribe').click();
        await flushPromises(8);

        const cdcChannel = Array.from(channelCallbacks.keys())[0];
        channelCallbacks.get(cdcChannel)({
            channel: cdcChannel,
            data: {
                event: { replayId: 99 },
                payload: {
                    ChangeEventHeader: {
                        entityName: 'Account',
                        changeType: 'GAP_OVERFLOW',
                        recordIds: ['0015g0000000001AAA']
                    }
                }
            }
        });
        await flushPromises();
        expect(streamErrors.some((err) => err.source === 'cdc_gap')).toBe(true);

        // 2. EMP onError callback
        errorCallback({ error: '403::Handshake failed' });
        expect(streamErrors.some((err) => err.source === 'emp' && err.message.includes('Handshake failed'))).toBe(true);

        // 3. Bridge CometD error
        el.receiveBridgeError('CometD bridge lost connection');
        expect(
            streamErrors.some(
                (err) => err.source === 'bridge_cometd' && err.message.includes('CometD bridge lost connection')
            )
        ).toBe(true);

        // 4. Subscribe failure
        subscribe.mockRejectedValueOnce(new Error('400::Channel denied'));
        const input = el.shadowRoot.querySelector('.channel-path-input');
        input.value = '/event/Denied__e';
        input.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        findButton(el.shadowRoot, 'Subscribe').click();
        await flushPromises(8);
        expect(streamErrors.some((err) => err.source === 'subscribe' && err.channel === '/event/Denied__e')).toBe(true);
    });

    it('suppresses EMP onError alerts when idle or receiving transient /meta/connect reconnect advice', async () => {
        const el = createStreamer({ bridgeReady: true, isActiveTab: true });
        await flushPromises(10);

        const streamErrors = [];
        el.addEventListener('streamerror', (e) => streamErrors.push(e.detail));

        // 1. With no active EMP subscriptions, shared CometD errors must not surface
        errorCallback({
            error: '403::Unknown client',
            channel: '/meta/connect',
            advice: { reconnect: 'handshake' }
        });
        errorCallback({ error: '403::Handshake failed' });
        await flushPromises();
        expect(streamErrors).toHaveLength(0);
        expect(el.shadowRoot.querySelector('.error-banner')).toBeNull();

        // 2. While subscribed via EMP API, transient /meta/connect reconnect is suppressed
        findButton(el.shadowRoot, 'Subscribe').click();
        await flushPromises(8);

        errorCallback({
            error: '403::Unknown client',
            channel: '/meta/connect',
            advice: { reconnect: 'handshake' }
        });
        await flushPromises();
        expect(streamErrors).toHaveLength(0);

        // Terminal reconnect=none IS surfaced when subscribed
        errorCallback({
            error: '403::Unknown client',
            channel: '/meta/connect',
            advice: { reconnect: 'none' }
        });
        await flushPromises();
        expect(streamErrors).toHaveLength(1);
        expect(streamErrors[0].source).toBe('emp');
        expect(streamErrors[0].message).toContain('403::Unknown client');

        // 3. After unsubscribing all channels, subsequent onError callbacks are ignored again
        await el.unsubscribeAll();
        await flushPromises();
        errorCallback({
            error: '403::Unknown client',
            channel: '/meta/connect',
            advice: { reconnect: 'none' }
        });
        await flushPromises();
        expect(streamErrors).toHaveLength(1);
    });
});

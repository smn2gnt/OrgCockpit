import {
    BridgeClient,
    STANDARD_KEY_PREFIXES,
    buildCsvString,
    coerceValueForFieldType,
    copyTextToClipboard,
    downloadTextFile,
    formatDateTimeForDisplay,
    formatFieldTypeBadge,
    isIsoDateTimeString,
    isSameRecord,
    isValidSalesforceId,
    parseIsoDateTime,
    resolveOrgEnvironment,
    to18CharId
} from 'c/orgCockpitService';

describe('orgCockpitService', () => {
    it('validates and converts 15-char and 18-char Salesforce IDs', () => {
        expect(isValidSalesforceId('0015g00000ABCDE')).toBe(true);
        expect(isValidSalesforceId('0015g00000ABCDEAA5')).toBe(true);
        expect(isValidSalesforceId('not-an-id')).toBe(false);
        expect(to18CharId('0015g00000ABCDE')).toBe('0015g00000ABCDEAA5');
        expect(isSameRecord('0015g00000ABCDE', '0015g00000abcdeaa5')).toBe(true);
        expect(STANDARD_KEY_PREFIXES['001']).toBe('Account');
    });

    it('formats field type badges and coerces field values', () => {
        expect(formatFieldTypeBadge({ type: 'string', length: 80 })).toBe('TEXT(80)');
        expect(formatFieldTypeBadge({ type: 'double', calculated: true })).toBe('FORMULA (DOUBLE)');
        expect(formatFieldTypeBadge({ type: 'currency', precision: 18, scale: 2 })).toBe('CURRENCY(16,2)');
        expect(formatFieldTypeBadge({ type: 'reference', referenceTo: ['Account', 'Contact'] })).toBe(
            'REF (Account,Contact)'
        );

        expect(coerceValueForFieldType('true', 'boolean')).toBe(true);
        expect(coerceValueForFieldType('false', 'boolean')).toBe(false);
        expect(coerceValueForFieldType('42', 'int')).toBe(42);
        expect(coerceValueForFieldType('99.5', 'currency')).toBe(99.5);
        expect(coerceValueForFieldType('', 'string')).toBeNull();
    });

    it('builds RFC-4180 CSV strings', () => {
        const csv = buildCsvString(['Name', 'Notes'], [['Acme, "Inc"', 'Line1\nLine2']]);
        expect(csv).toBe('Name,Notes\r\n"Acme, ""Inc""","Line1\nLine2"');
    });

    it('resolves org environments accurately', () => {
        const prod = resolveOrgEnvironment({
            isSandbox: false,
            organizationType: 'Enterprise Edition',
            instanceName: 'NA99'
        });
        expect(prod.envType).toBe('production');
        expect(prod.isProduction).toBe(true);
        expect(prod.badgeLabel).toBe('PRODUCTION • NA99');
        expect(prod.headerClass).toBe('devtools-header env-production');

        const sbx = resolveOrgEnvironment({
            isSandbox: true,
            organizationType: 'Enterprise Edition',
            instanceName: 'CS12'
        });
        expect(sbx.envType).toBe('sandbox');
        expect(sbx.isProduction).toBe(false);
        expect(sbx.isSandbox).toBe(true);
        expect(sbx.badgeLabel).toBe('SANDBOX • CS12');

        const scratch = resolveOrgEnvironment({
            isSandbox: true,
            trialExpirationDate: '2026-12-01T00:00:00Z',
            vfOrigin: 'https://my-app--dev.scratch.vf.force.com'
        });
        expect(scratch.envType).toBe('scratch');
        expect(scratch.isScratch).toBe(true);
        expect(scratch.label).toBe('SCRATCH ORG');

        const dev = resolveOrgEnvironment({
            isSandbox: false,
            organizationType: 'Developer Edition',
            instanceName: 'AP10'
        });
        expect(dev.envType).toBe('developer');
        expect(dev.isProduction).toBe(false);
        expect(dev.label).toBe('DEVELOPER');

        const unknown = resolveOrgEnvironment({});
        expect(unknown.envType).toBe('unknown');
        expect(unknown.isProduction).toBe(false);
        expect(unknown.badgeLabel).toBe('');
    });

    it('handles BridgeClient message correlation, errors, CometD push events, and disposal', async () => {
        const onReady = jest.fn();
        const onCometdEvent = jest.fn();
        const onCometdError = jest.fn();
        const client = new BridgeClient({ onBridgeReady: onReady, onCometdEvent, onCometdError });

        client.handleMessage({
            data: { source: 'ORGCOCKPIT_BRIDGE', type: 'BRIDGE_READY', data: { orgId: '00D1' } }
        });
        expect(onReady).toHaveBeenCalledWith({ orgId: '00D1' });

        client.handleMessage({
            data: {
                source: 'ORGCOCKPIT_BRIDGE',
                type: 'COMETD_EVENT',
                data: { channel: '/event/Test__e', data: { payload: { Msg__c: 'hi' } } }
            }
        });
        expect(onCometdEvent).toHaveBeenCalledWith({
            channel: '/event/Test__e',
            data: { payload: { Msg__c: 'hi' } }
        });

        client.handleMessage({
            data: { source: 'ORGCOCKPIT_BRIDGE', type: 'COMETD_ERROR', data: { message: '403::Unknown client' } }
        });
        expect(onCometdError).toHaveBeenCalledWith({ message: '403::Unknown client' });

        const postMessage = jest.fn();
        const fakeIframe = { contentWindow: { postMessage } };

        const subPromise = client.cometdSubscribe(fakeIframe, '/event/Test__e', -1);
        const subSent = postMessage.mock.calls[0][0];
        expect(subSent.action).toBe('COMETD_SUBSCRIBE');
        expect(subSent.payload).toEqual({ channel: '/event/Test__e', replayId: -1 });
        client.handleMessage({
            data: {
                source: 'ORGCOCKPIT_BRIDGE',
                requestId: subSent.requestId,
                ok: true,
                data: { channel: '/event/Test__e', replayId: -1, transport: 'cometd_bridge' }
            }
        });
        await expect(subPromise).resolves.toMatchObject({ transport: 'cometd_bridge' });

        const unsubPromise = client.cometdUnsubscribe(fakeIframe, '/event/Test__e');
        const unsubSent = postMessage.mock.calls[1][0];
        expect(unsubSent.action).toBe('COMETD_UNSUBSCRIBE');
        client.handleMessage({
            data: { source: 'ORGCOCKPIT_BRIDGE', requestId: unsubSent.requestId, ok: true, data: {} }
        });
        await expect(unsubPromise).resolves.toEqual({});

        const discPromise = client.cometdDisconnect(fakeIframe);
        const discSent = postMessage.mock.calls[2][0];
        expect(discSent.action).toBe('COMETD_DISCONNECT');
        client.handleMessage({
            data: { source: 'ORGCOCKPIT_BRIDGE', requestId: discSent.requestId, ok: true, data: {} }
        });
        await expect(discPromise).resolves.toEqual({});

        const reqPromise = client.restRequest(fakeIframe, '/sobjects/', 'GET');
        expect(postMessage).toHaveBeenCalledTimes(4);
        const sent = postMessage.mock.calls[3][0];
        expect(sent.action).toBe('REST_REQUEST');
        expect(sent.payload.path).toBe('/sobjects/');

        client.handleMessage({
            data: {
                source: 'ORGCOCKPIT_BRIDGE',
                requestId: sent.requestId,
                ok: true,
                data: { body: { ok: true } }
            }
        });
        await expect(reqPromise).resolves.toEqual({ body: { ok: true } });

        const errPromise = client.restRequest(fakeIframe, '/bad');
        const sent2 = postMessage.mock.calls[4][0];
        client.handleMessage({
            data: {
                source: 'ORGCOCKPIT_BRIDGE',
                requestId: sent2.requestId,
                ok: false,
                status: 400,
                error: 'Bad Request',
                data: { body: [{ message: 'Invalid' }] }
            }
        });
        await expect(errPromise).rejects.toMatchObject({
            message: 'Bad Request',
            status: 400,
            body: [{ message: 'Invalid' }]
        });

        const firstSearch = client.restRequest(fakeIframe, '/search/?q=a', 'GET', null, 'json', {
            cancelKey: 'user_search'
        });
        const secondSearch = client.restRequest(fakeIframe, '/search/?q=ab', 'GET', null, 'json', {
            cancelKey: 'user_search'
        });
        await expect(firstSearch).rejects.toMatchObject({ isAborted: true });
        const secondSent = postMessage.mock.calls[postMessage.mock.calls.length - 1][0];
        expect(secondSent.payload.cancelKey).toBe('user_search');
        client.handleMessage({
            data: {
                source: 'ORGCOCKPIT_BRIDGE',
                requestId: secondSent.requestId,
                ok: true,
                data: { body: { searchRecords: [] } }
            }
        });
        await expect(secondSearch).resolves.toEqual({ body: { searchRecords: [] } });

        client.dispose();
    });

    it('copies text and downloads files safely in DOM environments', async () => {
        const writeText = jest.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        await copyTextToClipboard('hello');
        expect(writeText).toHaveBeenCalledWith('hello');

        const origCreateObjectURL = URL.createObjectURL;
        const origRevokeObjectURL = URL.revokeObjectURL;
        URL.createObjectURL = jest.fn(() => 'blob:test');
        URL.revokeObjectURL = jest.fn();
        const res = downloadTextFile('test.csv', 'a,b');
        expect(res.ok).toBe(true);
        URL.createObjectURL = origCreateObjectURL;
        URL.revokeObjectURL = origRevokeObjectURL;
    });

    it('isolates BridgeClient messages by bridgeId when multiple iframes share a window', async () => {
        const onReady = jest.fn();
        const onLiveRecordSync = jest.fn();
        const client = new BridgeClient({ bridgeId: 'inst_tab_1', onBridgeReady: onReady, onLiveRecordSync });

        // Message from another iframe instance is ignored
        client.handleMessage({
            data: {
                source: 'ORGCOCKPIT_BRIDGE',
                bridgeId: 'inst_utility_bar',
                type: 'BRIDGE_READY',
                data: { orgId: '00D_WRONG' }
            }
        });
        expect(onReady).not.toHaveBeenCalled();

        // Matching bridgeId is accepted
        client.handleMessage({
            data: {
                source: 'ORGCOCKPIT_BRIDGE',
                bridgeId: 'inst_tab_1',
                type: 'BRIDGE_READY',
                data: { orgId: '00D_RIGHT' }
            }
        });
        expect(onReady).toHaveBeenCalledWith({ orgId: '00D_RIGHT' });

        // Foreign REST response with different bridgeId is ignored
        const postMessage = jest.fn();
        const fakeIframe = { contentWindow: { postMessage } };
        const reqPromise = client.restRequest(fakeIframe, '/sobjects/Account/describe');
        const sent = postMessage.mock.calls[0][0];

        client.handleMessage({
            data: {
                source: 'ORGCOCKPIT_BRIDGE',
                bridgeId: 'inst_utility_bar',
                requestId: sent.requestId,
                ok: false,
                status: 500,
                error: 'Wrong iframe'
            }
        });
        client.handleMessage({
            data: {
                source: 'ORGCOCKPIT_BRIDGE',
                bridgeId: 'inst_tab_1',
                requestId: sent.requestId,
                ok: true,
                data: { body: { name: 'Account' } }
            }
        });
        await expect(reqPromise).resolves.toEqual({ body: { name: 'Account' } });

        // Dispatches LIVE_RECORD_SYNC only when bridgeId matches
        client.handleMessage({
            data: {
                source: 'ORGCOCKPIT_BRIDGE',
                bridgeId: 'inst_utility_bar',
                type: 'LIVE_RECORD_SYNC',
                data: { recordId: '0015g00000ABCDEAA5' }
            }
        });
        expect(onLiveRecordSync).not.toHaveBeenCalled();

        client.handleMessage({
            data: {
                source: 'ORGCOCKPIT_BRIDGE',
                bridgeId: 'inst_tab_1',
                type: 'LIVE_RECORD_SYNC',
                data: { recordId: '0015g00000ABCDEAA5', sourceInstanceId: 'inst_utility_bar' }
            }
        });
        expect(onLiveRecordSync).toHaveBeenCalledWith({
            recordId: '0015g00000ABCDEAA5',
            sourceInstanceId: 'inst_utility_bar'
        });
        client.dispose();
    });

    it('detects, parses, and formats ISO datetime strings without altering date-only or non-date values', () => {
        expect(isIsoDateTimeString('2026-12-10T05:23:44.000+0000')).toBe(true);
        expect(isIsoDateTimeString('2026-12-10T05:23:44Z')).toBe(true);
        expect(isIsoDateTimeString('2026-12-10')).toBe(false);
        expect(isIsoDateTimeString('Acme Corp')).toBe(false);

        const parsedPlus = parseIsoDateTime('2026-12-10T05:23:44.000+0000');
        const parsedZ = parseIsoDateTime('2026-12-10T05:23:44.000Z');
        expect(parsedPlus).not.toBeNull();
        expect(parsedPlus.getTime()).toBe(parsedZ.getTime());

        // When useLocalTime=false (raw), original Salesforce string is preserved verbatim
        expect(formatDateTimeForDisplay('2026-12-10T05:23:44.000+0000', false)).toBe('2026-12-10T05:23:44.000+0000');
        expect(formatDateTimeForDisplay('2026-12-10', true)).toBe('2026-12-10');
        expect(formatDateTimeForDisplay('2026-12-10T05:23:44.000+0000', false, { timeOnly: true })).toContain(
            '05:23:44'
        );
        expect(formatDateTimeForDisplay('2026-12-10T05:23:44.000+0000', false, { timeOnly: true })).toContain('UTC');

        // When useLocalTime=true, formats into a human-readable local datetime string
        const localFormatted = formatDateTimeForDisplay('2026-12-10T05:23:44.000+0000', true);
        expect(localFormatted).not.toBe('2026-12-10T05:23:44.000+0000');
        expect(localFormatted.length).toBeGreaterThan(10);
    });
});

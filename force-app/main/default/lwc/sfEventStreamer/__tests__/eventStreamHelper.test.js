import {
    buildPublishPayload,
    buildPublisherFieldsFromDescribe,
    classifyChannel,
    compilePayloadFilter,
    createInitialFormValues,
    evaluatePayloadFilter,
    extractChannelCatalog,
    extractEventObjectName,
    formatEmpError,
    generateSampleValuesForFields,
    getValueByDotPath,
    hydrateFormValuesFromPayload,
    isEmpContextFallbackError,
    isTransientEmpReconnectError,
    normalizeChannelPath,
    normalizeEmpMessage,
    validateFilterExpression
} from '../eventStreamHelper';

describe('eventStreamHelper', () => {
    it('classifies, normalizes, and extracts channel paths cleanly', () => {
        expect(classifyChannel('/event/Order_Created__e')).toBe('platform_event');
        expect(classifyChannel('/data/AccountChangeEvent')).toBe('cdc');
        expect(classifyChannel('/topic/HighValueOpps')).toBe('pushtopic');
        expect(classifyChannel('/u/notifications')).toBe('generic');

        expect(normalizeChannelPath('Order_Created__e', 'platform_event')).toBe('/event/Order_Created__e');
        expect(normalizeChannelPath('AccountChangeEvent', 'cdc')).toBe('/data/AccountChangeEvent');
        expect(normalizeChannelPath('MyTopic', 'pushtopic')).toBe('/topic/MyTopic');
        expect(normalizeChannelPath('/data/ChangeEvents', 'platform_event')).toBe('/data/ChangeEvents');
        expect(normalizeChannelPath('data/Custom', 'generic')).toBe('/data/Custom');

        expect(extractEventObjectName('/event/Order_Created__e')).toBe('Order_Created__e');
        expect(extractEventObjectName('/data/AccountChangeEvent')).toBe('');
    });

    it('builds categorized channel catalog with CDC enabled sorting and PushTopic metadata', () => {
        const allObjects = [
            { name: 'Account', label: 'Account', queryable: true, createable: true },
            { name: 'Event', label: 'Event', queryable: true, createable: true },
            { name: 'BatchApexErrorEvent', label: 'Batch Apex Error Event', queryable: false, createable: false },
            { name: 'Order_Created__e', label: 'Order Created', custom: true, queryable: false, createable: true },
            { name: 'AccountChangeEvent', label: 'Account Change Event', queryable: false },
            { name: 'ContactChangeEvent', label: 'Contact Change Event', queryable: false },
            { name: 'Custom_Order__ChangeEvent', label: 'Custom Order Change Event', queryable: false }
        ];
        const enabledCdc = [{ SelectedEntity: 'ContactChangeEvent' }, { SelectedEntity: 'Custom_Order__c' }];
        const pushTopics = [
            {
                Id: '0PT000000000001AAA',
                Name: 'OpenCases',
                Query: 'SELECT Id, Subject FROM Case',
                IsActive: true,
                NotifyForOperationCreate: true,
                NotifyForOperationUpdate: true
            }
        ];

        const catalog = extractChannelCatalog(allObjects, enabledCdc, pushTopics);

        expect(catalog.platformEvents.map((e) => e.name)).toEqual(['Order_Created__e', 'BatchApexErrorEvent']);
        expect(catalog.publishableEvents.map((e) => e.name)).toEqual(['Order_Created__e']);
        expect(catalog.cdcChannels[0].channel).toBe('/data/ChangeEvents');
        expect(catalog.cdcChannels[1].name).toBe('ContactChangeEvent');
        expect(catalog.cdcChannels[1].isCdcEnabled).toBe(true);
        expect(catalog.cdcChannels[2].name).toBe('Custom_Order__ChangeEvent');
        expect(catalog.cdcChannels[2].isCdcEnabled).toBe(true);
        expect(catalog.cdcChannels[3].name).toBe('AccountChangeEvent');
        expect(catalog.cdcChannels[3].isCdcEnabled).toBe(false);

        expect(catalog.pushTopicChannels).toHaveLength(1);
        expect(catalog.pushTopicChannels[0]).toMatchObject({
            channel: '/topic/OpenCases',
            isActive: true,
            operations: ['Create', 'Update']
        });
    });

    it('formats EMP error shapes safely', () => {
        expect(formatEmpError(null)).toBe('Unknown EMP API error.');
        expect(formatEmpError('Connection lost')).toBe('Connection lost');
        expect(
            formatEmpError({
                channel: '/meta/subscribe',
                error: '403::Unknown client',
                advice: { reconnect: 'handshake' }
            })
        ).toContain('403::Unknown client');
        expect(formatEmpError({ failure: { message: 'Timeout' } })).toContain('Timeout');

        expect(isEmpContextFallbackError(new Error('Invalid or missing onMessageCallback `undefined`'))).toBe(true);
        expect(isEmpContextFallbackError(new Error('Not supported in popped-out utility item'))).toBe(true);
        expect(isEmpContextFallbackError(new Error('400::Channel does not exist'))).toBe(false);
    });

    it('detects transient Bayeux reconnect errors without hiding terminal failures', () => {
        expect(
            isTransientEmpReconnectError({
                error: '403::Unknown client',
                channel: '/meta/connect',
                advice: { reconnect: 'handshake' }
            })
        ).toBe(true);
        expect(
            isTransientEmpReconnectError({
                error: '402::Unknown client',
                advice: { reconnect: 'handshake' }
            })
        ).toBe(true);
        expect(
            isTransientEmpReconnectError({
                error: 'Timeout',
                channel: '/meta/connect',
                advice: { reconnect: 'retry' }
            })
        ).toBe(true);

        expect(
            isTransientEmpReconnectError({
                error: '403::Unknown client',
                channel: '/meta/connect',
                advice: { reconnect: 'none' }
            })
        ).toBe(false);
        expect(
            isTransientEmpReconnectError({
                error: '403::BAYEUX_BROWSER missing',
                channel: '/meta/connect',
                advice: { reconnect: 'handshake' }
            })
        ).toBe(false);
        expect(
            isTransientEmpReconnectError({
                error: 'Organization total events daily limit exceeded',
                channel: '/meta/connect',
                advice: { reconnect: 'handshake' }
            })
        ).toBe(false);
        expect(isTransientEmpReconnectError({ error: '403::Handshake failed' })).toBe(false);
        expect(isTransientEmpReconnectError('Connection lost')).toBe(false);
        expect(isTransientEmpReconnectError(null)).toBe(false);
    });

    it('normalizes Platform Event, CDC, and PushTopic messages', () => {
        const fixedDate = new Date('2026-11-24T01:02:03.000Z');

        const peMsg = normalizeEmpMessage(
            {
                channel: '/event/Order_Created__e',
                data: {
                    schema: 'abc123',
                    event: { replayId: 42, EventUuid: 'uuid-1' },
                    payload: { Order_Id__c: 'ORD-100', Amount__c: 250, CreatedDate: '2026-11-24T01:02:03Z' }
                }
            },
            '',
            1,
            fixedDate
        );
        expect(peMsg.channelType).toBe('platform_event');
        expect(peMsg.replayId).toBe(42);
        expect(peMsg.eventUuid).toBe('uuid-1');
        expect(peMsg.changeType).toBe('PUBLISHED');
        expect(peMsg.summary).toContain('Order_Id__c="ORD-100"');

        const cdcMsg = normalizeEmpMessage(
            {
                channel: '/data/AccountChangeEvent',
                data: {
                    event: { replayId: 99 },
                    payload: {
                        ChangeEventHeader: {
                            entityName: 'Account',
                            changeType: 'UPDATE',
                            recordIds: ['0015g00000ABCDE'],
                            changedFields: ['Name', 'Industry'],
                            nulledFields: ['Description'],
                            commitUser: '0050I00000ADMINAAA',
                            transactionKey: 'txn-9'
                        },
                        Name: 'Acme Updated'
                    }
                }
            },
            '',
            2,
            fixedDate
        );
        expect(cdcMsg.channelType).toBe('cdc');
        expect(cdcMsg.entityName).toBe('Account');
        expect(cdcMsg.changeType).toBe('UPDATE');
        expect(cdcMsg.recordIds).toEqual(['0015g00000ABCDEAA5']);
        expect(cdcMsg.changedFields).toEqual(['Name', 'Industry']);
        expect(cdcMsg.summary).toContain('UPDATE Account');
        expect(cdcMsg.summary).toContain('Changed: Name, Industry');
        expect(cdcMsg.summary).toContain('Nulled: Description');

        const ptMsg = normalizeEmpMessage(
            {
                channel: '/topic/OpenCases',
                data: {
                    event: { replayId: 7, type: 'created' },
                    sobject: { Id: '5005g00000ABCDE', Subject: 'Login broken' }
                }
            },
            '',
            3,
            fixedDate
        );
        expect(ptMsg.channelType).toBe('pushtopic');
        expect(ptMsg.changeType).toBe('CREATED');
        expect(ptMsg.recordIds).toEqual(['5005g00000ABCDEAA5']);
        expect(ptMsg.summary).toContain('CREATED');
    });

    it('supports dot-path lookup, regex validation, and structured live payload filtering', () => {
        const peEvent = normalizeEmpMessage({
            channel: '/event/Order_Created__e',
            data: {
                event: { replayId: 10 },
                payload: {
                    Order_Id__c: 'ORD-202',
                    Status__c: 'In Progress',
                    Amount__c: 150,
                    Customer__c: 'Acme Corp',
                    Notes__c: null
                }
            }
        });
        const cdcEvent = normalizeEmpMessage({
            channel: '/data/AccountChangeEvent',
            data: {
                event: { replayId: 11 },
                payload: {
                    ChangeEventHeader: {
                        entityName: 'Account',
                        changeType: 'UPDATE',
                        changedFields: ['Name', 'Industry'],
                        recordIds: ['0015g00000ABCDEAA5']
                    },
                    Name: 'Acme Corp'
                }
            }
        });

        expect(getValueByDotPath(peEvent.payload, 'status__c')).toBe('In Progress');
        expect(getValueByDotPath(cdcEvent.payload, 'ChangeEventHeader.recordIds[0]')).toBe('0015g00000ABCDEAA5');

        expect(validateFilterExpression('[unclosed', true).valid).toBe(false);
        expect(validateFilterExpression('^ORD-\\d+$', true).valid).toBe(true);

        expect(evaluatePayloadFilter(peEvent, { queryText: 'Acme' })).toBe(true);
        expect(evaluatePayloadFilter(peEvent, { queryText: 'Status__c="In Progress" && Amount__c>100' })).toBe(true);
        expect(evaluatePayloadFilter(peEvent, { queryText: 'Amount__c<100' })).toBe(false);
        expect(evaluatePayloadFilter(peEvent, { queryText: 'Customer__c~acme Notes__c=null' })).toBe(true);
        expect(evaluatePayloadFilter(peEvent, { queryText: 'Status__c!=Draft' })).toBe(true);
        expect(evaluatePayloadFilter(peEvent, { queryText: 'ORD-\\d+', useRegex: true })).toBe(true);
        expect(evaluatePayloadFilter(peEvent, { queryText: '[invalid', useRegex: true })).toBe(false);

        expect(
            evaluatePayloadFilter(cdcEvent, {
                queryText: 'ChangeEventHeader.changeType=UPDATE ChangeEventHeader.changedFields=Industry',
                channelFilter: '/data/AccountChangeEvent',
                changeTypeFilter: 'UPDATE'
            })
        ).toBe(true);
        expect(evaluatePayloadFilter(cdcEvent, { changeTypeFilter: 'DELETE' })).toBe(false);

        const compiledPredicate = compilePayloadFilter({
            queryText: 'Status__c="In Progress" && Amount__c>100',
            channelFilter: '/event/Order_Created__e'
        });
        expect([peEvent, cdcEvent].filter(compiledPredicate)).toEqual([peEvent]);
    });

    it('builds typed publisher fields from Describe, generates samples, validates/coerces payloads, and hydrates JSON', () => {
        const describe = {
            name: 'Order_Created__e',
            fields: [
                { name: 'ReplayId', label: 'Replay ID', type: 'string', createable: false },
                {
                    name: 'Order_Id__c',
                    label: 'Order ID',
                    type: 'string',
                    length: 20,
                    nillable: false,
                    defaultedOnCreate: false,
                    createable: true
                },
                {
                    name: 'Amount__c',
                    label: 'Amount',
                    type: 'currency',
                    precision: 10,
                    scale: 2,
                    nillable: true,
                    createable: true
                },
                {
                    name: 'Priority__c',
                    label: 'Priority',
                    type: 'picklist',
                    createable: true,
                    nillable: true,
                    picklistValues: [
                        { value: 'High', label: 'High', active: true },
                        { value: 'Old', label: 'Old', active: false }
                    ]
                },
                {
                    name: 'Is_Rush__c',
                    label: 'Is Rush',
                    type: 'boolean',
                    defaultValue: false,
                    nillable: false,
                    createable: true
                },
                {
                    name: 'Quantity__c',
                    label: 'Quantity',
                    type: 'int',
                    nillable: true,
                    createable: true
                },
                {
                    name: 'Ship_By__c',
                    label: 'Ship By',
                    type: 'date',
                    nillable: true,
                    createable: true
                },
                {
                    name: 'Triggered_At__c',
                    label: 'Triggered At',
                    type: 'datetime',
                    nillable: true,
                    createable: true
                }
            ]
        };

        const fields = buildPublisherFieldsFromDescribe(describe);
        expect(fields.find((f) => f.name === 'ReplayId')).toBeUndefined();
        expect(fields[0].name).toBe('Order_Id__c');
        expect(fields[0].isRequired).toBe(true);
        expect(fields.find((f) => f.name === 'Priority__c').picklistOptions).toEqual([
            { label: 'High', value: 'High' }
        ]);

        const initial = createInitialFormValues(fields);
        const missingReq = buildPublishPayload(fields, initial, {});
        expect(missingReq.errors).toEqual(['Order ID (Order_Id__c) is required.']);

        const invalidTypes = buildPublishPayload(
            fields,
            {
                Order_Id__c: 'X'.repeat(25),
                Quantity__c: '3.5',
                Ship_By__c: 'bad-date'
            },
            {}
        );
        expect(invalidTypes.errors).toHaveLength(3);

        const fixedNow = new Date(2026, 10, 24, 9, 30, 15);
        const samples = generateSampleValuesForFields(fields, fixedNow);
        const built = buildPublishPayload(fields, samples.formValues, samples.touchedFields);
        expect(built.errors).toEqual([]);
        expect(built.payload.Is_Rush__c).toBe(true);
        expect(built.payload.Priority__c).toBe('High');
        expect(built.payload.Amount__c).toBe(12.5);
        expect(built.payload.Quantity__c).toBe(1);
        expect(built.payload.Ship_By__c).toBe('2026-11-24');
        expect(built.payload.Triggered_At__c).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

        const hydrated = hydrateFormValuesFromPayload(fields, {
            order_id__c: 'ORD-77',
            Is_Rush__c: true,
            Triggered_At__c: '2026-11-24T01:00:00.000Z'
        });
        expect(hydrated.formValues.Order_Id__c).toBe('ORD-77');
        expect(hydrated.formValues.Is_Rush__c).toBe(true);
        expect(hydrated.formValues.Triggered_At__c).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
    });
});

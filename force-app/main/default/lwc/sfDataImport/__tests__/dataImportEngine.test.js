import { executeBulkApi2Import, executeRestCollectionsImport, formatSaveErrors } from '../dataImportEngine';
import { UPSERT_ID_FIELD } from '../dataImportParser';

describe('dataImportEngine', () => {
    describe('formatSaveErrors', () => {
        it('formats Salesforce SaveResult errors with statusCode, message, and fields', () => {
            const msg = formatSaveErrors([
                { statusCode: 'REQUIRED_FIELD_MISSING', message: 'Required fields missing', fields: ['Name'] },
                { statusCode: 'CUSTOM_ERROR', message: 'Invalid amount' }
            ]);
            expect(msg).toBe(
                '[REQUIRED_FIELD_MISSING] Required fields missing (Fields: Name) | [CUSTOM_ERROR] Invalid amount'
            );
            expect(formatSaveErrors([])).toBe('');
        });
    });

    describe('executeRestCollectionsImport', () => {
        it('batches inserts, reports partial failures, and skips API calls for local validation errors', async () => {
            const restRequest = jest
                .fn()
                .mockResolvedValueOnce({
                    body: [
                        { id: '001000000000001AAA', success: true },
                        {
                            success: false,
                            errors: [
                                {
                                    statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
                                    message: 'Bad name',
                                    fields: ['Name']
                                }
                            ]
                        }
                    ]
                })
                .mockResolvedValueOnce({
                    body: [{ id: '001000000000003AAA', success: true }]
                });

            const progressCalls = [];
            const outcome = await executeRestCollectionsImport({
                preparedRows: [
                    {
                        rowIndex: 0,
                        rowNumber: 1,
                        sourceRow: { Name: 'A' },
                        payload: { Name: 'A' },
                        validationError: ''
                    },
                    {
                        rowIndex: 1,
                        rowNumber: 2,
                        sourceRow: { Name: 'B' },
                        payload: { Name: 'B' },
                        validationError: ''
                    },
                    {
                        rowIndex: 2,
                        rowNumber: 3,
                        sourceRow: { Name: '' },
                        payload: {},
                        validationError: 'Missing Name'
                    },
                    { rowIndex: 3, rowNumber: 4, sourceRow: { Name: 'C' }, payload: { Name: 'C' }, validationError: '' }
                ],
                objectName: 'Account',
                action: 'insert',
                batchSize: 2,
                concurrency: 1,
                restRequest,
                onProgress: (prog) => progressCalls.push(prog)
            });

            expect(restRequest).toHaveBeenCalledTimes(2);
            expect(restRequest).toHaveBeenNthCalledWith(
                1,
                '/composite/sobjects',
                'POST',
                { allOrNone: false, records: [{ Name: 'A' }, { Name: 'B' }] },
                'json',
                undefined
            );
            expect(outcome.succeeded).toBe(2);
            expect(outcome.failed).toBe(2);
            expect(outcome.skipped).toBe(0);
            expect(outcome.results.find((r) => r.rowNumber === 3).actionResult).toBe('Validation Error');
            expect(progressCalls.length).toBeGreaterThanOrEqual(2);
        });

        it('splits Id-based upserts into PATCH updates and POST inserts and supports allOrNone error bodies', async () => {
            const err = new Error('Rolled back');
            err.body = [
                {
                    success: false,
                    errors: [{ statusCode: 'ALL_OR_NONE_OPERATION_ROLLED_BACK', message: 'Rolled back' }]
                }
            ];

            const restRequest = jest
                .fn()
                .mockRejectedValueOnce(err)
                .mockResolvedValueOnce({ body: [{ id: '001000000000002AAA', success: true }] });

            const outcome = await executeRestCollectionsImport({
                preparedRows: [
                    {
                        rowIndex: 0,
                        rowNumber: 1,
                        recordId: '001000000000001AAA',
                        upsertMode: 'update',
                        sourceRow: { Id: '001000000000001AAA', Name: 'Upd' },
                        payload: { id: '001000000000001AAA', Name: 'Upd' },
                        validationError: ''
                    },
                    {
                        rowIndex: 1,
                        rowNumber: 2,
                        recordId: '',
                        upsertMode: 'insert',
                        sourceRow: { Id: '', Name: 'Ins' },
                        payload: { Name: 'Ins' },
                        validationError: ''
                    }
                ],
                objectName: 'Account',
                action: 'upsert',
                externalIdField: UPSERT_ID_FIELD,
                allOrNone: false,
                restRequest
            });

            expect(restRequest).toHaveBeenNthCalledWith(
                1,
                '/composite/sobjects',
                'PATCH',
                { allOrNone: false, records: [{ id: '001000000000001AAA', Name: 'Upd' }] },
                'json',
                undefined
            );
            expect(restRequest).toHaveBeenNthCalledWith(
                2,
                '/composite/sobjects',
                'POST',
                { allOrNone: false, records: [{ Name: 'Ins' }] },
                'json',
                undefined
            );
            expect(outcome.failed).toBe(1);
            expect(outcome.succeeded).toBe(1);
        });

        it('marks remaining rows as Skipped when stop is requested mid-run', async () => {
            let stopFlag = false;
            const restRequest = jest.fn().mockImplementation(async () => {
                stopFlag = true;
                return { body: [{ id: '001000000000001AAA', success: true }] };
            });

            const outcome = await executeRestCollectionsImport({
                preparedRows: [
                    {
                        rowIndex: 0,
                        rowNumber: 1,
                        sourceRow: { Name: 'One' },
                        payload: { Name: 'One' },
                        validationError: ''
                    },
                    {
                        rowIndex: 1,
                        rowNumber: 2,
                        sourceRow: { Name: 'Two' },
                        payload: { Name: 'Two' },
                        validationError: ''
                    }
                ],
                objectName: 'Account',
                action: 'insert',
                batchSize: 1,
                restRequest,
                isStopRequested: () => stopFlag
            });

            expect(outcome.stopped).toBe(true);
            expect(outcome.succeeded).toBe(1);
            expect(outcome.skipped).toBe(1);
            expect(outcome.results[1].status).toBe('Skipped');
        });
    });

    describe('executeBulkApi2Import', () => {
        it('executes full Bulk API 2.0 job lifecycle and parses success/failure result CSVs', async () => {
            const restRequest = jest
                .fn()
                .mockResolvedValueOnce({ body: { id: '750000000000001AAA', state: 'Open' } })
                .mockResolvedValueOnce({ body: '' })
                .mockResolvedValueOnce({ body: { id: '750000000000001AAA', state: 'UploadComplete' } })
                .mockResolvedValueOnce({
                    body: {
                        id: '750000000000001AAA',
                        state: 'JobComplete',
                        numberRecordsProcessed: 2,
                        numberRecordsFailed: 1
                    }
                })
                .mockResolvedValueOnce({
                    body: 'sf__Id,sf__Created,Name\n001000000000001AAA,true,Acme\n'
                })
                .mockResolvedValueOnce({
                    body: 'sf__Id,sf__Error,Name\n,REQUIRED_FIELD_MISSING:Name,\n'
                });

            const statuses = [];
            const outcome = await executeBulkApi2Import({
                preparedRows: [
                    {
                        rowIndex: 0,
                        rowNumber: 1,
                        sourceRow: { Name: 'Acme' },
                        payload: { Name: 'Acme' },
                        validationError: ''
                    },
                    { rowIndex: 1, rowNumber: 2, sourceRow: { Name: '' }, payload: { Name: '' }, validationError: '' }
                ],
                mappings: [{ sourceColumn: 'Name', targetField: 'Name', isRelationshipRef: false }],
                objectName: 'Account',
                action: 'upsert',
                externalIdField: 'External_Code__c',
                restRequest,
                onStatusUpdate: (s) => statuses.push(s),
                pollIntervalMs: 1,
                sleep: () => Promise.resolve()
            });

            expect(outcome.jobId).toBe('750000000000001AAA');
            expect(outcome.jobState).toBe('JobComplete');
            expect(outcome.succeeded).toBe(1);
            expect(outcome.failed).toBe(1);
            expect(outcome.results[0].actionResult).toBe('Created');
            expect(outcome.results[1].errors).toContain('REQUIRED_FIELD_MISSING');
            expect(statuses.map((s) => s.state)).toEqual(['Open', 'UploadComplete', 'JobComplete']);
        });

        it('aborts Bulk API 2.0 job when stop is requested before closing upload', async () => {
            let stop = false;
            const restRequest = jest
                .fn()
                .mockResolvedValueOnce({ body: { id: '750000000000002AAA', state: 'Open' } })
                .mockImplementationOnce(async () => {
                    stop = true;
                    return { body: '' };
                })
                .mockResolvedValueOnce({ body: { id: '750000000000002AAA', state: 'Aborted' } })
                .mockResolvedValueOnce({ body: '' })
                .mockResolvedValueOnce({ body: '' })
                .mockResolvedValueOnce({ body: '' });

            const outcome = await executeBulkApi2Import({
                preparedRows: [
                    {
                        rowIndex: 0,
                        rowNumber: 1,
                        sourceRow: { Name: 'Acme' },
                        payload: { Name: 'Acme' },
                        validationError: ''
                    }
                ],
                mappings: [{ sourceColumn: 'Name', targetField: 'Name', isRelationshipRef: false }],
                objectName: 'Account',
                action: 'insert',
                restRequest,
                isStopRequested: () => stop,
                pollIntervalMs: 1,
                sleep: () => Promise.resolve()
            });

            expect(outcome.stopped).toBe(true);
            expect(outcome.jobState).toBe('Aborted');
            expect(outcome.skipped).toBe(1);
        });
    });
});

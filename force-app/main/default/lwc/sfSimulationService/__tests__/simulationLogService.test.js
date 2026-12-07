import { inspectRelatedRecordsInDryRun, runSimulatedTransactionWithLog } from '../simulationLogService';

describe('simulationLogService', () => {
    it('creates temporary TraceFlag when none exists, correlates ApexLog, enriches diffs, and deletes temp TraceFlag in finally', async () => {
        const calls = [];
        const restRequestFn = jest.fn(async (path, method = 'GET') => {
            const decoded = decodeURIComponent(path);
            calls.push({ path: decoded, method });
            if (decoded.includes('FROM TraceFlag')) {
                return { body: { records: [] } };
            }
            if (decoded.includes('FROM DebugLevel')) {
                return { body: { records: [{ Id: '7dl000000000001AAA', DeveloperName: 'OrgCockpit_Sim_Debug' }] } };
            }
            if (decoded === '/tooling/sobjects/TraceFlag' && method === 'POST') {
                return { body: { id: '7tf000000000001AAA' } };
            }
            if (decoded.includes('FROM ApexLog')) {
                return {
                    body: {
                        records: [
                            {
                                Id: '07L000000000001AAA',
                                Operation: 'Apex',
                                Status: 'Success',
                                LogLength: 420,
                                DurationMilliseconds: 55
                            }
                        ]
                    }
                };
            }
            if (path.includes('/tooling/sobjects/ApexLog/07L000000000001AAA/Body')) {
                return {
                    body: [
                        '66.0 APEX_CODE,FINEST;WORKFLOW,FINER',
                        '10:00:00.001 (1000000)|USER_DEBUG|[1]|INFO|ORGCOCKPIT_SIM_BEGIN:TX_1',
                        '10:00:00.002 (2000000)|FLOW_START_INTERVIEW_BEGIN|30001|Auto_Tier',
                        '10:00:00.003 (3000000)|FLOW_VALUE_ASSIGNMENT|30001|$Record.Tier__c|Platinum',
                        '10:00:00.004 (4000000)|FLOW_START_INTERVIEW_END|30001|Auto_Tier',
                        '10:00:00.005 (5000000)|USER_DEBUG|[2]|INFO|ORGCOCKPIT_SIM_END:TX_1'
                    ].join('\n')
                };
            }
            if (path.includes('/tooling/sobjects/TraceFlag/7tf000000000001AAA') && method === 'DELETE') {
                return { body: null };
            }
            return { body: {} };
        });

        const simulateDmlFn = jest.fn(async () =>
            JSON.stringify({
                rolledBack: true,
                txId: 'TX_1',
                objectApiName: 'Account',
                operation: 'update',
                summary: { total: 1, succeeded: 1, failed: 0 },
                limits: {},
                rows: [
                    {
                        rowNumber: 1,
                        recordId: '001000000000001AAA',
                        success: true,
                        action: 'Updated',
                        diffs: [
                            {
                                apiName: 'Tier__c',
                                label: 'Tier',
                                changed: true,
                                changeSource: 'TRIGGER_FLOW',
                                beforeValue: 'Gold',
                                afterValue: 'Platinum'
                            }
                        ]
                    }
                ]
            })
        );

        const out = await runSimulatedTransactionWithLog({
            simulateDmlFn,
            restRequestFn,
            userId: '005000000000001AAA',
            requestPayload: { txId: 'TX_1', objectApiName: 'Account', operation: 'update', records: [] },
            captureLog: true
        });

        expect(out.simulationResult.rows[0].diffs[0].attributedTo).toBe('Flow: Auto_Tier');
        expect(out.logAnalysis.summary.flowsCount).toBe(1);
        expect(out.capturedLog.id).toBe('07L000000000001AAA');
        expect(out.logCaptureWarning).toBe('');
        // Must have cleaned up the temporary TraceFlag
        expect(calls.some((c) => c.method === 'DELETE' && c.path.includes('7tf000000000001AAA'))).toBe(true);
    });

    it('preserves pre-existing active TraceFlag and degrades gracefully on Tooling API errors', async () => {
        const restRequestFn = jest.fn(async (path) => {
            const decoded = decodeURIComponent(path);
            if (decoded.includes('FROM TraceFlag')) {
                return { body: { records: [{ Id: '7tfEXISTING000001AA' }] } };
            }
            throw new Error('Tooling API unavailable');
        });

        const simulateDmlFn = jest.fn(async () =>
            JSON.stringify({
                rolledBack: true,
                txId: 'TX_2',
                objectApiName: 'Account',
                operation: 'insert',
                summary: { total: 1, succeeded: 1, failed: 0 },
                limits: {},
                rows: []
            })
        );

        const out = await runSimulatedTransactionWithLog({
            simulateDmlFn,
            restRequestFn,
            userId: '005000000000001AAA',
            requestPayload: { txId: 'TX_2', objectApiName: 'Account', operation: 'insert', records: [] },
            captureLog: true
        });

        expect(out.simulationResult.rolledBack).toBe(true);
        expect(out.logCaptureWarning).toContain('Tooling API unavailable');
        expect(restRequestFn).not.toHaveBeenCalledWith(expect.stringContaining('7tfEXISTING'), 'DELETE');
    });

    it('auto-runs Pass 2 in non-Production when cascading DML targets related objects and defers in Production', async () => {
        const restRequestFn = jest.fn(async (path, method = 'GET') => {
            const decoded = decodeURIComponent(path);
            if (decoded.includes('FROM TraceFlag') && method === 'GET') {
                return { body: { records: [{ Id: '7tfEXISTING000001AA' }] } };
            }
            if (decoded.includes('FROM ApexLog')) {
                return {
                    body: {
                        records: [{ Id: '07L000000000009AAA', Operation: 'Apex', Status: 'Success', LogLength: 300 }]
                    }
                };
            }
            if (path.includes('/Body')) {
                return {
                    body: [
                        '66.0 APEX_CODE,FINEST;WORKFLOW,FINER',
                        '10:00:00.001 (1000000)|USER_DEBUG|[1]|INFO|ORGCOCKPIT_SIM_BEGIN:TX_REL',
                        '10:00:00.002 (2000000)|DML_BEGIN|[10]|Op:Insert|Type:Task|Rows:1',
                        '10:00:00.003 (3000000)|DML_END|[10]',
                        '10:00:00.004 (4000000)|USER_DEBUG|[2]|INFO|ORGCOCKPIT_SIM_END:TX_REL'
                    ].join('\n')
                };
            }
            return { body: {} };
        });

        const simulateDmlFn = jest.fn(async ({ requestJson }) => {
            const parsed = JSON.parse(requestJson);
            const hasTargets = Array.isArray(parsed.relatedDmlTargets) && parsed.relatedDmlTargets.length > 0;
            return JSON.stringify({
                rolledBack: true,
                txId: parsed.txId || 'TX_REL',
                objectApiName: 'Account',
                operation: 'update',
                summary: { total: 1, succeeded: 1, failed: 0, relatedRecordsAffected: hasTargets ? 1 : 0 },
                limits: {},
                rows: [{ rowNumber: 1, recordId: '001000000000001AAA', success: true, action: 'Updated', diffs: [] }],
                affectedRelatedRecords: hasTargets
                    ? [
                          {
                              objectApiName: 'Task',
                              recordId: '00T000000000099AAA',
                              displayName: 'Follow up call',
                              action: 'Inserted',
                              isNewRecord: true,
                              changedFields: [],
                              populatedFields: [
                                  { apiName: 'Subject', value: 'Follow up call' },
                                  { apiName: 'Status', value: 'Open' }
                              ]
                          }
                      ]
                    : []
            });
        });

        // Non-production auto-runs Pass 2
        const sandboxOut = await runSimulatedTransactionWithLog({
            simulateDmlFn,
            restRequestFn,
            userId: '005000000000001AAA',
            requestPayload: { txId: 'TX_REL', objectApiName: 'Account', operation: 'update', records: [] },
            captureLog: true,
            isProduction: false
        });

        expect(simulateDmlFn).toHaveBeenCalledTimes(2);
        const pass2Req = JSON.parse(simulateDmlFn.mock.calls[1][0].requestJson);
        expect(pass2Req.relatedDmlTargets).toEqual([
            expect.objectContaining({ objectApiName: 'Task', operations: ['Insert'] })
        ]);
        expect(sandboxOut.pendingRelatedTargets).toEqual([]);
        expect(sandboxOut.simulationResult.affectedRelatedRecords).toHaveLength(1);
        expect(sandboxOut.simulationResult.affectedRelatedRecords[0]).toMatchObject({
            objectApiName: 'Task',
            recordId: '00T000000000099AAA',
            action: 'Inserted'
        });

        // Production defers Pass 2 until explicit opt-in
        simulateDmlFn.mockClear();
        const prodOut = await runSimulatedTransactionWithLog({
            simulateDmlFn,
            restRequestFn,
            userId: '005000000000001AAA',
            requestPayload: { txId: 'TX_REL', objectApiName: 'Account', operation: 'update', records: [] },
            captureLog: true,
            isProduction: true
        });

        expect(simulateDmlFn).toHaveBeenCalledTimes(1);
        expect(prodOut.pendingRelatedTargets).toEqual([
            expect.objectContaining({ objectApiName: 'Task', operations: ['Insert'] })
        ]);

        const optedIn = await inspectRelatedRecordsInDryRun({
            simulateDmlFn,
            requestPayload: { txId: 'TX_REL', objectApiName: 'Account', operation: 'update', records: [] },
            relatedDmlTargets: prodOut.pendingRelatedTargets,
            simulationResult: prodOut.simulationResult,
            logAnalysis: prodOut.logAnalysis
        });
        expect(simulateDmlFn).toHaveBeenCalledTimes(2);
        expect(optedIn.affectedRelatedRecords).toHaveLength(1);
    });

    it('uses serverDate header to align TraceFlag StartDate/ExpirationDate and ApexLog window under client clock skew', async () => {
        const serverNowMs = Date.now() + 2 * 60 * 60 * 1000;
        const serverDateHeader = new Date(serverNowMs).toUTCString();
        const serverNowSecMs = Math.floor(Date.parse(serverDateHeader) / 1000) * 1000;

        const postedBodies = [];
        const apexLogQueries = [];
        const restRequestFn = jest.fn(async (path, method = 'GET', body = null) => {
            const decoded = decodeURIComponent(path);
            if (decoded.includes('FROM TraceFlag') && method === 'GET') {
                return { serverDate: serverDateHeader, body: { records: [] } };
            }
            if (decoded.includes('FROM DebugLevel')) {
                return {
                    serverDate: serverDateHeader,
                    body: { records: [{ Id: '7dl000000000001AAA', DeveloperName: 'OrgCockpit_Sim_Debug' }] }
                };
            }
            if (decoded === '/tooling/sobjects/TraceFlag' && method === 'POST') {
                postedBodies.push(body);
                return { serverDate: serverDateHeader, body: { id: '7tfSkew00000001AAA' } };
            }
            if (decoded.includes('FROM ApexLog')) {
                apexLogQueries.push(decoded);
                return {
                    serverDate: serverDateHeader,
                    body: {
                        records: [{ Id: '07L000000000077AAA', Operation: 'Apex', Status: 'Success', LogLength: 100 }]
                    }
                };
            }
            if (path.includes('/Body')) {
                return {
                    body: [
                        '66.0 APEX_CODE,FINEST;WORKFLOW,FINER',
                        '10:00:00.001 (1000000)|USER_DEBUG|[1]|INFO|ORGCOCKPIT_SIM_BEGIN:TX_SKEW',
                        '10:00:00.002 (2000000)|USER_DEBUG|[2]|INFO|ORGCOCKPIT_SIM_END:TX_SKEW'
                    ].join('\n')
                };
            }
            return { body: null };
        });

        const simulateDmlFn = jest.fn(async () =>
            JSON.stringify({
                rolledBack: true,
                txId: 'TX_SKEW',
                objectApiName: 'Account',
                operation: 'update',
                summary: { total: 1, succeeded: 1, failed: 0 },
                limits: {},
                rows: []
            })
        );

        const out = await runSimulatedTransactionWithLog({
            simulateDmlFn,
            restRequestFn,
            userId: '005000000000001AAA',
            requestPayload: { txId: 'TX_SKEW', objectApiName: 'Account', operation: 'update', records: [] },
            captureLog: true
        });

        expect(out.logCaptureWarning).toBe('');
        expect(postedBodies).toHaveLength(1);
        expect(Date.parse(postedBodies[0].StartDate)).toBe(serverNowSecMs);
        expect(Date.parse(postedBodies[0].ExpirationDate)).toBe(serverNowSecMs + 15 * 60 * 1000);
        expect(apexLogQueries[0]).toContain(new Date(serverNowSecMs - 30000).toISOString().replace(/\.\d{3}Z$/, 'Z'));
    });
});

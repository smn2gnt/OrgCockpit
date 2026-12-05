import { runSimulatedTransactionWithLog } from '../simulationLogService';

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
});

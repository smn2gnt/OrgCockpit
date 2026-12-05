import {
    buildLimitGauges,
    buildSimulationDiffCsv,
    enrichSimulationDiffsWithLogAttribution,
    filterDiffRows,
    formatChangeSource,
    parseSimulationResponse
} from '../simulationHelper';

describe('simulationHelper', () => {
    it('parses simulation JSON strings and objects safely', () => {
        const parsed = parseSimulationResponse('{"rolledBack":true,"summary":{"total":1}}');
        expect(parsed.rolledBack).toBe(true);
        expect(parsed.summary.total).toBe(1);
        expect(() => parseSimulationResponse('')).toThrow();
        expect(() => parseSimulationResponse('{invalid')).toThrow();
    });

    it('builds governor limit gauges and flags critical telemetry', () => {
        const { gauges, extraTelemetry } = buildLimitGauges({
            queries: { used: 12, max: 100, pct: 12 },
            queryRows: { used: 35000, max: 50000, pct: 70 },
            dmlStatements: { used: 2, max: 150, pct: 1.3 },
            dmlRows: { used: 200, max: 10000, pct: 2 },
            cpuTimeMs: { used: 9000, max: 10000, pct: 90 },
            heapSizeBytes: { used: 20480, max: 6291456, pct: 0.3 },
            publishImmediateDml: { used: 2, max: 150 },
            callouts: { used: 1, max: 100 }
        });

        expect(gauges).toHaveLength(6);
        expect(gauges.find((g) => g.key === 'queries').statusClass).toBe('good');
        expect(gauges.find((g) => g.key === 'queryRows').statusClass).toBe('warn');
        expect(gauges.find((g) => g.key === 'cpuTimeMs').statusClass).toBe('danger');
        expect(gauges.find((g) => g.key === 'heapSizeBytes').usedLabel).toContain('20 KB');

        expect(extraTelemetry).toHaveLength(2);
        expect(extraTelemetry[0].badgeClass).toContain('error');
    });

    it('enriches diffs with log attribution and filters diff rows', () => {
        const sim = {
            rows: [
                {
                    rowNumber: 1,
                    recordId: '001000000000001AAA',
                    success: true,
                    action: 'Updated',
                    diffs: [
                        {
                            apiName: 'Name',
                            label: 'Account Name',
                            isCustom: false,
                            beforeValue: 'Old',
                            afterValue: 'New',
                            changed: true,
                            changeSource: 'USER_INPUT'
                        },
                        {
                            apiName: 'Tier__c',
                            label: 'Tier',
                            isCustom: true,
                            beforeValue: 'Silver',
                            afterValue: 'Gold',
                            changed: true,
                            changeSource: 'TRIGGER_FLOW'
                        },
                        {
                            apiName: 'Score__c',
                            label: 'Score',
                            isCustom: true,
                            beforeValue: '10',
                            afterValue: '25',
                            changed: true,
                            changeSource: 'FORMULA_ROLLUP'
                        },
                        {
                            apiName: 'Rating',
                            label: 'Rating',
                            isCustom: false,
                            beforeValue: 'Warm',
                            afterValue: 'Warm',
                            changed: false,
                            changeSource: 'USER_INPUT'
                        }
                    ]
                }
            ]
        };

        const logAnalysis = {
            fieldAttributions: new Map([
                ['tier__c', [{ sourceType: 'Flow', sourceName: 'Account_After_Save', value: 'Gold' }]]
            ])
        };

        const enriched = enrichSimulationDiffsWithLogAttribution(sim, logAnalysis);
        const diffs = enriched.rows[0].diffs;
        expect(diffs[0].attributedTo).toBe('User Input');
        expect(diffs[1].attributedTo).toBe('Flow: Account_After_Save');
        expect(diffs[2].attributedTo).toBe('Formula / Roll-Up Summary');

        expect(filterDiffRows(diffs, { filterMode: 'changed' })).toHaveLength(3);
        expect(filterDiffRows(diffs, { filterMode: 'automation' })).toHaveLength(2);
        expect(filterDiffRows(diffs, { filterMode: 'all', customOnly: true })).toHaveLength(2);
        expect(filterDiffRows(diffs, { filterMode: 'all', searchTerm: 'Account_After_Save' })).toHaveLength(1);
        expect(formatChangeSource('AUTOMATION_OVERRIDE').label).toBe('Overwritten by Automation');

        const csv = buildSimulationDiffCsv(enriched);
        expect(csv).toContain('Flow: Account_After_Save');
        expect(csv).toContain('Account Name');
    });
});

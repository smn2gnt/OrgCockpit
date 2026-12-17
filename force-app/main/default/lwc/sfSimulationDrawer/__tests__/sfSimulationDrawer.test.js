import { createElement } from 'lwc';
import SfSimulationDrawer from 'c/sfSimulationDrawer';

async function flushPromises() {
    await Promise.resolve();
    await Promise.resolve();
}

describe('c-sf-simulation-drawer', () => {
    afterEach(() => {
        while (document.body.firstChild) {
            document.body.removeChild(document.body.firstChild);
        }
        jest.clearAllMocks();
    });

    it('renders rollback badge, limit gauges, Before vs After diffs, and log analysis tab', async () => {
        const el = createElement('c-sf-simulation-drawer', { is: SfSimulationDrawer });
        el.mode = 'single';
        el.showProceedButton = true;
        el.proceedLabel = 'Apply & Save';
        el.simulationResult = {
            rolledBack: true,
            operation: 'update',
            objectApiName: 'Account',
            durationMs: 42,
            summary: {
                total: 1,
                succeeded: 1,
                failed: 0,
                changedRecordCount: 1,
                totalFieldChanges: 2,
                automationChanges: 1,
                formulaChanges: 1
            },
            limits: {
                queries: { used: 3, max: 100, pct: 3 },
                queryRows: { used: 10, max: 50000, pct: 0 },
                dmlStatements: { used: 2, max: 150, pct: 1.3 },
                dmlRows: { used: 1, max: 10000, pct: 0 },
                cpuTimeMs: { used: 50, max: 10000, pct: 0.5 },
                heapSizeBytes: { used: 4096, max: 6291456, pct: 0.1 },
                publishImmediateDml: { used: 1, max: 150 }
            },
            sideEffectWarnings: [
                { severity: 'critical', message: '1 Publish-Immediately event detected.' },
                { severity: 'advisory', message: 'Rolled back via Savepoint.' }
            ],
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
                            isCustom: true,
                            changeSource: 'TRIGGER_FLOW',
                            attributedTo: 'Flow: Auto_Tier',
                            beforeValue: 'Silver',
                            afterValue: 'Gold'
                        }
                    ]
                }
            ]
        };
        el.logAnalysis = {
            hasLog: true,
            summary: {
                triggersCount: 1,
                flowsCount: 1,
                validationPassCount: 1,
                validationFailCount: 0,
                workflowCount: 0,
                cascadingDmlCount: 1,
                otherObjectDmlCount: 1,
                soqlCount: 1,
                duplicateSoqlCount: 0
            },
            cascadingDml: [
                {
                    id: 'dml_1',
                    op: 'Insert',
                    sobjectType: 'Task',
                    rows: 1,
                    triggeredBy: 'AccountTrigger',
                    isOtherObject: true,
                    durationMs: 4
                }
            ],
            executionSteps: [
                {
                    id: 's1',
                    kind: 'Flow',
                    badgeClass: 'type-badge good',
                    name: 'Auto_Tier',
                    detail: 'Flow Interview',
                    durationMs: 3,
                    lineNumber: 12
                }
            ],
            soqlQueries: [],
            debugLines: []
        };
        el.capturedLog = {
            id: '07L000000000001AAA',
            rawBody: '66.0 APEX_CODE,FINEST',
            operation: 'Apex',
            status: 'Success',
            logLength: 20
        };

        const openLogHandler = jest.fn();
        const proceedHandler = jest.fn();
        el.addEventListener('openlog', openLogHandler);
        el.addEventListener('proceed', proceedHandler);

        document.body.appendChild(el);
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('ROLLED BACK');
        expect(el.shadowRoot.textContent).toContain('Flow: Auto_Tier');
        expect(el.shadowRoot.textContent).toContain('Publish-Immediately Events: 1');

        // Switch to Execution Log Analysis sub-tab
        const logTabBtn = el.shadowRoot.querySelector('button[data-sub="log"]');
        logTabBtn.click();
        await flushPromises();
        expect(el.shadowRoot.textContent).toContain('Task');
        expect(el.shadowRoot.textContent).toContain('Other Object (Rolled Back)');

        // Click Open Full Log button
        const openLogBtn = el.shadowRoot.querySelector('lightning-button[data-action="open-captured-log"]');
        openLogBtn.click();
        expect(openLogHandler).toHaveBeenCalledTimes(1);
        expect(openLogHandler.mock.calls[0][0].detail.logId).toBe('07L000000000001AAA');

        // Click Proceed
        const proceedBtn = el.shadowRoot.querySelector('lightning-button[data-action="proceed-sim"]');
        proceedBtn.click();
        expect(proceedHandler).toHaveBeenCalledTimes(1);
    });

    it('renders affected related records table and dispatches inspectrelated event for pending targets', async () => {
        const el = createElement('c-sf-simulation-drawer', { is: SfSimulationDrawer });
        el.simulationResult = {
            rolledBack: true,
            operation: 'update',
            objectApiName: 'Account',
            summary: {
                total: 1,
                succeeded: 1,
                failed: 0,
                changedRecordCount: 1,
                totalFieldChanges: 1,
                automationChanges: 0,
                formulaChanges: 0,
                relatedRecordsAffected: 2
            },
            limits: {},
            rows: [],
            affectedRelatedRecords: [
                {
                    objectApiName: 'Task',
                    recordId: '00T000000000001AAA',
                    displayName: 'Welcome Call',
                    action: 'Inserted',
                    isNewRecord: true,
                    source: 'DML (Task)',
                    changedFields: [],
                    populatedFields: [
                        { apiName: 'Subject', label: 'Subject', value: 'Welcome Call' },
                        { apiName: 'Priority', label: 'Priority', value: 'High' }
                    ]
                },
                {
                    objectApiName: 'Contact',
                    recordId: '003000000000001AAA',
                    displayName: 'Jane Doe',
                    action: 'Updated',
                    isNewRecord: false,
                    source: 'AccountTrigger',
                    changedFields: [{ apiName: 'Phone', label: 'Phone', beforeValue: null, afterValue: '555-0199' }],
                    populatedFields: []
                }
            ]
        };
        el.pendingRelatedTargets = [{ objectApiName: 'Opportunity', operations: ['Update'] }];

        const inspectRelatedHandler = jest.fn();
        el.addEventListener('inspectrelated', inspectRelatedHandler);

        document.body.appendChild(el);
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('Related Records Affected: 2');
        expect(el.shadowRoot.textContent).toContain('Affected Related Records (Simulated)');
        expect(el.shadowRoot.textContent).toContain('Welcome Call');
        expect(el.shadowRoot.textContent).toContain('Simulated New ID');
        expect(el.shadowRoot.textContent).toContain('Subject = Welcome Call');
        expect(el.shadowRoot.textContent).toContain('Jane Doe (003000000000001AAA)');
        expect(el.shadowRoot.textContent).toContain('Phone: (null) → 555-0199');

        const inspectBtn = el.shadowRoot.querySelector('lightning-button[data-action="inspect-related-targets"]');
        expect(inspectBtn).not.toBeNull();
        inspectBtn.click();
        expect(inspectRelatedHandler).toHaveBeenCalledTimes(1);
        expect(inspectRelatedHandler.mock.calls[0][0].detail.targets).toEqual([
            { objectApiName: 'Opportunity', operations: ['Update'] }
        ]);
    });
});

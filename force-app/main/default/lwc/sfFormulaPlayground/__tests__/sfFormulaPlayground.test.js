import { createElement } from 'lwc';
import SfFormulaPlayground from 'c/sfFormulaPlayground';

jest.mock('@salesforce/apex/OrgCockpitFormulaController.evaluateFormula', () => ({ default: jest.fn() }), {
    virtual: true
});

async function flushPromises() {
    await Promise.resolve();
    await Promise.resolve();
}

describe('c-sf-formula-playground', () => {
    afterEach(() => {
        while (document.body.firstChild) {
            document.body.removeChild(document.body.firstChild);
        }
        jest.clearAllMocks();
    });

    it('evaluates formula in single-record mode with draft overrides and displays referenced fields', async () => {
        const evaluateFormulaFn = jest.fn(async () =>
            JSON.stringify({
                valid: true,
                objectApiName: 'Account',
                returnType: 'STRING',
                autoDetected: true,
                referencedFields: ['Name', 'AnnualRevenue'],
                referencedFieldMeta: [
                    { apiName: 'Name', label: 'Account Name', type: 'string' },
                    { apiName: 'AnnualRevenue', label: 'Annual Revenue', type: 'currency' }
                ],
                rows: [
                    {
                        recordId: '001000000000001AAA',
                        displayName: 'Acme',
                        referencedValues: { Name: 'Acme', AnnualRevenue: '2000000' },
                        value: 'Enterprise: Acme',
                        formattedValue: 'Enterprise: Acme',
                        isNull: false,
                        error: ''
                    }
                ],
                summary: {
                    evaluatedCount: 1,
                    nullCount: 0,
                    errorCount: 0,
                    durationMs: 12,
                    cpuTimeMs: 8,
                    queriesUsed: 1
                }
            })
        );

        const el = createElement('c-sf-formula-playground', { is: SfFormulaPlayground });
        el.objectApiName = 'Account';
        el.objectLabel = 'Account';
        el.recordId = '001000000000001AAA';
        el.fieldsMetadata = [
            { apiName: 'Name', label: 'Account Name' },
            { apiName: 'AnnualRevenue', label: 'Annual Revenue' }
        ];
        el.draftFieldOverrides = { AnnualRevenue: 2000000 };
        el.evaluateFormulaFn = evaluateFormulaFn;

        document.body.appendChild(el);
        await flushPromises();

        await el.loadFormula('IF(AnnualRevenue > 1000000, "Enterprise: " & Name, Name)', { autoEvaluate: true });
        await flushPromises();

        expect(evaluateFormulaFn).toHaveBeenCalledTimes(1);
        const sent = JSON.parse(evaluateFormulaFn.mock.calls[0][0].requestJson);
        expect(sent.mode).toBe('record');
        expect(sent.fieldOverrides).toEqual({ AnnualRevenue: 2000000 });

        expect(el.shadowRoot.textContent).toContain('STRING (Auto-Detected)');
        expect(el.shadowRoot.textContent).toContain('Enterprise: Acme');
        expect(el.shadowRoot.textContent).toContain('Draft Edit Applied');
    });

    it('renders compile error when Formula.builder() fails validation', async () => {
        const evaluateFormulaFn = jest.fn(async () =>
            JSON.stringify({
                valid: false,
                compileError: 'Field BadField__c does not exist on Account.'
            })
        );

        const el = createElement('c-sf-formula-playground', { is: SfFormulaPlayground });
        el.objectApiName = 'Account';
        el.evaluateFormulaFn = evaluateFormulaFn;
        document.body.appendChild(el);
        await flushPromises();

        const ta = el.shadowRoot.querySelector('.formula-editor-textarea');
        ta.value = 'BadField__c + 1';
        ta.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        const btn = el.shadowRoot.querySelector('lightning-button[data-action="evaluate-formula"]');
        btn.click();
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('Field BadField__c does not exist on Account.');
    });
});

import { buildFormulaResultsCsv, normalizeFieldsForPicker, parseFormulaEvalResponse } from '../formulaPlaygroundHelper';

describe('formulaPlaygroundHelper', () => {
    it('parses formula evaluation JSON safely', () => {
        const res = parseFormulaEvalResponse('{"valid":true,"returnType":"STRING"}');
        expect(res.valid).toBe(true);
        expect(res.returnType).toBe('STRING');
        expect(() => parseFormulaEvalResponse('')).toThrow();
    });

    it('normalizes and sorts field picker metadata', () => {
        const fields = normalizeFieldsForPicker([
            { name: 'Website', label: 'Website', typeDisplay: 'URL' },
            { apiName: 'AnnualRevenue', label: 'Annual Revenue', typeLabel: 'CURRENCY' }
        ]);
        expect(fields.map((f) => f.apiName)).toEqual(['AnnualRevenue', 'Website']);
    });

    it('builds CSV export from formula batch results', () => {
        const csv = buildFormulaResultsCsv({
            returnType: 'STRING',
            referencedFields: ['Name', 'Industry'],
            rows: [
                {
                    recordId: '001000000000001AAA',
                    displayName: 'Acme',
                    referencedValues: { Name: 'Acme', Industry: 'Tech' },
                    formattedValue: 'Acme - Tech',
                    error: ''
                }
            ]
        });
        expect(csv).toContain('Record ID,Display Name,Name,Industry,Formula Result,Return Type,Error');
        expect(csv).toContain('Acme - Tech');
    });
});

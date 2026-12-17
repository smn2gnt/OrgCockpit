import { buildQueryGrid, filterQueryRows, flattenRecordWithSubqueries } from '../queryResults';

describe('queryResults', () => {
    describe('flattenRecordWithSubqueries', () => {
        it('flattens parent relationships, summarizes child subqueries, and strips attributes', () => {
            const record = {
                attributes: { type: 'Account' },
                Id: '001000000000001AAA',
                Name: 'Acme Corp',
                Owner: {
                    attributes: { type: 'User' },
                    Name: 'Ada Lovelace'
                },
                Contacts: {
                    records: [
                        { Id: '003000000000001AAA', LastName: 'Hopper' },
                        { Id: '003000000000002AAA', LastName: 'Turing' }
                    ]
                }
            };

            const flat = {};
            const subqueries = {};
            flattenRecordWithSubqueries(record, '', flat, subqueries);

            expect(flat).toEqual({
                Id: '001000000000001AAA',
                Name: 'Acme Corp',
                'Owner.Name': 'Ada Lovelace',
                Contacts: '[2 child record(s)]'
            });
            expect(subqueries.Contacts).toHaveLength(2);
            expect(flat.attributes).toBeUndefined();
        });
    });

    describe('buildQueryGrid', () => {
        it('builds grid rows with SOSL _Object column and supports incremental batch appending', () => {
            const firstBatch = buildQueryGrid(
                [{ attributes: { type: 'Account' }, Id: '001000000000001AAA', Name: 'Alpha' }],
                { query: 'FIND {Alpha}', isFind: true }
            );
            expect(firstBatch.queryColumns).toEqual(['_Object', 'Id', 'Name']);
            expect(firstBatch.queryRows).toHaveLength(1);
            expect(firstBatch.queryRows[0]._rawNum).toBeUndefined();
            expect(firstBatch.queryRows[0]._rowNum).toBe(1);

            const secondBatch = buildQueryGrid(
                [{ attributes: { type: 'Contact' }, Id: '003000000000001AAA', LastName: 'Beta' }],
                {
                    query: 'FIND {Beta}',
                    isFind: true,
                    queryColumns: firstBatch.queryColumns,
                    queryRows: firstBatch.queryRows
                }
            );
            expect(secondBatch.queryColumns).toEqual(['_Object', 'Id', 'Name', 'LastName']);
            expect(secondBatch.queryRows).toHaveLength(2);
            expect(secondBatch.queryRows[1]._rowNum).toBe(2);
            expect(secondBatch.queryRows[1]._rawIndex).toBe(1);
        });

        it('populates headers from SELECT clause when 0 rows are returned', () => {
            const emptyGrid = buildQueryGrid([], {
                query: 'SELECT Id, Name, Owner.Email FROM Account WHERE Name = null',
                isFind: false
            });
            expect(emptyGrid.queryColumns).toEqual(['Id', 'Name', 'Owner.Email']);
            expect(emptyGrid.queryRows).toEqual([]);
        });
    });

    describe('filterQueryRows', () => {
        const rows = [
            { _rowKey: '1', _rawFlat: { Name: 'Zebra', AnnualRevenue: 500, Industry: 'Energy' } },
            { _rowKey: '2', _rawFlat: { Name: 'Alpha', AnnualRevenue: 1200, Industry: 'Tech' } },
            { _rowKey: '3', _rawFlat: { Name: 'Beta', AnnualRevenue: null, Industry: 'Tech' } }
        ];

        it('filters by global search and per-column filters', () => {
            const techOnly = filterQueryRows(rows, '', { Industry: 'tech' }, '', true);
            expect(techOnly.map((r) => r._rowKey)).toEqual(['2', '3']);

            const globalMatch = filterQueryRows(rows, 'alpha', {}, '', true);
            expect(globalMatch.map((r) => r._rowKey)).toEqual(['2']);
        });

        it('sorts numerically ascending/descending and keeps null/empty values last', () => {
            const asc = filterQueryRows(rows, '', {}, 'AnnualRevenue', true);
            expect(asc.map((r) => r._rowKey)).toEqual(['1', '2', '3']);

            const desc = filterQueryRows(rows, '', {}, 'AnnualRevenue', false);
            expect(desc.map((r) => r._rowKey)).toEqual(['2', '1', '3']);
        });
    });
});

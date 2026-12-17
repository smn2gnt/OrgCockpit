import { deleteApexLogsInBatches, fetchAllApexLogIds } from '../debugLogsService';

describe('debugLogsService', () => {
    it('fetchAllApexLogIds paginates nextRecordsUrl, deduplicates IDs, and filters by userId', async () => {
        const restRequest = jest.fn(async (path) => {
            if (path.startsWith('/tooling/query/?q=')) {
                return {
                    body: {
                        done: false,
                        nextRecordsUrl: '/services/data/v66.0/tooling/query/01gxx-next',
                        records: [{ Id: '07L000000000001AAA' }, { Id: '07L000000000002AAA' }]
                    }
                };
            }
            return {
                body: {
                    done: true,
                    records: [{ Id: '07L000000000002AAA' }, { Id: '07L000000000003AAA' }]
                }
            };
        });

        const ids = await fetchAllApexLogIds(restRequest, { userId: "005000000000001'AA" });
        expect(ids).toEqual(['07L000000000001AAA', '07L000000000002AAA', '07L000000000003AAA']);
        expect(restRequest).toHaveBeenCalledTimes(2);
        const firstQuery = decodeURIComponent(restRequest.mock.calls[0][0]);
        expect(firstQuery).toContain("WHERE LogUserId = '005000000000001\\'AA'");
        expect(restRequest.mock.calls[1][0]).toBe('/services/data/v66.0/tooling/query/01gxx-next');
    });

    it('deleteApexLogsInBatches chunks into 200-record batches, reports progress, and handles ENTITY_IS_DELETED', async () => {
        const ids = Array.from({ length: 205 }, (_, i) => `07L000000000${String(i).padStart(3, '0')}AAA`);
        const progressSnapshots = [];
        const restRequest = jest.fn(async (path, method) => {
            expect(method).toBe('DELETE');
            const query = path.split('?')[1] || '';
            const idsParam = new URLSearchParams(query).get('ids') || '';
            const chunk = idsParam.split(',').filter(Boolean);
            return {
                body: chunk.map((id, idx) =>
                    idx === 0
                        ? {
                              id,
                              success: false,
                              errors: [{ statusCode: 'ENTITY_IS_DELETED', message: 'entity is deleted' }]
                          }
                        : { id, success: true, errors: [] }
                )
            };
        });

        const summary = await deleteApexLogsInBatches(restRequest, ids, {
            onProgress: (p) => progressSnapshots.push(p)
        });

        expect(restRequest).toHaveBeenCalledTimes(2);
        expect(restRequest.mock.calls[0][0]).toContain('/composite/sobjects?ids=');
        expect(restRequest.mock.calls[0][0]).toContain('&allOrNone=false');
        expect(summary).toEqual({
            total: 205,
            deleted: 205,
            failed: 0,
            errors: []
        });
        expect(progressSnapshots).toEqual([
            { processed: 200, deleted: 200, failed: 0, total: 205 },
            { processed: 205, deleted: 205, failed: 0, total: 205 }
        ]);
    });

    it('deleteApexLogsInBatches reports partial failures accurately', async () => {
        const restRequest = jest.fn(async () => ({
            body: [
                { id: '07L000000000001AAA', success: true, errors: [] },
                {
                    id: '07L000000000002AAA',
                    success: false,
                    errors: [{ statusCode: 'INSUFFICIENT_ACCESS_OR_READONLY', message: 'Cannot delete log' }]
                }
            ]
        }));

        const summary = await deleteApexLogsInBatches(restRequest, ['07L000000000001AAA', '07L000000000002AAA']);
        expect(summary).toEqual({
            total: 2,
            deleted: 1,
            failed: 1,
            errors: ['INSUFFICIENT_ACCESS_OR_READONLY: Cannot delete log']
        });
    });

    it('deleteApexLogsInBatches falls back to Tooling single DELETE when composite/sobjects fails', async () => {
        const restRequest = jest.fn(async (path, method) => {
            expect(method).toBe('DELETE');
            if (path.startsWith('/composite/sobjects')) {
                const err = new Error('HTTP 405 Method Not Allowed');
                err.status = 405;
                throw err;
            }
            if (path.includes('07L000000000002AAA')) {
                const notFound = new Error('HTTP 404 Not Found');
                notFound.status = 404;
                throw notFound;
            }
            if (path.includes('07L000000000003AAA')) {
                throw new Error('Permission denied');
            }
            return { body: null };
        });

        const summary = await deleteApexLogsInBatches(restRequest, [
            '07L000000000001AAA',
            '07L000000000002AAA',
            '07L000000000003AAA'
        ]);

        expect(restRequest).toHaveBeenCalledTimes(4);
        expect(summary).toEqual({
            total: 3,
            deleted: 2,
            failed: 1,
            errors: ['Permission denied']
        });
    });
});

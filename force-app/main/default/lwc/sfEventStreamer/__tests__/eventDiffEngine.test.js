import { canonicalizeJson, computeEventDiff, computeStructuredDiff, computeUnifiedJsonLines } from '../eventDiffEngine';

describe('eventDiffEngine', () => {
    it('canonicalizes object keys alphabetically while preserving array order', () => {
        const input = {
            z: 1,
            a: { d: 4, b: 2 },
            arr: [{ y: 2, x: 1 }, 'hello']
        };
        const out = canonicalizeJson(input);
        expect(Object.keys(out)).toEqual(['a', 'arr', 'z']);
        expect(Object.keys(out.a)).toEqual(['b', 'd']);
        expect(Object.keys(out.arr[0])).toEqual(['x', 'y']);
        expect(out.arr[1]).toBe('hello');
    });

    it('computes recursive structured diff across added, removed, changed, and unchanged paths', () => {
        const left = {
            Name: 'Acme',
            Rating: 'Warm',
            RemovedField: 'old',
            ChangeEventHeader: {
                changeType: 'UPDATE',
                changedFields: ['Name']
            }
        };
        const right = {
            Name: 'Acme Corp',
            Rating: 'Warm',
            AddedField: 42,
            ChangeEventHeader: {
                changeType: 'UPDATE',
                changedFields: ['Name', 'Industry']
            }
        };

        const { entries, summary } = computeStructuredDiff(left, right);
        expect(summary).toEqual({
            added: 2,
            removed: 1,
            changed: 1,
            unchanged: 3,
            total: 7,
            hasChanges: true
        });

        const byPath = new Map(entries.map((e) => [e.path, e]));
        expect(byPath.get('Name')).toMatchObject({ status: 'changed', beforeText: 'Acme', afterText: 'Acme Corp' });
        expect(byPath.get('Rating')).toMatchObject({ status: 'unchanged' });
        expect(byPath.get('RemovedField')).toMatchObject({ status: 'removed', beforeText: 'old', afterText: '' });
        expect(byPath.get('AddedField')).toMatchObject({ status: 'added', beforeText: '', afterText: '42' });
        expect(byPath.get('ChangeEventHeader.changedFields[1]')).toMatchObject({
            status: 'added',
            afterText: 'Industry'
        });
    });

    it('computes canonical unified JSON line diff ignoring key ordering and supports linear fallback', () => {
        const left = { b: 2, a: 1, status: 'Draft' };
        const right = { status: 'Shipped', a: 1, b: 2 };

        const lines = computeUnifiedJsonLines(left, right);
        const removed = lines.filter((l) => l.prefix === '-');
        const added = lines.filter((l) => l.prefix === '+');
        expect(removed).toHaveLength(1);
        expect(removed[0].text).toContain('"status": "Draft"');
        expect(added).toHaveLength(1);
        expect(added[0].text).toContain('"status": "Shipped"');

        // Fallback path when maxLcsLines is smaller than changed mid-section
        const fallbackLines = computeUnifiedJsonLines({ a: 1, b: 2, c: 3 }, { a: 9, b: 8, c: 7 }, 1);
        expect(fallbackLines.some((l) => l.prefix === '-')).toBe(true);
        expect(fallbackLines.some((l) => l.prefix === '+')).toBe(true);
    });

    it('switches cleanly between payload and full envelope scopes in computeEventDiff', () => {
        const evtA = {
            payload: { Status__c: 'New' },
            rawMessage: {
                channel: '/event/Order__e',
                data: { event: { replayId: 1 }, payload: { Status__c: 'New' } }
            }
        };
        const evtB = {
            payload: { Status__c: 'New' },
            rawMessage: {
                channel: '/event/Order__e',
                data: { event: { replayId: 2 }, payload: { Status__c: 'New' } }
            }
        };

        const payloadDiff = computeEventDiff(evtA, evtB, { scope: 'payload' });
        expect(payloadDiff.summary.hasChanges).toBe(false);

        const envelopeDiff = computeEventDiff(evtA, evtB, { scope: 'envelope' });
        expect(envelopeDiff.summary.hasChanges).toBe(true);
        expect(envelopeDiff.entries.find((e) => e.path === 'data.event.replayId')).toMatchObject({
            status: 'changed',
            beforeText: '1',
            afterText: '2'
        });
    });
});

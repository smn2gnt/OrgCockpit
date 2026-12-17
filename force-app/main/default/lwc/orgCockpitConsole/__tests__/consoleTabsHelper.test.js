import { extractConsoleRecordTabs, findMatchingConsoleTabIds, pickDefaultDiffTabPair } from '../consoleTabsHelper';

describe('consoleTabsHelper', () => {
    const sampleTabs = [
        {
            tabId: 'ctab_1',
            title: 'Acme Corp',
            recordId: '0015g00000ABCDE',
            objectApiName: 'Account',
            focused: false,
            subtabs: [
                {
                    tabId: 'ctab_1_sub_1',
                    parentTabId: 'ctab_1',
                    isSubtab: true,
                    title: 'Jane Doe',
                    focused: false,
                    pageReference: {
                        attributes: {
                            recordId: '0035g00000XYZ12AA1',
                            objectApiName: 'Contact'
                        }
                    }
                },
                {
                    tabId: 'ctab_1_sub_2',
                    parentTabId: 'ctab_1',
                    isSubtab: true,
                    title: 'Global Holdings',
                    url: '/lightning/r/Account/0015g00000FGHIJAA1/view',
                    focused: true
                }
            ]
        },
        {
            tabId: 'ctab_2',
            title: 'OrgCockpit',
            url: '/lightning/n/OrgCockpit',
            focused: false
        },
        {
            tabId: 'ctab_3',
            title: 'Acme Corp Duplicate',
            recordId: '0015g00000ABCDEAA5',
            objectApiName: 'Account',
            focused: false
        }
    ];

    it('extracts deduplicated record tabs recursively across primary tabs and subtabs', () => {
        const extracted = extractConsoleRecordTabs(sampleTabs);
        expect(extracted).toHaveLength(3);
        expect(extracted[0]).toMatchObject({
            tabId: 'ctab_1',
            recordId: '0015g00000ABCDEAA5',
            objectApiName: 'Account',
            title: 'Acme Corp',
            isSubtab: false
        });
        expect(extracted[1]).toMatchObject({
            tabId: 'ctab_1_sub_1',
            parentTabId: 'ctab_1',
            recordId: '0035g00000XYZ12AA1',
            objectApiName: 'Contact',
            isSubtab: true
        });
        expect(extracted[2]).toMatchObject({
            tabId: 'ctab_1_sub_2',
            parentTabId: 'ctab_1',
            recordId: '0015g00000FGHIJAA1',
            isFocused: true,
            isSubtab: true
        });
    });

    it('finds all matching tab IDs (including duplicates) for refreshTab', () => {
        const matched = findMatchingConsoleTabIds(sampleTabs, ['0015g00000ABCDE', '0035g00000XYZ12AA1']);
        expect(matched).toEqual(['ctab_1', 'ctab_1_sub_1', 'ctab_3']);
    });

    it('picks focused tab on Left and prefers same object/prefix on Right for default diff pair', () => {
        const extracted = extractConsoleRecordTabs(sampleTabs);
        const pair = pickDefaultDiffTabPair(extracted);
        expect(pair).toEqual({
            leftId: '0015g00000FGHIJAA1',
            rightId: '0015g00000ABCDEAA5'
        });

        // Falls back to adjacent tab when no same-type tab exists
        const mixed = [
            { recordId: '0015g00000ABCDEAA5', objectApiName: 'Account', isFocused: true },
            { recordId: '0035g00000XYZ12AA1', objectApiName: 'Contact', isFocused: false }
        ];
        expect(pickDefaultDiffTabPair(mixed)).toEqual({
            leftId: '0015g00000ABCDEAA5',
            rightId: '0035g00000XYZ12AA1'
        });
        expect(pickDefaultDiffTabPair([])).toEqual({ leftId: '', rightId: '' });
    });
});

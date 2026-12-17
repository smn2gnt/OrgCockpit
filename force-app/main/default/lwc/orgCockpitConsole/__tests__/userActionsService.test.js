import {
    assignPermissionSet,
    assignPermissionSetGroup,
    disableUserTraceFlags,
    enableUserTraceFlag,
    loadAvailablePermSetGroups,
    loadAvailablePermSets,
    loadDebugLevels,
    loadUserContext,
    loadUserPermissions,
    removePermissionSetAssignment,
    resetUserPassword,
    searchUsers,
    setUserDebugMode,
    setUserFrozen
} from '../userActionsService';

describe('userActionsService', () => {
    it('searches users and normalizes response records', async () => {
        const restRequest = jest.fn().mockResolvedValue({
            body: {
                records: [
                    {
                        Id: '005000000000002AAA',
                        Name: 'Jordan Taylor',
                        Alias: 'jtaylor',
                        Username: 'jordan@example.com',
                        Email: 'jordan@example.com',
                        IsActive: true,
                        UserType: 'Standard',
                        Profile: { Name: 'System Administrator' },
                        UserRole: { Name: 'Admin' }
                    }
                ]
            }
        });

        const users = await searchUsers(restRequest, 'jordan', { activeFilter: 'active' });
        expect(restRequest).toHaveBeenCalledTimes(1);
        expect(restRequest.mock.calls[0][0]).toContain('/search/?q=');
        expect(users).toEqual([
            {
                id: '005000000000002AAA',
                name: 'Jordan Taylor',
                alias: 'jtaylor',
                username: 'jordan@example.com',
                email: 'jordan@example.com',
                isActive: true,
                userType: 'Standard',
                profileName: 'System Administrator',
                roleName: 'Admin'
            }
        ]);
    });

    it('falls back to SOQL contains when SOSL returns 0 records and uses prefix SOQL for 1-char terms', async () => {
        const restRequest = jest.fn(async (path) => {
            if (path.startsWith('/search/?q=')) {
                return { body: { searchRecords: [] } };
            }
            return {
                body: {
                    records: [
                        {
                            Id: '0050I00000PROF01AA',
                            Name: 'Alex Admin',
                            Username: 'alex@example.com',
                            IsActive: true,
                            UserType: 'Standard',
                            Profile: { Name: 'System Administrator' }
                        }
                    ]
                }
            };
        });

        const fallbackUsers = await searchUsers(restRequest, 'System Admin', {
            activeFilter: 'active',
            cancelKey: 'user_search'
        });
        expect(restRequest).toHaveBeenCalledTimes(2);
        expect(restRequest.mock.calls[0][0]).toContain('/search/?q=');
        expect(restRequest.mock.calls[0][4]).toEqual({ cancelKey: 'user_search' });
        expect(restRequest.mock.calls[1][0]).toContain('/query/?q=');
        expect(fallbackUsers[0].name).toBe('Alex Admin');

        restRequest.mockClear();
        await searchUsers(restRequest, 'a', { activeFilter: 'active' });
        expect(restRequest).toHaveBeenCalledTimes(1);
        expect(decodeURIComponent(restRequest.mock.calls[0][0])).toContain("Name LIKE 'a%'");
    });

    it('loads user context and degrades gracefully when UserLogin or TraceFlag queries fail', async () => {
        const restRequest = jest.fn(async (path) => {
            if (path.includes('FROM%20User%20WHERE')) {
                return {
                    body: {
                        records: [
                            {
                                Id: '005000000000002AAA',
                                Name: 'Jordan Taylor',
                                UserType: 'Standard',
                                IsActive: true,
                                UserPreferencesUserDebugModePref: true
                            }
                        ]
                    }
                };
            }
            if (path.includes('UserLogin')) {
                throw new Error('403 Insufficient Privileges');
            }
            if (path.includes('TraceFlag')) {
                throw new Error('Tooling API restricted');
            }
            return { body: { records: [] } };
        });

        const ctx = await loadUserContext(restRequest, '005000000000002AAA');
        expect(ctx.user.Name).toBe('Jordan Taylor');
        expect(ctx.userLogin).toBeNull();
        expect(ctx.freezeSupported).toBe(false);
        expect(ctx.traceFlagSummary.isActive).toBe(false);
        expect(ctx.traceFlagError).toContain('Tooling API restricted');
        expect(ctx.debugModeUnsupported).toBe(false);
    });

    it('falls back when UserPreferencesUserDebugModePref throws INVALID_FIELD and loads NetworkMember for portal users', async () => {
        let userCalls = 0;
        const restRequest = jest.fn(async (path) => {
            if (path.includes('FROM%20User%20WHERE')) {
                userCalls++;
                if (userCalls === 1) {
                    throw new Error('INVALID_FIELD: No such column UserPreferencesUserDebugModePref');
                }
                return {
                    body: {
                        records: [
                            {
                                Id: '0050I00000PORTALAA',
                                Name: 'Portal User',
                                UserType: 'PowerPartner',
                                ContactId: '0030I0000000001AAA',
                                IsActive: true
                            }
                        ]
                    }
                };
            }
            if (path.includes('UserLogin')) {
                return { body: { records: [{ Id: '0Yw001', IsFrozen: false }] } };
            }
            if (path.includes('NetworkMember')) {
                return {
                    body: {
                        records: [{ NetworkId: '0DB000000000001AAA', Network: { Name: 'Partner Hub', Status: 'Live' } }]
                    }
                };
            }
            return { body: { records: [] } };
        });

        const ctx = await loadUserContext(restRequest, '0050I00000PORTALAA', {
            userHint: { userType: 'PowerPartner' }
        });
        expect(ctx.debugModeUnsupported).toBe(true);
        expect(ctx.freezeSupported).toBe(true);
        expect(ctx.userNetworks).toEqual([{ networkId: '0DB000000000001AAA', name: 'Partner Hub', status: 'Live' }]);

        restRequest.mockClear();
        const skippedCtx = await loadUserContext(restRequest, '0050I00000PORTALAA', {
            skipDebugModeField: true
        });
        expect(skippedCtx.debugModeUnsupported).toBe(true);
        expect(
            restRequest.mock.calls.some(([p]) => decodeURIComponent(p).includes('UserPreferencesUserDebugModePref'))
        ).toBe(false);
    });

    it('creates a TraceFlag and default OrgCockpit_Debug DebugLevel when none exist', async () => {
        const calls = [];
        const restRequest = jest.fn(async (path, method = 'GET', body = null) => {
            calls.push({ path, method, body });
            if (path.includes('FROM%20TraceFlag') && method === 'GET') {
                return { body: { records: [] } };
            }
            if (path.includes('FROM%20DebugLevel') && method === 'GET') {
                return { body: { records: [] } };
            }
            if (path === '/tooling/sobjects/DebugLevel' && method === 'POST') {
                return { body: { id: '7dlCreated001' } };
            }
            if (path === '/tooling/sobjects/TraceFlag' && method === 'POST') {
                return { body: { id: '7tfCreated001' } };
            }
            return { body: {} };
        });

        const res = await enableUserTraceFlag(restRequest, '005000000000002AAA', { durationMinutes: 2000 });
        expect(calls.some((c) => c.path === '/tooling/sobjects/DebugLevel' && c.method === 'POST')).toBe(true);
        const tfCreate = calls.find((c) => c.path === '/tooling/sobjects/TraceFlag' && c.method === 'POST');
        expect(tfCreate.body.DebugLevelId).toBe('7dlCreated001');
        expect(tfCreate.body.LogType).toBe('USER_DEBUG');
        // Clamped to 1440 minutes (24 hours)
        const durationMs =
            new Date(tfCreate.body.ExpirationDate).getTime() - new Date(tfCreate.body.StartDate).getTime();
        expect(Math.round(durationMs / 60000)).toBe(1440);
        expect(res.traceFlagSummary.isActive).toBe(true);
    });

    it('extends an active TraceFlag and deletes flags on disable', async () => {
        const futureSoon = new Date(Date.now() + 5 * 60000).toISOString();
        const restRequest = jest.fn(async (path, method = 'GET') => {
            if (path.includes('FROM%20TraceFlag') && method === 'GET') {
                return {
                    body: {
                        records: [{ Id: '7tfExisting1', ExpirationDate: futureSoon, DebugLevelId: '7dlExisting' }]
                    }
                };
            }
            return { body: {} };
        });

        await enableUserTraceFlag(restRequest, '005000000000002AAA', {
            durationMinutes: 60,
            debugLevelId: '7dlCustom'
        });
        expect(restRequest).toHaveBeenCalledWith(
            '/tooling/sobjects/TraceFlag/7tfExisting1',
            'PATCH',
            expect.objectContaining({ DebugLevelId: '7dlCustom' })
        );

        const disabled = await disableUserTraceFlags(restRequest, '005000000000002AAA');
        expect(disabled.deletedCount).toBe(1);
        expect(disabled.traceFlagSummary.isActive).toBe(false);
        expect(restRequest).toHaveBeenCalledWith('/tooling/sobjects/TraceFlag/7tfExisting1', 'DELETE');
    });

    it('executes Debug Mode, Reset Password, Freeze, DebugLevels, and PermissionSet mutations', async () => {
        const restRequest = jest.fn(async (path) => {
            if (path.includes('FROM%20DebugLevel')) {
                return {
                    body: { records: [{ Id: '7dl001', DeveloperName: 'OrgCockpit_Debug', MasterLabel: 'Debug' }] }
                };
            }
            if (path.includes('FROM%20PermissionSetAssignment')) {
                return {
                    body: {
                        records: [
                            {
                                Id: '0Pa001',
                                PermissionSetId: '0PS001',
                                PermissionSet: { Name: 'Admin_PS', Label: 'Admin PS', IsOwnedByProfile: false }
                            }
                        ]
                    }
                };
            }
            if (path.includes('FROM%20PermissionSet%20WHERE')) {
                return {
                    body: {
                        records: [
                            { Id: '0PS001', Name: 'Admin_PS', Label: 'Admin PS', Type: 'Regular' },
                            { Id: '0PSGrp', Name: 'Grp_Container', Label: 'Grp', Type: 'Group' }
                        ]
                    }
                };
            }
            if (path.includes('FROM%20PermissionSetGroup')) {
                return { body: { records: [{ Id: '0PG001', DeveloperName: 'PSG_A', MasterLabel: 'PSG A' }] } };
            }
            return { body: { id: '0PaNew' } };
        });

        await setUserDebugMode(restRequest, '005000000000002AAA', true);
        expect(restRequest).toHaveBeenCalledWith('/sobjects/User/005000000000002AAA', 'PATCH', {
            UserPreferencesUserDebugModePref: true
        });

        await resetUserPassword(restRequest, '005000000000002AAA');
        expect(restRequest).toHaveBeenCalledWith('/sobjects/User/005000000000002AAA/password', 'DELETE');

        await setUserFrozen(restRequest, '0Yw000000000001AAA', true);
        expect(restRequest).toHaveBeenCalledWith('/sobjects/UserLogin/0Yw000000000001AAA', 'PATCH', {
            IsFrozen: true
        });

        const levels = await loadDebugLevels(restRequest);
        expect(levels).toHaveLength(1);

        const perms = await loadUserPermissions(restRequest, '005000000000002AAA');
        expect(perms.permSets).toHaveLength(1);

        const availPs = await loadAvailablePermSets(restRequest);
        expect(availPs).toHaveLength(1);
        expect(availPs[0].name).toBe('Admin_PS');

        const availPsg = await loadAvailablePermSetGroups(restRequest);
        expect(availPsg).toHaveLength(1);

        await assignPermissionSet(restRequest, '005000000000002AAA', '0PS001');
        expect(restRequest).toHaveBeenCalledWith('/sobjects/PermissionSetAssignment', 'POST', {
            AssigneeId: '005000000000002AAA',
            PermissionSetId: '0PS001'
        });

        await assignPermissionSetGroup(restRequest, '005000000000002AAA', '0PG001');
        expect(restRequest).toHaveBeenCalledWith('/sobjects/PermissionSetAssignment', 'POST', {
            AssigneeId: '005000000000002AAA',
            PermissionSetGroupId: '0PG001'
        });

        await removePermissionSetAssignment(restRequest, '0Pa001');
        expect(restRequest).toHaveBeenCalledWith('/sobjects/PermissionSetAssignment/0Pa001', 'DELETE');
    });
});

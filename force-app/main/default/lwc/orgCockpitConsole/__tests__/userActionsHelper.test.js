import {
    buildSelectedUserViewModel,
    buildUserDetailQuery,
    buildUserSearchQuery,
    buildUserSoslSearchQuery,
    buildUserUrls,
    canUseSoslSearch,
    deriveMyDomainOrigin,
    escapeSoqlLike,
    escapeSoqlLiteral,
    escapeSoslTerm,
    evaluateLoginAsEligibility,
    formatTraceFlagSummary,
    isValidUserId,
    localeToFlag,
    partitionPermissionSetAssignments,
    sortUserSearchResults,
    to18CharId
} from '../userActionsHelper';

describe('userActionsHelper', () => {
    describe('SOQL escaping and ID helpers', () => {
        it('escapes backslashes, single quotes, and LIKE wildcards', () => {
            expect(escapeSoqlLiteral("O'Reilly\\Team")).toBe("O\\'Reilly\\\\Team");
            expect(escapeSoqlLike("50%_O'Reilly")).toBe("50\\%\\_O\\'Reilly");
        });

        it('validates 005 User IDs and converts 15-char IDs to 18-char', () => {
            expect(isValidUserId('005000000000002')).toBe(true);
            expect(isValidUserId('005000000000002AAA')).toBe(true);
            expect(isValidUserId('001000000000002AAA')).toBe(false);
            expect(isValidUserId('not-an-id')).toBe(false);
            expect(to18CharId('0015g00000ABCDE')).toBe('0015g00000ABCDEAA5');
        });
    });

    describe('buildUserSearchQuery', () => {
        it('queries directly by 18-char Id when given a 15-char 005 User ID', () => {
            const q = buildUserSearchQuery('0055g00000ABCDE');
            expect(q).toContain("WHERE Id = '0055g00000ABCDEAA5' LIMIT 1");
        });

        it('applies active, userType, and escaped keyword LIKE filters', () => {
            const q = buildUserSearchQuery("O'Connor_10%", {
                activeFilter: 'inactive',
                userTypeFilter: 'portal',
                limit: 15
            });
            expect(q).toContain('IsActive = false');
            expect(q).toContain("UserType IN ('CustomerSuccess'");
            expect(q).toContain("Name LIKE '%O\\'Connor\\_10\\%%'");
            expect(q).toContain('LIMIT 15');
        });

        it('queries default recent users when term is empty and activeFilter is all', () => {
            const q = buildUserSearchQuery('', { activeFilter: 'all', userTypeFilter: 'all', limit: 200 });
            expect(q).not.toContain(' WHERE ');
            expect(q).toContain('ORDER BY LastModifiedDate DESC LIMIT 100');
        });

        it('supports prefix matchMode for 1-char selective SOQL searches', () => {
            const q = buildUserSearchQuery('a', { activeFilter: 'active', matchMode: 'prefix', limit: 25 });
            expect(q).toContain("Name LIKE 'a%'");
            expect(q).toContain("Username LIKE 'a%'");
            expect(q).not.toContain("Name LIKE '%a%'");
            expect(q).not.toContain('Profile.Name LIKE');
        });

        it('builds indexed SOSL search queries and escapes reserved SOSL characters', () => {
            expect(escapeSoslTerm('  *jane-doe&co* ')).toBe('jane\\-doe\\&co');
            expect(canUseSoslSearch('a')).toBe(false);
            expect(canUseSoslSearch('0055g00000ABCDE')).toBe(false);
            expect(canUseSoslSearch('an')).toBe(true);

            const sosl = buildUserSoslSearchQuery('jane-doe', {
                activeFilter: 'active',
                userTypeFilter: 'standard',
                limit: 25
            });
            expect(sosl).toContain('FIND {jane\\-doe*} IN ALL FIELDS RETURNING User(');
            expect(sosl).toContain("WHERE IsActive = true AND UserType = 'Standard' LIMIT 25");
        });

        it('sorts normalized user results by active status, last login desc, and name asc', () => {
            const sorted = sortUserSearchResults([
                { id: '3', name: 'Inactive User', isActive: false, lastLoginDate: '2026-11-25T10:00:00Z' },
                { id: '2', name: 'Beta User', isActive: true, lastLoginDate: '2026-11-20T10:00:00Z' },
                { id: '1', name: 'Alpha User', isActive: true, lastLoginDate: '2026-11-24T10:00:00Z' },
                { id: '4', name: 'No Login User', isActive: true, lastLoginDate: '' }
            ]);
            expect(sorted.map((u) => u.id)).toEqual(['1', '2', '4', '3']);
        });

        it('supports userDetail fallback without UserPreferencesUserDebugModePref', () => {
            expect(buildUserDetailQuery('0055g00000ABCDE', true)).toContain('UserPreferencesUserDebugModePref');
            expect(buildUserDetailQuery('0055g00000ABCDE', false)).not.toContain('UserPreferencesUserDebugModePref');
        });
    });

    describe('deriveMyDomainOrigin and buildUserUrls', () => {
        it('maps commercial, sandbox, scratch, develop, setup, gov, and China origins', () => {
            expect(deriveMyDomainOrigin('https://acme.lightning.force.com')).toBe('https://acme.my.salesforce.com');
            expect(deriveMyDomainOrigin('https://acme--qa.sandbox.lightning.force.com')).toBe(
                'https://acme--qa.sandbox.my.salesforce.com'
            );
            expect(deriveMyDomainOrigin('https://acme--scratch.scratch.lightning.force.com')).toBe(
                'https://acme--scratch.scratch.my.salesforce.com'
            );
            expect(deriveMyDomainOrigin('https://acme-dev-ed.develop.lightning.force.com')).toBe(
                'https://acme-dev-ed.develop.my.salesforce.com'
            );
            expect(deriveMyDomainOrigin('https://acme.my.salesforce-setup.com')).toBe('https://acme.my.salesforce.com');
            expect(deriveMyDomainOrigin('https://agency.lightning.force.mil')).toBe('https://agency.my.salesforce.mil');
            expect(deriveMyDomainOrigin('https://agency.lightning.crmforce.mil')).toBe(
                'https://agency.my.salesforce.mil'
            );
            expect(deriveMyDomainOrigin('https://acme.lightning.sfcrmapps.cn')).toBe(
                'https://acme.my.sfcrmproducts.cn'
            );
            expect(deriveMyDomainOrigin('http://localhost:3333', 'https://acme--dev--c.sandbox.vf.force.com')).toBe(
                'https://acme--dev.sandbox.my.salesforce.com'
            );
        });

        it('builds Setup and LoginAs URLs for internal and Experience Cloud users', () => {
            const internalUrls = buildUserUrls({
                userId: '005000000000002AAA',
                profileId: '00e0I0000012345AAA',
                roleId: '00E0I0000012345AAA',
                orgId: '00D0I0000000001AAA',
                currentOrigin: 'https://acme.lightning.force.com'
            });
            expect(internalUrls.detailsUrl).toBe(
                '/lightning/setup/ManageUsers/page?address=%2F005000000000002AAA%3Fnoredirect%3D1%26isUserEntityOverride%3D1'
            );
            expect(internalUrls.profileUrl).toBe(
                '/lightning/setup/EnhancedProfiles/page?address=%2F00e0I0000012345AAA'
            );
            expect(internalUrls.roleUrl).toBe('/lightning/setup/Roles/page?address=%2F00E0I0000012345AAA');
            expect(internalUrls.loginAsUrl).toBe(
                'https://acme.my.salesforce.com/servlet/servlet.su?oid=00D0I0000000001AAA&suorgadminid=005000000000002AAA&retURL=%2F&targetURL=%2F'
            );

            const portalUrls = buildUserUrls({
                userId: '005000000000002AAA',
                orgId: '00D0I0000000001AAA',
                currentOrigin: 'https://acme.lightning.force.com',
                networkId: '0DB0I0000000001AAA'
            });
            expect(portalUrls.loginAsUrl).toBe(
                'https://acme.my.salesforce.com/servlet/servlet.su?oid=00D0I0000000001AAA&sunetworkid=0DB0I0000000001AAA&sunetworkuserid=005000000000002AAA&retURL=%2F'
            );
        });
    });

    describe('localeToFlag', () => {
        it('converts locale codes and language-only keys to flag emojis with graceful fallback', () => {
            expect(localeToFlag('en_US')).toEqual({ flag: '🇺🇸', code: 'en_US' });
            expect(localeToFlag('en_AU')).toEqual({ flag: '🇦🇺', code: 'en_AU' });
            expect(localeToFlag('en_GB')).toEqual({ flag: '🇬🇧', code: 'en_GB' });
            expect(localeToFlag('ja')).toEqual({ flag: '🇯🇵', code: 'ja' });
            expect(localeToFlag('')).toEqual({ flag: '—', code: '' });
            expect(localeToFlag('unknown_locale')).toEqual({ flag: 'unknown_locale', code: 'unknown_locale' });
        });
    });

    describe('evaluateLoginAsEligibility', () => {
        const baseUser = {
            Id: '005000000000002AAA',
            IsActive: true,
            UserType: 'Standard'
        };

        it('allows active internal users other than self', () => {
            const res = evaluateLoginAsEligibility({
                user: baseUser,
                currentUserId: '0050I00000OTHERAAA',
                orgId: '00D0I0000000001AAA'
            });
            expect(res.canLoginAs).toBe(true);
            expect(res.disabledReason).toBe('');
        });

        it('disables for self, inactive, guest, and portal users without sites', () => {
            expect(
                evaluateLoginAsEligibility({
                    user: baseUser,
                    currentUserId: '005000000000002',
                    orgId: '00D0I0000000001AAA'
                })
            ).toMatchObject({ canLoginAs: false, isCurrentUser: true });

            expect(
                evaluateLoginAsEligibility({
                    user: { ...baseUser, IsActive: false },
                    currentUserId: '0050I00000OTHERAAA',
                    orgId: '00D0I0000000001AAA'
                })
            ).toMatchObject({ canLoginAs: false, disabledReason: 'Cannot Login As an inactive user' });

            expect(
                evaluateLoginAsEligibility({
                    user: { ...baseUser, UserType: 'Guest' },
                    currentUserId: '0050I00000OTHERAAA',
                    orgId: '00D0I0000000001AAA'
                })
            ).toMatchObject({ canLoginAs: false });

            expect(
                evaluateLoginAsEligibility({
                    user: { ...baseUser, UserType: 'PowerPartner', ContactId: '0030I0000000001AAA' },
                    currentUserId: '0050I00000OTHERAAA',
                    orgId: '00D0I0000000001AAA',
                    networks: []
                })
            ).toMatchObject({ canLoginAs: false, isPortalUser: true });

            expect(
                evaluateLoginAsEligibility({
                    user: { ...baseUser, UserType: 'PowerPartner', ContactId: '0030I0000000001AAA' },
                    currentUserId: '0050I00000OTHERAAA',
                    orgId: '00D0I0000000001AAA',
                    networks: [{ networkId: '0DB0I0000000001AAA', name: 'Partner Portal' }]
                })
            ).toMatchObject({ canLoginAs: true, defaultNetworkId: '0DB0I0000000001AAA' });
        });
    });

    describe('partitionPermissionSetAssignments & formatTraceFlagSummary', () => {
        it('separates Permission Sets from Permission Set Groups and filters profile-owned sets', () => {
            const res = partitionPermissionSetAssignments([
                {
                    Id: '0Pa000000000001AAA',
                    PermissionSetId: '0PS000000000001AAA',
                    PermissionSet: {
                        Name: 'Profile_Set',
                        Label: 'Profile Set',
                        IsOwnedByProfile: true
                    }
                },
                {
                    Id: '0Pa000000000002AAA',
                    PermissionSetId: '0PS000000000002AAA',
                    PermissionSet: {
                        Name: 'OrgCockpit',
                        Label: 'OrgCockpit',
                        IsOwnedByProfile: false
                    }
                },
                {
                    Id: '0Pa000000000003AAA',
                    PermissionSetId: '0PS000000000003AAA',
                    PermissionSetGroupId: '0PG000000000001AAA',
                    PermissionSet: { IsOwnedByProfile: false },
                    PermissionSetGroup: {
                        DeveloperName: 'Admin_Bundle',
                        MasterLabel: 'Admin Bundle',
                        Status: 'Updated'
                    }
                }
            ]);

            expect(res.permSets).toHaveLength(1);
            expect(res.permSets[0]).toMatchObject({
                assignmentId: '0Pa000000000002AAA',
                targetId: '0PS000000000002AAA',
                label: 'OrgCockpit',
                setupUrl: '/lightning/setup/PermSets/page?address=%2F0PS000000000002AAA'
            });

            expect(res.permSetGroups).toHaveLength(1);
            expect(res.permSetGroups[0]).toMatchObject({
                assignmentId: '0Pa000000000003AAA',
                targetId: '0PG000000000001AAA',
                label: 'Admin Bundle',
                setupUrl: '/lightning/setup/PermSetGroups/page?address=%2F0PG000000000001AAA'
            });
        });

        it('computes active TraceFlag summary and ignores expired flags', () => {
            const nowMs = new Date('2026-11-23T10:00:00.000Z').getTime();
            const summary = formatTraceFlagSummary(
                [
                    {
                        Id: '7tfExpired',
                        ExpirationDate: '2026-11-23T09:59:00.000Z'
                    },
                    {
                        Id: '7tfActive',
                        ExpirationDate: '2026-11-23T11:30:00.000Z',
                        DebugLevelId: '7dl001',
                        DebugLevel: { MasterLabel: 'OrgCockpit Debug' }
                    }
                ],
                nowMs
            );

            expect(summary.isActive).toBe(true);
            expect(summary.activeFlagId).toBe('7tfActive');
            expect(summary.remainingMinutes).toBe(90);
            expect(summary.remainingLabel).toBe('1h 30m left');
            expect(summary.debugLevelName).toBe('OrgCockpit Debug');
        });
    });

    describe('buildSelectedUserViewModel', () => {
        it('builds complete view model with flags, urls, freeze, and debug mode state', () => {
            const vm = buildSelectedUserViewModel({
                user: {
                    Id: '005000000000002AAA',
                    Name: 'Jordan Taylor',
                    Alias: 'jtaylor',
                    Username: 'jordan.taylor@example.com',
                    Email: 'jordan.taylor@example.com',
                    IsActive: true,
                    UserType: 'Standard',
                    ProfileId: '00e0I0000012345AAA',
                    Profile: { Name: 'System Administrator' },
                    UserRoleId: '00E0I0000012345AAA',
                    UserRole: { Name: 'All Internal Users' },
                    LanguageLocaleKey: 'en_US',
                    LocaleSidKey: 'en_AU',
                    UserPreferencesUserDebugModePref: false
                },
                userLogin: { Id: '0Yw000000000001AAA', IsFrozen: true, IsPasswordLocked: false },
                freezeSupported: true,
                currentUserId: '0050I00000OTHERAAA',
                orgId: '00D0I0000000001AAA',
                currentOrigin: 'https://acme.lightning.force.com'
            });

            expect(vm.id).toBe('005000000000002AAA');
            expect(vm.languageFlag).toBe('🇺🇸');
            expect(vm.localeFlag).toBe('🇦🇺');
            expect(vm.isFrozen).toBe(true);
            expect(vm.canFreeze).toBe(true);
            expect(vm.debugModeEnabled).toBe(false);
            expect(vm.loginAs.canLoginAs).toBe(true);
        });
    });
});

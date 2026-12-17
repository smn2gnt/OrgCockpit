import { createElement } from 'lwc';
import SfUserQuickActions from 'c/sfUserQuickActions';

async function flushPromises() {
    for (let i = 0; i < 6; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Promise.resolve();
    }
}

const SAMPLE_SELECTED_USER = {
    id: '005000000000002AAA',
    name: 'Jordan Taylor',
    alias: 'jtaylor',
    username: 'jordan.taylor@example.com',
    email: 'jordan.taylor@example.com',
    isActive: true,
    userType: 'Standard',
    profileId: '00e0I0000000001AAA',
    profileName: 'System Administrator',
    roleId: '00E0I0000000001AAA',
    roleName: 'All Internal Users',
    languageCode: 'en_US',
    localeCode: 'en_AU',
    languageFlag: '🇺🇸',
    localeFlag: '🇦🇺',
    languageTooltip: 'Language: en_US | Locale: en_AU',
    lastLoginLabel: '11/23/2026, 9:00 AM',
    debugModeEnabled: false,
    isCurrentUser: false,
    isFrozen: false,
    userLoginId: '0Yw000000000001AAA',
    canFreeze: true,
    freezeDisabledReason: '',
    urls: {
        detailsUrl:
            '/lightning/setup/ManageUsers/page?address=%2F005000000000002AAA%3Fnoredirect%3D1%26isUserEntityOverride%3D1',
        profileUrl: '/lightning/setup/EnhancedProfiles/page?address=%2F00e0I0000000001AAA',
        roleUrl: '/lightning/setup/Roles/page?address=%2F00E0I0000000001AAA',
        permSetsHomeUrl: '/lightning/setup/PermSets/home',
        permSetGroupsHomeUrl: '/lightning/setup/PermSetGroups/home',
        loginAsUrl:
            'https://acme.my.salesforce.com/servlet/servlet.su?oid=00D001&suorgadminid=005000000000002AAA&retURL=%2F&targetURL=%2F'
    },
    loginAs: {
        canLoginAs: true,
        disabledReason: '',
        isCurrentUser: false,
        isPortalUser: false,
        defaultNetworkId: ''
    },
    networks: [],
    traceFlag: {
        isActive: false,
        flagIds: [],
        activeFlagId: '',
        remainingLabel: '',
        expiresAtLabel: '',
        debugLevelName: ''
    }
};

describe('c-sf-user-quick-actions', () => {
    afterEach(() => {
        jest.useRealTimers();
        while (document.body.firstChild) {
            document.body.removeChild(document.body.firstChild);
        }
    });

    it('renders Inspector-style user details, segmented buttons, and handles Reset/Freeze confirmation', async () => {
        const element = createElement('c-sf-user-quick-actions', { is: SfUserQuickActions });
        element.variant = 'full';
        element.bridgeReady = true;
        element.selectedUser = SAMPLE_SELECTED_USER;
        element.searchResults = [
            {
                id: '005000000000002AAA',
                name: 'Jordan Taylor',
                alias: 'jtaylor',
                username: 'jordan.taylor@example.com',
                profileName: 'System Administrator',
                isActive: true
            }
        ];
        document.body.appendChild(element);
        await flushPromises();

        const text = element.shadowRoot.textContent;
        expect(text).toContain('Jordan Taylor');
        expect(text).toContain('(jtaylor)');
        expect(text).toContain('005000000000002AAA');
        expect(text).toContain('System Administrator');
        expect(text).toContain('All Internal Users');
        expect(text).toContain('🇺🇸');
        expect(text).toContain('🇦🇺');

        const detailsAnchor = Array.from(element.shadowRoot.querySelectorAll('a.seg-btn')).find(
            (a) => a.textContent.trim() === 'Details'
        );
        expect(detailsAnchor.getAttribute('href')).toContain('ManageUsers/page');

        const loginAsAnchor = Array.from(element.shadowRoot.querySelectorAll('a.seg-btn')).find(
            (a) => a.textContent.trim() === 'LoginAs'
        );
        expect(loginAsAnchor.getAttribute('href')).toContain('/servlet/servlet.su');

        // Reset uses inline two-step confirmation
        const resetHandler = jest.fn();
        element.addEventListener('resetpassword', resetHandler);

        const resetBtn = Array.from(element.shadowRoot.querySelectorAll('button.seg-btn')).find(
            (b) => b.textContent.trim() === 'Reset'
        );
        resetBtn.click();
        await flushPromises();

        expect(resetHandler).not.toHaveBeenCalled();
        expect(element.shadowRoot.querySelector('.confirm-banner')).not.toBeNull();

        element.shadowRoot.querySelector('.confirm-cancel-btn').click();
        await flushPromises();
        expect(element.shadowRoot.querySelector('.confirm-banner')).toBeNull();
        expect(resetHandler).not.toHaveBeenCalled();

        resetBtn.click();
        await flushPromises();
        element.shadowRoot.querySelector('.confirm-danger-btn').click();
        await flushPromises();
        expect(resetHandler).toHaveBeenCalledTimes(1);
        expect(resetHandler.mock.calls[0][0].detail).toEqual({ userId: '005000000000002AAA' });

        // Freeze requires confirmation; Unfreeze triggers immediately
        const freezeHandler = jest.fn();
        element.addEventListener('togglefreeze', freezeHandler);
        const freezeBtn = Array.from(element.shadowRoot.querySelectorAll('button.seg-btn')).find(
            (b) => b.textContent.trim() === 'Freeze'
        );
        freezeBtn.click();
        await flushPromises();
        expect(freezeHandler).not.toHaveBeenCalled();
        element.shadowRoot.querySelector('.confirm-danger-btn').click();
        await flushPromises();
        expect(freezeHandler).toHaveBeenCalledWith(
            expect.objectContaining({
                detail: {
                    userId: '005000000000002AAA',
                    userLoginId: '0Yw000000000001AAA',
                    isFrozen: true
                }
            })
        );

        element.selectedUser = { ...SAMPLE_SELECTED_USER, isFrozen: true };
        await flushPromises();
        const unfreezeBtn = Array.from(element.shadowRoot.querySelectorAll('button.seg-btn')).find(
            (b) => b.textContent.trim() === 'Unfreeze'
        );
        unfreezeBtn.click();
        await flushPromises();
        expect(freezeHandler).toHaveBeenLastCalledWith(
            expect.objectContaining({
                detail: {
                    userId: '005000000000002AAA',
                    userLoginId: '0Yw000000000001AAA',
                    isFrozen: false
                }
            })
        );
    });

    it('renders inline PSet / PSetG drawer, filters unassigned options, assigns, and removes', async () => {
        const element = createElement('c-sf-user-quick-actions', { is: SfUserQuickActions });
        element.variant = 'full';
        element.bridgeReady = true;
        element.selectedUser = SAMPLE_SELECTED_USER;
        element.activePermDrawer = 'pset';
        element.userPermSets = [
            {
                assignmentId: '0Pa001',
                targetId: '0PS001',
                label: 'OrgCockpit',
                apiName: 'OrgCockpit',
                setupUrl: '/lightning/setup/PermSets/page?address=%2F0PS001'
            }
        ];
        element.availablePermSets = [
            { id: '0PS001', name: 'OrgCockpit', label: 'OrgCockpit' },
            { id: '0PS002', name: 'Sales_Console', label: 'Sales Console' },
            { id: '0PS003', name: 'Support_Agent', label: 'Support Agent' }
        ];
        document.body.appendChild(element);
        await flushPromises();

        expect(element.shadowRoot.querySelector('.perm-drawer')).not.toBeNull();
        expect(element.shadowRoot.textContent).toContain('Permission Set Assignments (1)');

        // Excludes already assigned 0PS001
        let options = Array.from(element.shadowRoot.querySelectorAll('.perm-select option'))
            .map((o) => o.value)
            .filter(Boolean);
        expect(options).toEqual(['0PS002', '0PS003']);

        // Filter available options
        const filterInput = element.shadowRoot.querySelector('.perm-filter-input');
        filterInput.value = 'support';
        filterInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        options = Array.from(element.shadowRoot.querySelectorAll('.perm-select option'))
            .map((o) => o.value)
            .filter(Boolean);
        expect(options).toEqual(['0PS003']);

        const assignHandler = jest.fn();
        element.addEventListener('assignperm', assignHandler);
        const selectEl = element.shadowRoot.querySelector('.perm-select');
        selectEl.value = '0PS003';
        selectEl.dispatchEvent(new CustomEvent('change'));
        await flushPromises();

        element.shadowRoot.querySelector('.perm-assign-btn').click();
        await flushPromises();
        expect(assignHandler).toHaveBeenCalledWith(
            expect.objectContaining({
                detail: { userId: '005000000000002AAA', type: 'pset', targetId: '0PS003' }
            })
        );

        const removeHandler = jest.fn();
        element.addEventListener('removeperm', removeHandler);
        element.shadowRoot.querySelector('.perm-remove-btn').click();
        await flushPromises();
        expect(removeHandler).toHaveBeenCalledWith(
            expect.objectContaining({
                detail: { userId: '005000000000002AAA', assignmentId: '0Pa001', label: 'OrgCockpit' }
            })
        );
    });

    it('supports compact popover mode, debounced search, disabled self states, and navigation events', async () => {
        jest.useFakeTimers();
        const element = createElement('c-sf-user-quick-actions', { is: SfUserQuickActions });
        element.variant = 'compact';
        element.bridgeReady = true;
        element.selectedUser = {
            ...SAMPLE_SELECTED_USER,
            isCurrentUser: true,
            canFreeze: false,
            freezeDisabledReason: 'Cannot freeze your own current user',
            loginAs: {
                canLoginAs: false,
                disabledReason: 'Cannot Login As your own current user',
                isCurrentUser: true,
                isPortalUser: false,
                defaultNetworkId: ''
            }
        };
        document.body.appendChild(element);
        await flushPromises();

        const loginAsBtn = Array.from(element.shadowRoot.querySelectorAll('button.seg-btn')).find(
            (b) => b.textContent.trim() === 'LoginAs'
        );
        expect(loginAsBtn.disabled).toBe(true);

        const freezeBtn = Array.from(element.shadowRoot.querySelectorAll('button.seg-btn')).find(
            (b) => b.textContent.trim() === 'Freeze'
        );
        expect(freezeBtn.disabled).toBe(true);

        const searchHandler = jest.fn();
        element.addEventListener('usersearch', searchHandler);
        const searchInput = element.shadowRoot.querySelector('.user-search-input');
        searchInput.value = 'jane';
        searchInput.dispatchEvent(new CustomEvent('input'));
        expect(searchHandler).not.toHaveBeenCalled();

        jest.advanceTimersByTime(260);
        expect(searchHandler).toHaveBeenCalledWith(
            expect.objectContaining({
                detail: expect.objectContaining({ searchTerm: 'jane' })
            })
        );

        const expandHandler = jest.fn();
        const inspectHandler = jest.fn();
        const logsHandler = jest.fn();
        const closeHandler = jest.fn();
        element.addEventListener('expanduserstab', expandHandler);
        element.addEventListener('inspectrecord', inspectHandler);
        element.addEventListener('viewuserlogs', logsHandler);
        element.addEventListener('closepopover', closeHandler);

        element.shadowRoot.querySelector('.compact-link-btn').click();
        element.shadowRoot.querySelector('.id-action-link').click();
        Array.from(element.shadowRoot.querySelectorAll('button.seg-btn'))
            .find((b) => b.textContent.trim() === 'User Logs')
            .click();
        element.shadowRoot.querySelector('.compact-close-btn').click();

        expect(expandHandler).toHaveBeenCalledTimes(1);
        expect(inspectHandler).toHaveBeenCalledWith(
            expect.objectContaining({ detail: { recordId: '005000000000002AAA' } })
        );
        expect(logsHandler).toHaveBeenCalledWith(
            expect.objectContaining({
                detail: { userId: '005000000000002AAA', userName: 'Jordan Taylor' }
            })
        );
        expect(closeHandler).toHaveBeenCalledTimes(1);
    });

    it('locks Reset, Freeze, Debug Mode, and PSet mutations in readOnlyMode while preserving Logs and LoginAs', async () => {
        const element = createElement('c-sf-user-quick-actions', { is: SfUserQuickActions });
        element.variant = 'full';
        element.bridgeReady = true;
        element.readOnlyMode = true;
        element.selectedUser = SAMPLE_SELECTED_USER;
        element.activePermDrawer = 'pset';
        element.userPermSets = [
            {
                assignmentId: '0Pa001',
                targetId: '0PS001',
                label: 'OrgCockpit',
                apiName: 'OrgCockpit',
                setupUrl: '/lightning/setup/PermSets/page?address=%2F0PS001'
            }
        ];
        element.availablePermSets = [{ id: '0PS002', name: 'Sales_Console', label: 'Sales Console' }];
        document.body.appendChild(element);
        await flushPromises();

        const findSegBtn = (txt) =>
            Array.from(element.shadowRoot.querySelectorAll('button.seg-btn')).find((b) =>
                b.textContent.trim().includes(txt)
            );

        expect(findSegBtn('Reset').disabled).toBe(true);
        expect(findSegBtn('Freeze').disabled).toBe(true);
        expect(findSegBtn('Enable Debug Mode').disabled).toBe(true);
        expect(findSegBtn('Enable Logs').disabled).toBe(false);
        expect(element.shadowRoot.querySelector('.perm-assign-btn').disabled).toBe(true);
        expect(element.shadowRoot.querySelector('.perm-remove-btn').disabled).toBe(true);
    });
});

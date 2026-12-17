import { LightningElement, api } from 'lwc';

const DURATION_OPTIONS = [
    { value: '30', minutes: 30, label: '30 min' },
    { value: '60', minutes: 60, label: '1 hour' },
    { value: '120', minutes: 120, label: '2 hours' },
    { value: '1440', minutes: 1440, label: '24 hours' }
];

const USER_TYPE_OPTIONS = [
    { value: 'all', label: 'All Types' },
    { value: 'standard', label: 'Standard' },
    { value: 'portal', label: 'Portal / Community' },
    { value: 'system', label: 'Guest / System' }
];

export default class SfUserQuickActions extends LightningElement {
    @api variant = 'full';
    @api bridgeReady = false;
    @api readOnlyMode = false;

    _searchTerm = '';
    @api
    get searchTerm() {
        return this._searchTerm;
    }
    set searchTerm(value) {
        this._searchTerm = value || '';
        this.localSearchTerm = this._searchTerm;
    }

    @api activeFilter = 'active';
    @api userTypeFilter = 'all';

    _searchResults = [];
    @api
    get searchResults() {
        return this._searchResults;
    }
    set searchResults(value) {
        this._searchResults = Array.isArray(value) ? value : [];
        this.highlightedIndex = -1;
    }

    @api isSearching = false;
    @api searchError = '';

    _selectedUser = null;
    _lastSelectedUserId = '';
    @api
    get selectedUser() {
        return this._selectedUser;
    }
    set selectedUser(value) {
        const nextId = (value && value.id) || '';
        this._selectedUser = value || null;
        if (nextId !== this._lastSelectedUserId) {
            this._lastSelectedUserId = nextId;
            this.pendingConfirmation = '';
            this.permPickerSearch = '';
            this.selectedAssignTargetId = '';
        }
    }

    @api isLoadingUserDetail = false;
    @api debugLevels = [];
    @api selectedDebugLevelId = '';
    @api traceDurationMinutes = 30;
    @api userPermSets = [];
    @api userPermSetGroups = [];
    @api availablePermSets = [];
    @api availablePermSetGroups = [];

    _activePermDrawer = '';
    @api
    get activePermDrawer() {
        return this._activePermDrawer;
    }
    set activePermDrawer(value) {
        const next = value || '';
        if (next !== this._activePermDrawer) {
            this.permPickerSearch = '';
            this.selectedAssignTargetId = '';
        }
        this._activePermDrawer = next;
    }

    @api isLoadingPermissions = false;
    @api permissionsError = '';
    @api actionInProgress = '';
    @api actionError = '';

    localSearchTerm = '';
    highlightedIndex = -1;
    showCompactResults = false;
    pendingConfirmation = '';
    permPickerSearch = '';
    selectedAssignTargetId = '';
    _searchDebounceTimer = null;

    disconnectedCallback() {
        if (this._searchDebounceTimer) {
            clearTimeout(this._searchDebounceTimer);
            this._searchDebounceTimer = null;
        }
    }

    @api
    focusSearch() {
        const input = this.template.querySelector('.user-search-input');
        if (input) {
            input.focus();
        }
    }

    // =========================================================================
    // LAYOUT & FILTER GETTERS
    // =========================================================================

    get isCompact() {
        return this.variant === 'compact';
    }

    get isFull() {
        return !this.isCompact;
    }

    get workspaceClass() {
        return `user-workspace ${this.isCompact ? 'compact' : 'full'}`;
    }

    get layoutContainerClass() {
        return this.isCompact ? 'compact-stack' : 'full-split-layout';
    }

    get searchPaneClass() {
        return this.isCompact ? 'compact-search-pane' : 'panel-card full-search-pane';
    }

    get detailPaneClass() {
        return this.isCompact ? 'compact-detail-pane' : 'panel-card full-detail-pane';
    }

    get filterActiveChipClass() {
        return `filter-chip ${this.activeFilter === 'active' ? 'active' : ''}`;
    }

    get filterInactiveChipClass() {
        return `filter-chip ${this.activeFilter === 'inactive' ? 'active' : ''}`;
    }

    get filterAllChipClass() {
        return `filter-chip ${this.activeFilter === 'all' ? 'active' : ''}`;
    }

    get userTypeOptions() {
        return USER_TYPE_OPTIONS.map((opt) => ({
            ...opt,
            selected: opt.value === this.userTypeFilter
        }));
    }

    get formattedSearchResults() {
        const selectedId = (this.selectedUser && this.selectedUser.id) || '';
        return this._searchResults.map((u, idx) => {
            const isSelected = Boolean(selectedId && u.id === selectedId);
            const isHighlighted = idx === this.highlightedIndex;
            const aliasPart = u.alias ? ` (${u.alias})` : '';
            const metaParts = [u.username, u.profileName].filter(Boolean);
            return {
                ...u,
                displayName: `${u.name}${aliasPart}`,
                metaSummary: metaParts.join(' · '),
                itemClass: `user-result-item${isSelected ? ' selected' : ''}${isHighlighted ? ' highlighted' : ''}`,
                statusLabel: u.isActive ? 'Active' : 'Inactive',
                statusClass: `mini-badge ${u.isActive ? 'active' : 'inactive'}`
            };
        });
    }

    get hasSearchResults() {
        return this.formattedSearchResults.length > 0;
    }

    get showResultsList() {
        if (!this.isCompact) {
            return true;
        }
        return this.showCompactResults || !this.selectedUser;
    }

    get resultsListClass() {
        return this.isCompact ? 'user-results-list compact-dropdown' : 'user-results-list full-list';
    }

    get resultsHeadingLabel() {
        return `Users (${this.formattedSearchResults.length})`;
    }

    get hasSelectedUser() {
        return Boolean(this.selectedUser && this.selectedUser.id);
    }

    get showEmptyDetailState() {
        return !this.isLoadingUserDetail && !this.hasSelectedUser;
    }

    get emptyResultsMessage() {
        if (!this.bridgeReady) {
            return 'Connecting to Visualforce REST bridge...';
        }
        if (this.isSearching) {
            return 'Searching users...';
        }
        return this.localSearchTerm ? 'No users matched your search.' : 'No users found for the current filter.';
    }

    // =========================================================================
    // USER CARD FIELD GETTERS
    // =========================================================================

    get selectedAliasSuffix() {
        return this.selectedUser && this.selectedUser.alias ? ` (${this.selectedUser.alias})` : '';
    }

    get activeStatusBadgeLabel() {
        return this.selectedUser && this.selectedUser.isActive ? 'Active' : 'Inactive';
    }

    get activeStatusBadgeClass() {
        return this.selectedUser && this.selectedUser.isActive ? 'status-badge active' : 'status-badge inactive';
    }

    get showFrozenBadge() {
        return Boolean(this.selectedUser && this.selectedUser.isFrozen);
    }

    get showDebugModeBadge() {
        return Boolean(this.selectedUser && this.selectedUser.debugModeEnabled === true);
    }

    get hasActiveTraceFlag() {
        return Boolean(this.selectedUser && this.selectedUser.traceFlag && this.selectedUser.traceFlag.isActive);
    }

    get emailDisplay() {
        return (this.selectedUser && this.selectedUser.email) || '—';
    }

    get hasProfileLink() {
        return Boolean(this.selectedUser && this.selectedUser.profileName && this.selectedUser.urls.profileUrl);
    }

    get hasRoleLink() {
        return Boolean(this.selectedUser && this.selectedUser.roleName && this.selectedUser.urls.roleUrl);
    }

    get showLanguageCodeLabel() {
        return Boolean(
            this.isFull && this.selectedUser && (this.selectedUser.languageCode || this.selectedUser.localeCode)
        );
    }

    get languageCodePair() {
        if (!this.selectedUser) return '';
        const parts = [this.selectedUser.languageCode, this.selectedUser.localeCode].filter(Boolean);
        return parts.join(' | ');
    }

    // =========================================================================
    // ACTION BUTTON GETTERS
    // =========================================================================

    get isActionBusy() {
        return Boolean(this.actionInProgress);
    }

    get psetCountSuffix() {
        const count = Array.isArray(this.userPermSets) ? this.userPermSets.length : 0;
        return this.selectedUser && (this.activePermDrawer === 'pset' || count > 0) ? ` (${count})` : '';
    }

    get psetgCountSuffix() {
        const count = Array.isArray(this.userPermSetGroups) ? this.userPermSetGroups.length : 0;
        return this.selectedUser && (this.activePermDrawer === 'psetg' || count > 0) ? ` (${count})` : '';
    }

    get psetBtnClass() {
        return `seg-btn${this.activePermDrawer === 'pset' ? ' active' : ''}`;
    }

    get psetgBtnClass() {
        return `seg-btn${this.activePermDrawer === 'psetg' ? ' active' : ''}`;
    }

    get isLogsBtnDisabled() {
        return !this.bridgeReady || this.isActionBusy;
    }

    get logsBtnClass() {
        return `seg-btn${this.hasActiveTraceFlag ? ' active-success' : ''}`;
    }

    get enableLogsLabel() {
        if (this.actionInProgress === 'logs') return 'Updating...';
        return this.hasActiveTraceFlag ? 'Extend Logs' : 'Enable Logs';
    }

    get isResetBtnDisabled() {
        return !this.bridgeReady || this.isActionBusy || !this.selectedUser || this.readOnlyMode;
    }

    get resetButtonTitle() {
        return this.readOnlyMode
            ? 'Locked while Read-Only Safe Mode is active'
            : 'Trigger Salesforce password reset email';
    }

    get isDebugModeBtnDisabled() {
        if (this.readOnlyMode || !this.bridgeReady || this.isActionBusy || !this.selectedUser) return true;
        return this.selectedUser.debugModeEnabled === null;
    }

    get debugModeBtnClass() {
        return `seg-btn${this.showDebugModeBadge ? ' active-purple' : ''}`;
    }

    get debugModeButtonLabel() {
        if (this.actionInProgress === 'debug') return 'Saving...';
        return this.showDebugModeBadge ? 'Disable Debug Mode' : 'Enable Debug Mode';
    }

    get debugModeTooltip() {
        if (this.readOnlyMode) {
            return 'Locked while Read-Only Safe Mode is active';
        }
        if (this.selectedUser && this.selectedUser.debugModeEnabled === null) {
            return 'UserPreferencesUserDebugModePref is not accessible for your profile';
        }
        return 'Toggle Lightning Component Debug Mode (UserPreferencesUserDebugModePref)';
    }

    get canLoginAs() {
        return Boolean(
            this.selectedUser &&
            this.selectedUser.loginAs &&
            this.selectedUser.loginAs.canLoginAs &&
            this.selectedUser.urls &&
            this.selectedUser.urls.loginAsUrl
        );
    }

    get loginAsDisabledReason() {
        return (
            (this.selectedUser && this.selectedUser.loginAs && this.selectedUser.loginAs.disabledReason) ||
            'LoginAs unavailable'
        );
    }

    get hasMultipleNetworks() {
        return Boolean(
            this.selectedUser &&
            this.selectedUser.loginAs &&
            this.selectedUser.loginAs.isPortalUser &&
            Array.isArray(this.selectedUser.networks) &&
            this.selectedUser.networks.length > 1
        );
    }

    get networkOptions() {
        return (this.selectedUser && this.selectedUser.networks) || [];
    }

    get isFreezeBtnDisabled() {
        return (
            this.readOnlyMode ||
            !this.bridgeReady ||
            this.isActionBusy ||
            !this.selectedUser ||
            !this.selectedUser.canFreeze
        );
    }

    get freezeBtnClass() {
        return `seg-btn${this.showFrozenBadge ? ' active-warn' : ''}`;
    }

    get freezeButtonLabel() {
        if (this.actionInProgress === 'freeze') return 'Saving...';
        return this.showFrozenBadge ? 'Unfreeze' : 'Freeze';
    }

    get freezeButtonTitle() {
        if (this.readOnlyMode) {
            return 'Locked while Read-Only Safe Mode is active';
        }
        if (this.selectedUser && this.selectedUser.freezeDisabledReason) {
            return this.selectedUser.freezeDisabledReason;
        }
        return this.showFrozenBadge ? 'Unfreeze user login' : 'Freeze user login';
    }

    // =========================================================================
    // TRACEFLAG STRIP & CONFIRMATION BAR GETTERS
    // =========================================================================

    get showTraceStrip() {
        return Boolean(this.hasSelectedUser && (this.hasActiveTraceFlag || this.isFull));
    }

    get traceSummaryText() {
        if (!this.hasActiveTraceFlag) return '';
        const tf = this.selectedUser.traceFlag;
        const parts = [`Logs active: ${tf.remainingLabel}`];
        if (tf.expiresAtLabel) parts.push(`until ${tf.expiresAtLabel}`);
        if (tf.debugLevelName) parts.push(tf.debugLevelName);
        return parts.join(' · ');
    }

    get traceDurationOptions() {
        const current = Number(this.traceDurationMinutes) || 30;
        return DURATION_OPTIONS.map((opt) => ({
            ...opt,
            selected: opt.minutes === current
        }));
    }

    get debugLevelOptions() {
        const levels = Array.isArray(this.debugLevels) ? this.debugLevels : [];
        return levels.map((dl) => ({
            id: dl.id,
            label: dl.masterLabel || dl.developerName || dl.id,
            selected: dl.id === this.selectedDebugLevelId
        }));
    }

    get hasDebugLevelOptions() {
        return this.debugLevelOptions.length > 0;
    }

    get isAutoDebugLevelSelected() {
        return !this.selectedDebugLevelId;
    }

    get isAssignEmptySelected() {
        return !this.selectedAssignTargetId;
    }

    get showConfirmationBar() {
        return Boolean(
            this.hasSelectedUser && (this.pendingConfirmation === 'reset' || this.pendingConfirmation === 'freeze')
        );
    }

    get confirmationMessage() {
        if (!this.selectedUser) return '';
        if (this.pendingConfirmation === 'reset') {
            const target = this.selectedUser.email || this.selectedUser.username;
            return `Reset password and send reset email to ${this.selectedUser.name} (${target})?`;
        }
        if (this.pendingConfirmation === 'freeze') {
            return `Freeze ${this.selectedUser.name} (${this.selectedUser.username})? They will not be able to log in until unfrozen.`;
        }
        return '';
    }

    get confirmActionButtonLabel() {
        return this.pendingConfirmation === 'reset' ? 'Confirm Reset' : 'Confirm Freeze';
    }

    // =========================================================================
    // INLINE PERMISSION SET / GROUP DRAWER GETTERS
    // =========================================================================

    get isPermDrawerOpen() {
        return Boolean(this.hasSelectedUser && (this.activePermDrawer === 'pset' || this.activePermDrawer === 'psetg'));
    }

    get isPsetDrawer() {
        return this.activePermDrawer === 'pset';
    }

    get currentAssignedPerms() {
        if (this.isPsetDrawer) {
            return Array.isArray(this.userPermSets) ? this.userPermSets : [];
        }
        return Array.isArray(this.userPermSetGroups) ? this.userPermSetGroups : [];
    }

    get hasAssignedPerms() {
        return this.currentAssignedPerms.length > 0;
    }

    get permDrawerTitle() {
        const count = this.currentAssignedPerms.length;
        return this.isPsetDrawer
            ? `Permission Set Assignments (${count})`
            : `Permission Set Group Assignments (${count})`;
    }

    get permDrawerSetupUrl() {
        if (!this.selectedUser || !this.selectedUser.urls) return '';
        return this.isPsetDrawer ? this.selectedUser.urls.permSetsHomeUrl : this.selectedUser.urls.permSetGroupsHomeUrl;
    }

    get permEmptyMessage() {
        return this.isPsetDrawer ? 'No direct Permission Set assignments.' : 'No Permission Set Group assignments.';
    }

    get availableAssignOptions() {
        const assignedIds = new Set(this.currentAssignedPerms.map((p) => p.targetId));
        const catalog = this.isPsetDrawer ? this.availablePermSets : this.availablePermSetGroups;
        const term = (this.permPickerSearch || '').trim().toLowerCase();

        return (Array.isArray(catalog) ? catalog : [])
            .filter((item) => {
                if (!item || !item.id || assignedIds.has(item.id)) return false;
                if (!term) return true;
                const label = (item.label || '').toLowerCase();
                const apiName = (item.name || item.developerName || '').toLowerCase();
                return label.includes(term) || apiName.includes(term);
            })
            .map((item) => {
                const apiName = item.name || item.developerName || '';
                const display = apiName && apiName !== item.label ? `${item.label} (${apiName})` : item.label;
                return {
                    id: item.id,
                    display,
                    selected: item.id === this.selectedAssignTargetId
                };
            });
    }

    get isAssignDisabled() {
        return this.readOnlyMode || !this.bridgeReady || this.isActionBusy || !this.selectedAssignTargetId;
    }

    get isRemovePermDisabled() {
        return this.readOnlyMode || this.isActionBusy;
    }

    // =========================================================================
    // EVENT HANDLERS
    // =========================================================================

    dispatchSearch(immediateTerm) {
        const term = immediateTerm !== undefined ? immediateTerm : this.localSearchTerm;
        this.dispatchEvent(
            new CustomEvent('usersearch', {
                detail: {
                    searchTerm: term,
                    activeFilter: this.activeFilter,
                    userTypeFilter: this.userTypeFilter
                }
            })
        );
    }

    handleSearchInput(event) {
        const val = event.target.value || '';
        this.localSearchTerm = val;
        if (this.isCompact) {
            this.showCompactResults = true;
        }
        if (this._searchDebounceTimer) {
            clearTimeout(this._searchDebounceTimer);
        }
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        this._searchDebounceTimer = setTimeout(() => {
            this._searchDebounceTimer = null;
            this.dispatchSearch(val);
        }, 250);
    }

    handleSearchFocus() {
        if (this.isCompact) {
            this.showCompactResults = true;
        }
    }

    handleSearchKeyDown(event) {
        if (event.key === 'ArrowDown') {
            if (this._searchResults.length > 0) {
                event.preventDefault();
                if (this.isCompact) this.showCompactResults = true;
                const next = this.highlightedIndex + 1;
                this.highlightedIndex = next >= this._searchResults.length ? 0 : next;
            }
            return;
        }
        if (event.key === 'ArrowUp') {
            if (this._searchResults.length > 0) {
                event.preventDefault();
                if (this.isCompact) this.showCompactResults = true;
                const prev = this.highlightedIndex - 1;
                this.highlightedIndex = prev < 0 ? this._searchResults.length - 1 : prev;
            }
            return;
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            if (this.highlightedIndex >= 0 && this._searchResults[this.highlightedIndex]) {
                this.selectUserById(this._searchResults[this.highlightedIndex].id);
                return;
            }
            if (this._searchDebounceTimer) {
                clearTimeout(this._searchDebounceTimer);
                this._searchDebounceTimer = null;
            }
            this.dispatchSearch(this.localSearchTerm);
            return;
        }
        if (event.key === 'Escape') {
            if (this.pendingConfirmation) {
                this.pendingConfirmation = '';
                return;
            }
            if (this.isCompact && this.showCompactResults && this.hasSelectedUser) {
                this.showCompactResults = false;
                return;
            }
            if (this.isCompact) {
                this.dispatchEvent(new CustomEvent('closepopover'));
            }
        }
    }

    handleActiveFilterClick(event) {
        const next = event.currentTarget.dataset.filter;
        if (!next || next === this.activeFilter) return;
        if (this._searchDebounceTimer) {
            clearTimeout(this._searchDebounceTimer);
            this._searchDebounceTimer = null;
        }
        this.dispatchEvent(
            new CustomEvent('usersearch', {
                detail: {
                    searchTerm: this.localSearchTerm,
                    activeFilter: next,
                    userTypeFilter: this.userTypeFilter
                }
            })
        );
    }

    handleUserTypeChange(event) {
        const nextType = event.target.value || 'all';
        if (this._searchDebounceTimer) {
            clearTimeout(this._searchDebounceTimer);
            this._searchDebounceTimer = null;
        }
        this.dispatchEvent(
            new CustomEvent('usersearch', {
                detail: {
                    searchTerm: this.localSearchTerm,
                    activeFilter: this.activeFilter,
                    userTypeFilter: nextType
                }
            })
        );
    }

    handleSelectUserItem(event) {
        const userId = event.currentTarget.dataset.id;
        this.selectUserById(userId);
    }

    selectUserById(userId) {
        if (!userId) return;
        this.showCompactResults = false;
        this.highlightedIndex = -1;
        this.pendingConfirmation = '';
        this.dispatchEvent(
            new CustomEvent('selectuser', {
                detail: { userId }
            })
        );
    }

    handleNetworkChange(event) {
        const networkId = event.target.value || '';
        this.dispatchEvent(new CustomEvent('selectnetwork', { detail: { networkId } }));
    }

    handleDurationChange(event) {
        const durationMinutes = Number(event.target.value) || 30;
        this.dispatchEvent(new CustomEvent('tracedurationchange', { detail: { durationMinutes } }));
    }

    handleDebugLevelChange(event) {
        const debugLevelId = event.target.value || '';
        this.dispatchEvent(new CustomEvent('debuglevelchange', { detail: { debugLevelId } }));
    }

    handleCopyUserId() {
        if (!this.selectedUser) return;
        this.dispatchEvent(
            new CustomEvent('copytext', {
                detail: { text: this.selectedUser.id, message: 'User ID copied!' }
            })
        );
    }

    handleCopyDataset(event) {
        const text = event.currentTarget.dataset.copy;
        const message = event.currentTarget.dataset.msg || 'Copied to clipboard!';
        if (!text) return;
        this.dispatchEvent(new CustomEvent('copytext', { detail: { text, message } }));
    }

    handleInspectUser() {
        if (!this.selectedUser) return;
        this.dispatchEvent(
            new CustomEvent('inspectrecord', {
                detail: { recordId: this.selectedUser.id }
            })
        );
    }

    handleViewUserLogs() {
        if (!this.selectedUser) return;
        this.dispatchEvent(
            new CustomEvent('viewuserlogs', {
                detail: { userId: this.selectedUser.id, userName: this.selectedUser.name }
            })
        );
    }

    handleEnableLogs() {
        if (!this.selectedUser) return;
        this.dispatchEvent(
            new CustomEvent('enablelogs', {
                detail: {
                    userId: this.selectedUser.id,
                    durationMinutes: Number(this.traceDurationMinutes) || 30,
                    debugLevelId: this.selectedDebugLevelId || ''
                }
            })
        );
    }

    handleDisableLogs() {
        if (!this.selectedUser) return;
        this.dispatchEvent(
            new CustomEvent('disablelogs', {
                detail: { userId: this.selectedUser.id }
            })
        );
    }

    handleToggleDebugMode() {
        if (this.readOnlyMode || !this.selectedUser || this.selectedUser.debugModeEnabled === null) return;
        this.dispatchEvent(
            new CustomEvent('toggledebugmode', {
                detail: {
                    userId: this.selectedUser.id,
                    enabled: !this.selectedUser.debugModeEnabled
                }
            })
        );
    }

    handleRequestReset() {
        if (this.readOnlyMode || !this.selectedUser) return;
        this.pendingConfirmation = this.pendingConfirmation === 'reset' ? '' : 'reset';
    }

    handleFreezeClick() {
        if (this.readOnlyMode || !this.selectedUser || !this.selectedUser.canFreeze) return;
        if (this.selectedUser.isFrozen) {
            this.pendingConfirmation = '';
            this.dispatchEvent(
                new CustomEvent('togglefreeze', {
                    detail: {
                        userId: this.selectedUser.id,
                        userLoginId: this.selectedUser.userLoginId,
                        isFrozen: false
                    }
                })
            );
            return;
        }
        this.pendingConfirmation = this.pendingConfirmation === 'freeze' ? '' : 'freeze';
    }

    handleCancelConfirmation() {
        this.pendingConfirmation = '';
    }

    handleConfirmAction() {
        if (!this.selectedUser) return;
        const action = this.pendingConfirmation;
        this.pendingConfirmation = '';
        if (action === 'reset') {
            this.dispatchEvent(
                new CustomEvent('resetpassword', {
                    detail: { userId: this.selectedUser.id }
                })
            );
        } else if (action === 'freeze') {
            this.dispatchEvent(
                new CustomEvent('togglefreeze', {
                    detail: {
                        userId: this.selectedUser.id,
                        userLoginId: this.selectedUser.userLoginId,
                        isFrozen: true
                    }
                })
            );
        }
    }

    handleTogglePermDrawer(event) {
        const drawer = event.currentTarget.dataset.drawer;
        if (!drawer) return;
        const next = this.activePermDrawer === drawer ? '' : drawer;
        this.dispatchEvent(new CustomEvent('openpermdrawer', { detail: { drawer: next } }));
    }

    handleClosePermDrawer() {
        this.dispatchEvent(new CustomEvent('openpermdrawer', { detail: { drawer: '' } }));
    }

    handlePermPickerSearchInput(event) {
        this.permPickerSearch = event.target.value || '';
        const options = this.availableAssignOptions;
        if (this.selectedAssignTargetId && !options.some((o) => o.id === this.selectedAssignTargetId)) {
            this.selectedAssignTargetId = '';
        }
    }

    handleAssignSelectChange(event) {
        this.selectedAssignTargetId = event.target.value || '';
    }

    handleAssignPermClick() {
        if (this.readOnlyMode || !this.selectedUser || !this.selectedAssignTargetId || !this.activePermDrawer) return;
        const targetId = this.selectedAssignTargetId;
        this.selectedAssignTargetId = '';
        this.dispatchEvent(
            new CustomEvent('assignperm', {
                detail: {
                    userId: this.selectedUser.id,
                    type: this.activePermDrawer,
                    targetId
                }
            })
        );
    }

    handleRemovePermClick(event) {
        if (this.readOnlyMode || !this.selectedUser) return;
        const assignmentId = event.currentTarget.dataset.id;
        const label = event.currentTarget.dataset.label || '';
        if (!assignmentId) return;
        this.dispatchEvent(
            new CustomEvent('removeperm', {
                detail: {
                    userId: this.selectedUser.id,
                    assignmentId,
                    label
                }
            })
        );
    }

    handleExpandUsersTab() {
        this.dispatchEvent(new CustomEvent('expanduserstab'));
    }

    handleClosePopover() {
        this.dispatchEvent(new CustomEvent('closepopover'));
    }
}

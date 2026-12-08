import { LightningElement, api, track } from 'lwc';

export default class SfActionMenu extends LightningElement {
    @api label = '';
    @api iconName = 'utility:threedots';
    @api title = '';
    @api ariaLabel = '';
    @api align = 'right';
    @api variant = 'neutral';
    @api disabled = false;
    @api adaptiveLabel = false;
    @api hideCaret = false;
    @api items = [];

    @track isOpen = false;

    get showCaret() {
        return !this.hideCaret && Boolean(this.label);
    }

    get computedAriaLabel() {
        return this.ariaLabel || this.label || this.title || 'Actions menu';
    }

    get computedTitle() {
        return this.title || this.label || 'More actions';
    }

    get triggerClass() {
        const classes = ['oc-menu-trigger'];
        if (this.variant === 'subtle') {
            classes.push('oc-menu-trigger-subtle');
        } else if (this.variant === 'primary') {
            classes.push('oc-menu-trigger-primary');
        }
        if (!this.label) {
            classes.push('oc-menu-trigger-icon-only');
        }
        if (this.adaptiveLabel) {
            classes.push('oc-menu-adaptive');
        }
        if (this.isOpen) {
            classes.push('is-open');
        }
        return classes.join(' ');
    }

    get labelClass() {
        return this.adaptiveLabel ? 'oc-menu-label oc-adaptive-label' : 'oc-menu-label';
    }

    get menuPanelClass() {
        return this.align === 'left' ? 'oc-menu-panel oc-menu-panel-left' : 'oc-menu-panel oc-menu-panel-right';
    }

    get computedItems() {
        return (Array.isArray(this.items) ? this.items : []).map((item) => {
            const classes = ['oc-menu-item'];
            if (item.active) {
                classes.push('is-active');
            }
            if (item.variant === 'danger') {
                classes.push('is-danger');
            }
            return {
                ...item,
                dividerKey: `${item.id}__divider`,
                title: item.title || item.description || item.label,
                itemClass: classes.join(' ')
            };
        });
    }

    handleToggle(event) {
        event.stopPropagation();
        if (this.disabled) {
            return;
        }
        this.isOpen = !this.isOpen;
    }

    handleClose() {
        this.isOpen = false;
    }

    handleKeyDown(event) {
        if (event.key === 'Escape' && this.isOpen) {
            event.stopPropagation();
            this.isOpen = false;
        }
    }

    handleSelectItem(event) {
        event.stopPropagation();
        const id = event.currentTarget.dataset.id;
        this.isOpen = false;
        this.dispatchEvent(
            new CustomEvent('select', {
                detail: { id }
            })
        );
    }
}

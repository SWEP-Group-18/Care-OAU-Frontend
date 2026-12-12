
import { Utils } from '../core/utils.js';
/**
 * Care-OAU - Admin / Staff Sidebar Component
 * Matches Figma visual specifications, left navigation, collapse toggle, and mobile drawer.
 */

import { Storage } from '../core/storage.js';
import { APP_CONFIG } from '../core/config.js';
import { Navigation } from '../core/navigation.js';
import { MobileTabNav } from './mobile-tab-nav.js';

export const AdminSidebar = {
  render() {
    // Render mobile bottom tab bar
    MobileTabNav.render('admin');

    const sidebarEl = document.querySelector('.sidebar');
    if (!sidebarEl) return;

    // Desktop sidebar is always fixed full-width; ensure no collapsed class remains
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('sidebar-collapsed');
    }

    const user = Storage.get(APP_CONFIG.STORAGE_KEYS.AUTH_USER) || {
      name: 'Dr. Adeleke',
      staffId: 'STAFF/MED/002',
      role: 'admin'
    };

    const initials = (user.name || 'DA')
      .split(' ')
      .map(n => n.charAt(0))
      .slice(0, 2)
      .join('')
      .toUpperCase();

    // Update existing sidebar content without replacing its markup
    const avatar = sidebarEl.querySelector('.sidebar-profile-card .avatar');
    const profileName = sidebarEl.querySelector('.profile-name strong');
    const staffId = sidebarEl.querySelector('.profile-name small');

    if (avatar) avatar.textContent = initials;
    if (profileName) profileName.textContent = user.name || 'Staff';
    if (staffId) staffId.textContent = user.staffId || 'Staff';

    this.bindEvents(sidebarEl);
    Navigation.highlightActiveLink();
  },

  bindEvents(sidebarEl) {
    // Logout handler
    const logoutBtn = sidebarEl.querySelector('#btn-sidebar-logout');

    if (logoutBtn) {
      logoutBtn.onclick = (e) => {
        e.preventDefault();
        Navigation.logout();
      };
    }
  }
};

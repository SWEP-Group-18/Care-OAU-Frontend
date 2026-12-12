
import { Utils } from '../core/utils.js';
/**
 * Care-OAU - Student Sidebar Component
 * Matches Figma visual specifications, left navigation, collapse toggle, and mobile drawer.
 */

import { Storage } from '../core/storage.js';
import { APP_CONFIG } from '../core/config.js';
import { Navigation } from '../core/navigation.js';
import { MobileTabNav } from './mobile-tab-nav.js';

export const StudentSidebar = {
  render() {
    // Render mobile bottom tab bar
    MobileTabNav.render('student');

    const sidebarEl = document.querySelector('.sidebar');
    if (!sidebarEl) return;

    // Desktop sidebar is always fixed full-width; ensure no collapsed class remains
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('sidebar-collapsed');
    }

    const user = Storage.get(APP_CONFIG.STORAGE_KEYS.AUTH_USER) || {
      name: 'Amina Yusuf',
      matricNo: '21/SCI/1048',
      role: 'student'
    };

    const initials = (user.name || 'AY')
      .split(' ')
      .map(n => n.charAt(0))
      .slice(0, 2)
      .join('')
      .toUpperCase();

    // Hydrate the existing static sidebar markup.
    const avatar = sidebarEl.querySelector('.sidebar-profile-card .avatar');
    const profileName = sidebarEl.querySelector('.sidebar-profile-card .profile-name strong');
    const matricNo = sidebarEl.querySelector('.sidebar-profile-card .profile-name small');

    if (avatar) {
      avatar.textContent = initials;
    }

    if (profileName) {
      profileName.textContent = user.name || 'Student';
    }

    if (matricNo) {
      matricNo.textContent = user.matricNo || 'Student';
    }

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

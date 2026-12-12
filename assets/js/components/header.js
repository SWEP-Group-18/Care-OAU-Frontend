import { openStaffAccount } from './staff-account.js';
import { Utils } from '../core/utils.js';
import { Storage } from '../core/storage.js';
import { APP_CONFIG } from '../core/config.js';
import { Navigation } from '../core/navigation.js';
import { Dropdown } from '../components/dropdown.js';
import { EmergencyWidget } from './emergency-widget.js';

export const Header = {
  render(title = 'Dashboard') {
    const headerContainer = document.querySelector('.top-header');
    if (!headerContainer) return;

    const user = Storage.get(APP_CONFIG.STORAGE_KEYS.AUTH_USER) || {
      name: 'OAU Student',
      role: 'student',
      matricNo: 'CSC/2021/045'
    };

    const isInSubDir = typeof window !== 'undefined' && 
      (window.location.pathname.includes('/admin/') || window.location.pathname.includes('/student/'));
    const logoSrc = isInSubDir ? '../assets/images/oau-logo.png' : 'assets/images/oau-logo.png';
    const homeHref = user.role === 'admin' ? 'dashboard.html' : 'dashboard.html';

    // Update existing header content without replacing its markup
    const pageTitle = headerContainer.querySelector('.page-title');
    const logoLink = headerContainer.querySelector('.header-logo-link');
    const logo = headerContainer.querySelector('.header-oau-logo');
    const userAvatar = headerContainer.querySelector('.user-avatar');
    const userName = headerContainer.querySelector('.header-user-name');
    const accountUserName = headerContainer.querySelector('.dropdown-user-header .text-bold');
    const accountUserId = headerContainer.querySelector('.dropdown-user-header .text-xs:not(.text-bold)');

    if (pageTitle) pageTitle.textContent = title;
    if (logoLink) logoLink.href = homeHref;
    if (logo) logo.src = logoSrc;
    if (userAvatar) userAvatar.textContent = (user.name || 'U').charAt(0).toUpperCase();
    if (userName) userName.textContent = user.name || 'User';
    if (accountUserName) accountUserName.textContent = user.name || 'User';
    if (accountUserId) accountUserId.textContent = user.matricNo || user.staffId || user.email || '';

    // Hook up staff account actions
    const staffViewProfile = headerContainer.querySelector('#staff-view-profile');
    if (staffViewProfile) {
      staffViewProfile.onclick = () => openStaffAccount();
    }

    const staffChangePassword = headerContainer.querySelector('#staff-change-password');
    if (staffChangePassword) {
      staffChangePassword.onclick = () => openStaffAccount({ password: true });
    }

    // Hook up logout
    const logoutBtn = headerContainer.querySelector('#header-logout-btn');
    if (logoutBtn) {
      logoutBtn.onclick = (e) => {
        e.preventDefault();
        Navigation.logout();
      };
    }

    // Initialize dropdown toggle behavior (user menu, etc.)
    Dropdown.init();

    // Mount emergency medical contact widget for students
    const isStudentPage = typeof window !== 'undefined' && 
      (window.location.pathname.includes('/student/') || user.role === 'student') &&
      !window.location.pathname.includes('/admin/');
    if (isStudentPage) {
      EmergencyWidget.mount();
    }
  }
};

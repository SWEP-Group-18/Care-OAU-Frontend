
import { Navigation } from '../core/navigation.js';
import { AdminSidebar } from '../components/admin-sidebar.js';
import { Header } from '../components/header.js';

const ROUTES = {
  'dashboard': {
    module: '../admin/dashboard.js',
    initialize: 'initializeAdminDashboard',
    destroy: 'destroyAdminDashboard',
    headerTitle: 'Staff Dashboard'
  },
  'appointments': {
    module: '../admin/appointments.js',
    initialize: 'initializeAppointments',
    destroy: 'destroyAppointments',
    headerTitle: 'Appointment Management & Check-in'
  },
  'queue-management': {
    module: '../admin/queue.js',
    initialize: 'initializeQueue',
    destroy: 'destroyQueue',
    headerTitle: 'Clinic Queue Management & Callboard'
  },
  'doctor-management': {
    module: '../admin/doctors.js',
    initialize: 'initializeDoctors',
    destroy: 'destroyDoctors',
    headerTitle: 'Doctor Management'
  },
  'service-management': {
    module: '../admin/services.js',
    initialize: 'initializeServices',
    destroy: 'destroyServices',
    headerTitle: 'Medical Service Management'
  }
};

const PAGE_STYLE_ATTRIBUTE = 'data-router-page-style';

let activePage = null;
let navigationVersion = 0;
let styleLoadVersion = 0;
let socketIOLoadPromise = null;

const pageCache = new Map();
const pageFetches = new Map();

function loadSocketIO() {
  if (typeof window.io === 'function') {
    return Promise.resolve();
  }

  if (socketIOLoadPromise) {
    return socketIOLoadPromise;
  }

  socketIOLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');

    script.src = new URL(
      '../vendor/socket.io.min.js',
      import.meta.url
    ).href;

    script.onload = () => {
      if (typeof window.io === 'function') {
        resolve();
      } else {
        reject(new Error('Socket.IO client failed to initialize.'));
      }
    };

    script.onerror = () => {
      reject(new Error('Failed to load Socket.IO client.'));
    };

    document.head.appendChild(script);
  }).catch(error => {
    socketIOLoadPromise = null;
    throw error;
  });

  return socketIOLoadPromise;
}

function getRoute(url = window.location.href) {
  const parsedUrl = new URL(url, window.location.href);
  const fileName = parsedUrl.pathname.split('/').pop();
  const routeName = fileName.replace(/\.html$/, '');

  return ROUTES[routeName] || null;
}

function getPageCacheKey(url) {
  const parsedUrl = new URL(url, window.location.href);

  parsedUrl.pathname = parsedUrl.pathname.replace(/\.html$/, '');

  return parsedUrl.href;
}

async function loadPageDocument(url) {
  const cacheKey = getPageCacheKey(url);

  if (pageCache.has(cacheKey)) {
    return pageCache.get(cacheKey);
  }

  if (pageFetches.has(cacheKey)) {
    return pageFetches.get(cacheKey);
  }

  const pageRequest = (async () => {
    const response = await fetch(url);

    if (!response.ok) {
      throw new Error(`Page request failed: ${response.status}`);
    }

    const html = await response.text();

    const parser = new DOMParser();
    const pageDocument = parser.parseFromString(html, 'text/html');

    const mainContent = pageDocument.querySelector('main.content-container');

    if (!mainContent) {
      throw new Error('Destination page is missing main.content-container.');
    }

    pageCache.set(cacheKey, pageDocument);

    return pageDocument;
  })();

  pageFetches.set(cacheKey, pageRequest);

  try {
    return await pageRequest;
  } finally {
    pageFetches.delete(cacheKey);
  }
}

function highlightPendingRoute(url) {
  const targetUrl = new URL(url, window.location.href);

  document.querySelectorAll(
    '.sidebar-nav .sidebar-link, .mobile-tab-nav .mobile-tab-link'
  ).forEach(link => {
    const linkUrl = new URL(link.href, window.location.href);
    const isActive = linkUrl.pathname === targetUrl.pathname;
    const isMobileTab = link.classList.contains('mobile-tab-link');

    link.classList.toggle('active', isActive);

    if (isActive) {
      link.setAttribute('aria-current', 'page');

      if (!isMobileTab && !link.querySelector('.active-indicator')) {
        const indicator = document.createElement('i');
        indicator.className = 'active-indicator';
        link.appendChild(indicator);
      }
    } else {
      link.removeAttribute('aria-current');

      const indicator = link.querySelector('.active-indicator');
      if (indicator) indicator.remove();
    }
  });
}

async function updatePageStyles(pageDocument, pageUrl) {
  const currentStyleLoad = ++styleLoadVersion;

  const destinationStyles = [
    ...pageDocument.querySelectorAll('link[rel="stylesheet"]')
  ].filter(link => {
    const href = link.getAttribute('href');

    return href?.includes('/css/pages/') ||
           href?.includes('/css/tweak/');
  });

  const destinationUrls = destinationStyles.map(link =>
    new URL(link.getAttribute('href'), pageUrl).href
  );

  const loadedStyles = [];

  for (const stylesheetUrl of destinationUrls) {
    const existingStyle = [
      ...document.querySelectorAll('link[rel="stylesheet"]')
    ].find(link => link.href === stylesheetUrl);

    if (existingStyle) {
      loadedStyles.push(existingStyle);
      continue;
    }

    const newStyle = document.createElement('link');
    newStyle.rel = 'stylesheet';
    newStyle.href = stylesheetUrl;
    newStyle.setAttribute(PAGE_STYLE_ATTRIBUTE, '');

    const loaded = await new Promise(resolve => {
      newStyle.onload = () => resolve(true);

      newStyle.onerror = () => {
        console.error('Failed to load page stylesheet:', stylesheetUrl);
        resolve(false);
      };

      document.head.appendChild(newStyle);
    });

    if (currentStyleLoad !== styleLoadVersion) {
      newStyle.remove();
      return;
    }

    if (loaded) {
      loadedStyles.push(newStyle);
    }
  }

  if (currentStyleLoad !== styleLoadVersion) return;

  loadedStyles.forEach(link => {
    link.setAttribute(PAGE_STYLE_ATTRIBUTE, '');
  });

  document.querySelectorAll(
    `link[${PAGE_STYLE_ATTRIBUTE}]`
  ).forEach(link => {
    if (!destinationUrls.includes(link.href)) {
      link.remove();
    }
  });
}

async function initializePage(route, currentNavigation = navigationVersion) {
  await loadSocketIO();

  if (currentNavigation !== navigationVersion) return;

  const moduleUrl = new URL(route.module, import.meta.url);
  const pageModule = await import(moduleUrl.href);

  if (currentNavigation !== navigationVersion) return;

  const initialize = pageModule[route.initialize];

  if (typeof initialize !== 'function') {
    throw new Error(
      `Missing ${route.initialize} export in ${route.module}`
    );
  }

  activePage = {
    module: pageModule,
    destroyName: route.destroy
  };

  try {
    await initialize();
  } catch (error) {
    if (activePage?.module === pageModule) {
      activePage = null;

      const destroy = pageModule[route.destroy];

      if (typeof destroy === 'function') {
        await destroy();
      }
    }

    throw error;
  }
}

async function destroyCurrentPage() {
  if (!activePage) return;

  const { module: pageModule, destroyName } = activePage;

  activePage = null;

  const destroy = pageModule[destroyName];

  if (typeof destroy === 'function') {
    await destroy();
  }
}

async function navigate(
  url,
  addHistory = true,
  explicitClick = false,
  forceNavigation = false
) {
  const targetUrl = new URL(url, window.location.href);
  targetUrl.pathname = targetUrl.pathname.replace(/\.html$/, '');
  const route = getRoute(targetUrl.href);

  if (!route) {
    window.location.href = targetUrl.href;
    return;
  }

  if (
    !forceNavigation &&
    targetUrl.pathname === window.location.pathname &&
    targetUrl.search === window.location.search
  ) {
    return;
  }

  const currentNavigation = ++navigationVersion;

  highlightPendingRoute(targetUrl.href);

  try {
    const pageDocument = await loadPageDocument(targetUrl.href);

    const newContent = pageDocument.querySelector('main.content-container');
    const currentContent = document.querySelector('main.content-container');

    if (!newContent || !currentContent) {
      throw new Error('Destination page is missing main.content-container.');
    }

    if (currentNavigation !== navigationVersion) return;

    await destroyCurrentPage();

    if (currentNavigation !== navigationVersion) return;

    await updatePageStyles(pageDocument, targetUrl.href);

    if (currentNavigation !== navigationVersion) return;

    currentContent.innerHTML = newContent.innerHTML;
    document.title = pageDocument.title;

    if (addHistory) {
      history.pushState({}, '', targetUrl.href);
    }

    Header.render(route.headerTitle);

    await initializePage(route, currentNavigation);

    if (currentNavigation !== navigationVersion) return;

    Header.render(route.headerTitle);
    Navigation.highlightActiveLink();

  } catch (error) {
    console.error('Admin router navigation error:', error);

    if (currentNavigation === navigationVersion) {
      highlightPendingRoute(window.location.href);
    }
  }
}

function handleNavigationClick(event) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey
  ) return;

  const link = event.target.closest('a[href]');

  if (!link) return;

  if (link.target === '_blank' || link.hasAttribute('download')) return;

  if (link.hasAttribute('data-no-router')) return;

  const targetUrl = new URL(link.href, window.location.href);

  if (targetUrl.origin !== window.location.origin) return;
  if (!getRoute(targetUrl.href)) return;

  event.preventDefault();

  navigate(targetUrl.href, true, true);
}

function handleNavigationPrefetch(event) {
  const link = event.target.closest('a[href]');

  if (!link) return;

  if (link.target === '_blank' || link.hasAttribute('download')) return;

  if (link.hasAttribute('data-no-router')) return;

  const targetUrl = new URL(link.href, window.location.href);

  if (targetUrl.origin !== window.location.origin) return;
  if (!getRoute(targetUrl.href)) return;

  const cacheKey = getPageCacheKey(targetUrl.href);

  if (pageCache.has(cacheKey) || pageFetches.has(cacheKey)) return;

  loadPageDocument(targetUrl.href).catch(() => {});
}

function handlePopState() {
  highlightPendingRoute(window.location.href);
  navigate(window.location.href, false, false, true);
}

async function startRouter() {
  const route = getRoute();

  if (!route) return;

  const currentPageStyles = [
    ...document.querySelectorAll('link[rel="stylesheet"]')
  ].filter(link => {
    const href = link.getAttribute('href');

    return href?.includes('/css/pages/') ||
           href?.includes('/css/tweak/');
  });

  currentPageStyles.forEach(link => {
    link.setAttribute(PAGE_STYLE_ATTRIBUTE, '');
  });

  document.addEventListener('click', handleNavigationClick);
  document.addEventListener('pointerover', handleNavigationPrefetch);
  window.addEventListener('popstate', handlePopState);

  try {
    await loadSocketIO();

    Header.render(route.headerTitle);
    AdminSidebar.render();

    await initializePage(route);

    Header.render(route.headerTitle);
    Navigation.highlightActiveLink();

  } catch (error) {
    console.error('Admin router initialization error:', error);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startRouter, { once: true });
} else {
  startRouter();
}

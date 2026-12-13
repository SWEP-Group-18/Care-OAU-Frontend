
import { Navigation } from '../core/navigation.js';
import { Header } from '../components/header.js';
import { StudentSidebar } from '../components/student-sidebar.js';

const ROUTES = {
  'dashboard': {
    module: '../student/dashboard.js',
    initialize: 'initializeDashboard',
    destroy: 'destroyDashboard',
    headerTitle: 'Student Healthcare Dashboard'
  },
  'doctors': {
    module: '../student/doctors.js',
    initialize: 'initializeDoctors',
    destroy: 'destroyDoctors',
    headerTitle: 'Doctor Availability',
    styles: [
      '../../css/pages/doctor-availability.css',
      '../../css/tweak/doctor-availability-tweak.css'
    ]
  },
  'my-appointments': {
    module: '../student/appointments.js',
    initialize: 'initializeMyAppointments',
    destroy: 'destroyMyAppointments',
    headerTitle: 'My Appointments'
  },
  'book-appointment': {
    module: '../student/book-appointment.js',
    initialize: 'initializeBookingWizard',
    destroy: 'destroyBookingWizard',
    headerTitle: 'Book Appointment'
  },
  'queue-tracking': {
    module: '../student/queue.js',
    initialize: 'initializeQueueTracker',
    destroy: 'destroyQueueTracker',
    headerTitle: 'Real-time Queue Tracking'
  }
};

const PAGE_STYLE_ATTRIBUTE = 'data-router-page-style';

let activePage = null;
let navigationVersion = 0;
let styleLoadVersion = 0;
let socketIOLoadPromise = null;

const stylePromises = new Map();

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

function highlightPendingRoute(url) {
  const targetUrl = new URL(url, window.location.href);

  document.querySelectorAll(
    '.sidebar-nav .sidebar-link, .mobile-tab-nav .mobile-tab-link'
  ).forEach(link => {
    const linkUrl = new URL(link.href, window.location.href);
    const isActive = linkUrl.pathname.replace(/\.html$/, '') ===
                     targetUrl.pathname.replace(/\.html$/, '');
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

function loadPageStyles(destinationUrls) {
  return Promise.all(
    destinationUrls.map(stylesheetUrl => {
      const existingPromise = stylePromises.get(stylesheetUrl);

      if (existingPromise) {
        return existingPromise;
      }

      const existingStyle = [
        ...document.querySelectorAll('link[rel="stylesheet"]')
      ].find(link => link.href === stylesheetUrl);

      if (existingStyle) {
        if (existingStyle.sheet) {
          return Promise.resolve(existingStyle);
        }

        const loadPromise = new Promise(resolve => {
          existingStyle.addEventListener(
            'load',
            () => resolve(existingStyle),
            { once: true }
          );

          existingStyle.addEventListener(
            'error',
            () => {
              console.error('Failed to load page stylesheet:', stylesheetUrl);
              resolve(null);
            },
            { once: true }
          );
        });

        stylePromises.set(stylesheetUrl, loadPromise);

        loadPromise.then(() => {
          stylePromises.delete(stylesheetUrl);
        });

        return loadPromise;
      }

      const newStyle = document.createElement('link');
      newStyle.rel = 'stylesheet';
      newStyle.href = stylesheetUrl;
      newStyle.setAttribute(PAGE_STYLE_ATTRIBUTE, '');

      const loadPromise = new Promise(resolve => {
        newStyle.onload = () => resolve(newStyle);

        newStyle.onerror = () => {
          console.error('Failed to load page stylesheet:', stylesheetUrl);
          newStyle.remove();
          resolve(null);
        };

        document.head.appendChild(newStyle);
      });

      stylePromises.set(stylesheetUrl, loadPromise);

      loadPromise.then(() => {
        stylePromises.delete(stylesheetUrl);
      });

      return loadPromise;
    })
  );
}

async function updatePageStyles(pageDocument, pageUrl, routeStyles = []) {
  const currentStyleLoad = ++styleLoadVersion;

  const destinationStyles = [
    ...pageDocument.querySelectorAll('link[rel="stylesheet"]')
  ].filter(link => {
    const href = link.getAttribute('href');

    return href?.includes('/css/pages/') ||
           href?.includes('/css/tweak/');
  });

  const destinationUrls = [
    ...new Set([
      ...destinationStyles.map(link =>
        new URL(link.getAttribute('href'), pageUrl).href
      ),
      ...routeStyles.map(stylesheet =>
        new URL(stylesheet, import.meta.url).href
      )
    ])
  ];

  const loadedStyles = await loadPageStyles(destinationUrls);

  if (currentStyleLoad !== styleLoadVersion) return;

  loadedStyles.filter(Boolean).forEach(link => {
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
  const requestUrl = new URL(url, window.location.href);
  const targetUrl = new URL(requestUrl);

  targetUrl.pathname = targetUrl.pathname.replace(/\.html$/, '');

  if (!requestUrl.pathname.endsWith('.html')) {
    requestUrl.pathname += '.html';
  }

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
    if (
      explicitClick &&
      route.initialize === 'initializeBookingWizard'
    ) {
      await activePage?.module?.restartBookingWizard?.();
    }

    return;
  }

  const currentNavigation = ++navigationVersion;

  // Immediately update the sidebar indicator.
  highlightPendingRoute(targetUrl.href);

  try {
    // Start loading destination CSS immediately.
    const stylesPromise = loadPageStyles(
      (route.styles || []).map(stylesheet =>
        new URL(stylesheet, import.meta.url).href
      )
    );

    // Fetch the destination HTML at the same time.
    const responsePromise = fetch(requestUrl.href);

    const response = await responsePromise;

    if (!response.ok) {
      throw new Error(`Page request failed: ${response.status}`);
    }

    const html = await response.text();

    const parser = new DOMParser();
    const pageDocument = parser.parseFromString(html, 'text/html');

    const newContent = pageDocument.querySelector('main.content-container');
    const currentContent = document.querySelector('main.content-container');

    if (!newContent || !currentContent) {
      throw new Error('Destination page is missing main.content-container.');
    }

    if (currentNavigation !== navigationVersion) return;

    // Wait for both route CSS and any other page-specific styles.
    await Promise.all([
      stylesPromise,
      updatePageStyles(pageDocument, requestUrl.href, route.styles || [])
    ]);

    if (currentNavigation !== navigationVersion) return;

    await destroyCurrentPage();

    if (currentNavigation !== navigationVersion) return;

    // Sync destination page classes before rendering its content.
    currentContent.className = newContent.className;

    currentContent.innerHTML = newContent.innerHTML;
    document.title = pageDocument.title;

    if (addHistory) {
      history.pushState({}, '', targetUrl.href);
    }

    Header.render(route.headerTitle);

    await initializePage(route, currentNavigation);

    if (currentNavigation !== navigationVersion) return;

    if (
      explicitClick &&
      route.initialize === 'initializeBookingWizard'
    ) {
      await activePage?.module?.restartBookingWizard?.();
    }

    if (currentNavigation !== navigationVersion) return;

    Navigation.highlightActiveLink();

  } catch (error) {
    console.error('Student router navigation error:', error);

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

  highlightPendingRoute(targetUrl.href);

  navigate(targetUrl.href, true, true);
}

function handlePopState() {
  highlightPendingRoute(window.location.href);
  navigate(window.location.href, false, false, true);
}

async function startRouter() {
  const route = getRoute();

  if (!route) return;

  const initialNavigation = navigationVersion;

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
  window.addEventListener('popstate', handlePopState);

  try {
    // Render the shared layout once.
    Header.render(route.headerTitle);
    StudentSidebar.render();

    await loadSocketIO();

    if (initialNavigation !== navigationVersion) return;

    await loadPageStyles(
      (route.styles || []).map(stylesheet =>
        new URL(stylesheet, import.meta.url).href
      )
    );

    if (initialNavigation !== navigationVersion) return;

    await initializePage(route, initialNavigation);

    if (initialNavigation !== navigationVersion) return;

    Navigation.highlightActiveLink();

  } catch (error) {
    if (initialNavigation === navigationVersion) {
      console.error('Student router initialization error:', error);
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startRouter, { once: true });
} else {
  startRouter();
}

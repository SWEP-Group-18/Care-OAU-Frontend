
async function startRouter() {
  const route = getRoute();

  if (!route) return;

  // Capture the initial navigation before any asynchronous work begins.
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
    await loadSocketIO();

    // A newer navigation may have started while Socket.IO was loading.
    if (initialNavigation !== navigationVersion) return;

    Header.render(route.headerTitle);
    AdminSidebar.render();

    await initializePage(route, initialNavigation);

    // Never let an old startup overwrite a newer route.
    if (initialNavigation !== navigationVersion) return;

    Header.render(route.headerTitle);

    Navigation.highlightActiveLink();

  } catch (error) {
    if (initialNavigation === navigationVersion) {
      console.error('Admin router initialization error:', error);
    }
  }
}


import { DashboardService } from '../services/dashboard-service.js';
import { Navigation } from '../core/navigation.js';
import { Storage } from '../core/storage.js';
import { APP_CONFIG } from '../core/config.js';
import { SyncManager } from '../core/sync-manager.js';
import { socket } from '../core/socket.js';

/**
 * OAU Health Care - Student Dashboard Logic (Figma Aligned)
 * Handles welcome banner, availability stats, upcoming appointment card, and queue state.
 */

let dashboardRefreshPromise = null;
let dashboardRefreshRequested = false;
let isDashboardActive = false;

/**
 * Initialize student dashboard.
 */
export function initializeDashboard() {
  if (!Navigation.requireAuth('student')) return;
  if (isDashboardActive) return;

  const user = Storage.get(APP_CONFIG.STORAGE_KEYS.AUTH_USER);

  if (!user) {
    window.location.href = '../student/auth.html';
    return;
  }

  isDashboardActive = true;

  // Set greeting & current date eyebrow
  renderWelcomeRow(user);

  // Listen for backend dashboard updates.
  socket.off('dashboard:updated', handleDashboardChange);
  socket.on('dashboard:updated', handleDashboardChange);

  // Refresh dashboard data after reconnecting.
  socket.off('connect', handleDashboardChange);
  socket.on('connect', handleDashboardChange);

  // Initial dashboard fetch
  loadDashboardData();
}

/**
 * Clean up dashboard resources before leaving the page.
 */
export function destroyDashboard() {
  isDashboardActive = false;

  dashboardRefreshRequested = false;

  // Remove dashboard socket listeners.
  socket.off('dashboard:updated', handleDashboardChange);
  socket.off('connect', handleDashboardChange);
}

function handleDashboardChange() {
  if (!isDashboardActive) return;

  loadDashboardData();
}

function handleDashboardStorage(event) {
  if (event.key?.startsWith('care_oau_')) loadDashboardData();
}

function renderWelcomeRow(user) {
  const dateEyebrow = document.getElementById('dashboard-date-eyebrow');
  const welcomeName = document.getElementById('welcome-student-name');

  const now = new Date();
  const options = {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  };

  const formattedDate = now.toLocaleDateString('en-GB', options);

  if (dateEyebrow) {
    dateEyebrow.textContent = formattedDate;
  }

  const hours = now.getHours();
  let greeting = 'Good morning';
  if (hours >= 12 && hours < 17) greeting = 'Good afternoon';
  else if (hours >= 17) greeting = 'Good evening';

  const firstName = (user.name || 'Student').split(' ')[0];
  if (welcomeName) {
    welcomeName.textContent = `${greeting}, ${firstName}.`;
  }
}

async function loadDashboardData() {
  if (!isDashboardActive) return;

  dashboardRefreshRequested = true;

  if (dashboardRefreshPromise) {
    return dashboardRefreshPromise;
  }

  dashboardRefreshPromise = (async () => {
    while (dashboardRefreshRequested && isDashboardActive) {
      dashboardRefreshRequested = false;

      try {
        const dashboard = await DashboardService.getStudentDashboard();

        if (!isDashboardActive) return;
        if (!dashboard) continue;

        const { availability, upcomingAppointment, queue } = dashboard;

        renderAvailability(availability);

        const statDoctors = document.getElementById('stat-doctors-today');
        const statSlot = document.getElementById('stat-next-slot');

        if (statDoctors) {
          statDoctors.textContent = availability?.doctorsOnDuty ?? 0;
        }

        if (statSlot) {
          if (availability?.nextAvailableSlot) {
            const [time, period] = formatTime(
              availability.nextAvailableSlot
            ).split(' ');

            statSlot.innerHTML = `${time} <small>${period}</small>`;
          } else {
            statSlot.textContent = 'No slots';
          }
        }

        renderUpcomingAppointment(upcomingAppointment);
        renderQueueStatus(queue);

      } catch (error) {
        if (!isDashboardActive) return;

        console.error(
          'Failed to load student dashboard:',
          error
        );
      }
    }
  })();

  try {
    await dashboardRefreshPromise;
  } finally {
    dashboardRefreshPromise = null;
  }
}

function formatTime(time) {
  if (!time) return 'Time not assigned';

  const [hours, minutes] = time.split(':').map(Number);
  const period = hours >= 12 ? 'PM' : 'AM';
  const hour12 = hours % 12 || 12;

  return `${String(hour12).padStart(2, '0')}:${String(minutes).padStart(2, '0')} ${period}`;
}

/**
 * =========================================
 * UPCOMING APPOINTMENT CARD
 * =========================================
 */
function renderUpcomingAppointment(activeAppt) {
  const container = document.getElementById('latest-appointment-container');
  if (!container) return;

  if (!activeAppt) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="quiet-icon">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect width="18" height="18" x="3" y="4" rx="2" ry="2"></rect>
            <line x1="16" y1="2" x2="16" y2="6"></line>
            <line x1="8" y1="2" x2="8" y2="6"></line>
            <line x1="3" y1="10" x2="21" y2="10"></line>
          </svg>
        </div>
        <h3>No upcoming appointments</h3>
        <p>You have no active appointments scheduled at the moment.</p>
        <div style="display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; margin-top: 14px;">
          <a href="book-appointment.html" class="button button-primary">Book Appointment</a>
        </div>
      </div>
    `;
    return;
  }

  // Format date parts
  let month = 'MAY';
  let dayNum = '15';
  let dayName = 'Thursday';

  if (activeAppt.date) {
    const d = new Date(
      activeAppt.date.includes('T')
        ? activeAppt.date
        : activeAppt.date + 'T12:00:00'
    );

    if (!isNaN(d.getTime())) {
      month = d.toLocaleDateString('en-US', { month: 'short' }).toUpperCase();
      dayNum = d.getDate();
      dayName = d.toLocaleDateString('en-US', { weekday: 'long' });
    }
  }

  // Status badge logic
  let badgeTone = 'badge-warning';
  let statusText = 'Pending';
  let statusClass = 'pending';

  if (activeAppt.status === 'approved') {
    badgeTone = 'badge-success';
    statusText = 'Approved';
    statusClass = 'approved';
  } else if (activeAppt.status === 'checked_in') {
    badgeTone = 'badge-info';
    statusText = 'Checked In';
    statusClass = 'checked_in';
  } else if (activeAppt.status === 'in_consultation') {
    badgeTone = 'badge-info';
    statusText = 'In Consultation';
    statusClass = 'checked_in';
  }

  // Format appointment time
  const startTime = formatTime(activeAppt.startTime);

  container.innerHTML = `
    <article class="appointment-card">
      <div class="appointment-date">
        <span>${month}</span>
        <strong>${dayNum}</strong>
        <small>${dayName}</small>
      </div>
      <div class="appointment-main">
        <div class="card-title-row">
          <div>
            <h3>${activeAppt.service?.name || 'General Consultation'}</h3>
            <p>${activeAppt.doctor?.name || 'Doctor not assigned'}</p>
          </div>
          <span class="badge ${badgeTone} appointment-status-${statusClass}">
            <span class="badge-dot"></span>
            ${statusText}
          </span>
        </div>
        <div class="appointment-meta">
          <span>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <circle cx="12" cy="12" r="10"></circle>
              <polyline points="12 6 12 12 16 14"></polyline>
            </svg>
            ${startTime}
          </span>
          <span>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"></path>
              <circle cx="12" cy="10" r="2.5"></circle>
            </svg>
            ${activeAppt.location || 'Location not assigned'}
          </span>
        </div>
        <div class="appointment-actions">
          <span>Ref: ${activeAppt.publicId}</span>
          <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
            <a href="my-appointments.html?appointmentId=${encodeURIComponent(activeAppt.publicId)}" class="button button-secondary">
              View appointment
            </a>
            <a href="my-appointments.html?tab=history" class="btn btn-ghost">
              View History
            </a>
          </div>
        </div>
      </div>
    </article>
  `;
}

function renderQueueStatus(queue) {
  const container = document.getElementById('queue-status-container');
  if (!container) return;

  // Check if student has checked in
  const checkedInEntry = queue;

  if (!checkedInEntry) {
    container.innerHTML = `
      <div class="quiet-card">
        <div class="quiet-icon">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="10"></circle>
            <polyline points="12 6 12 12 16 14"></polyline>
          </svg>
        </div>
        <h3>Queue tracking starts at check-in</h3>
        <p>When reception checks you in, your queue number and estimated wait will appear here.</p>
        <a href="queue-tracking.html" class="text-link">
          How queue tracking works
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="9 18 15 12 9 6"></polyline>
          </svg>
        </a>
      </div>
    `;
    return;
  }

  // Get doctor from queue entry
  const doctorName = checkedInEntry.doctor?.name || 'Not assigned';

  // Queue status badge
  const status = checkedInEntry.status;
  let statusClass = 'waiting';
  let statusText = 'Waiting';

  if (status === 'called') {
    statusClass = 'called';
    statusText = 'Called';
  } else if (status === 'in_progress') {
    statusClass = 'in-progress';
    statusText = 'In Progress';
  } else if (status === 'completed') {
    statusClass = 'completed';
    statusText = 'Completed';
  } else if (status === 'no_show') {
    statusClass = 'no-show';
    statusText = 'No Show';
  } else if (status === 'cancelled') {
    statusClass = 'cancelled';
    statusText = 'Cancelled';
  }

  container.innerHTML = `
    <div class="queue-card">
      <div class="queue-card-top">
        <span class="queue-card-status ${statusClass}">
          <span class="queue-card-status-dot"></span>
          ${statusText}
        </span>
      </div>

      <div class="queue-card-number">
        <span>${checkedInEntry.queueNumber != null
                ? `Q-${String(checkedInEntry.queueNumber).padStart(3, '0')}`
                : '—'}
        </span>
      </div>

      <div class="queue-card-details">
        <div class="queue-card-detail">
          <div class="queue-card-icon location">
            <svg viewBox="0 0 24 24" role="img" aria-label="Location">
              <path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0z"/>
              <circle cx="12" cy="10" r="3"/>
            </svg>
          </div>
          <strong>${checkedInEntry.assignedClinic?.consultingRoom || 'Not assigned'}</strong>
        </div>

        <div class="queue-card-detail">
          <div class="queue-card-icon doctor">
            <svg viewBox="0 0 24 24" role="img" aria-label="Doctor">
              <path d="M11 2v2M5 2v2M5 3H4a2 2 0 0 0-2 2v4a6 6 0 0 0 12 0V5a2 2 0 0 0-2-2h-1M8 15a6 6 0 0 0 12 0v-3"/>
              <circle cx="20" cy="10" r="2"/>
            </svg>
          </div>
          <strong>${doctorName}</strong>
        </div>
      </div>

      <a href="queue-tracking.html" class="queue-card-track">
        Track Live Queue Position
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M5 12h14"></path>
          <path d="m12 5 7 7-7 7"></path>
        </svg>
      </a>
    </div>
  `;
}

/**
 * Update consultation availability banner.
 */
function renderAvailability(availability) {
  const consultationsOpen = availability?.consultationsOpen === true;

  const bookingKicker = document.querySelector('.booking-kicker');
  const consultationText = document.querySelector('.open-row > div > span');
  const statusBadge = document.querySelector('.open-row .badge');

  if (bookingKicker) {
    const textNode = [...bookingKicker.childNodes]
      .find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());

    if (textNode) {
      textNode.textContent = consultationsOpen
        ? 'Appointments available today'
        : 'Regular consultations are closed today';
    }
  }

  if (consultationText) {
    consultationText.textContent = consultationsOpen
      ? `Consultations until ${formatTime(availability.consultationHours?.endTime)}`
      : 'Emergency services available 24/7';
  }

  if (statusBadge) {
    statusBadge.classList.toggle('badge-success', consultationsOpen);
    statusBadge.classList.toggle('badge-danger', !consultationsOpen);

    const badgeText = [...statusBadge.childNodes]
      .find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());

    if (badgeText) {
      badgeText.textContent = consultationsOpen ? 'Open' : 'Closed';
    }
  }
}
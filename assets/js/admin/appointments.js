
import { availableSlots } from '../services/availability.js';
import { Storage } from '../core/storage.js';
import { Navigation } from '../core/navigation.js';
/**
 * Care-OAU - Admin Appointment Management Logic
 * Handles request triage (approve/reject), patient arrival check-in with sequential
 * queue ticket generation, rescheduling, and hospital referrals.
 */

import { AppointmentService } from '../services/appointment-service.js';
import { AdminSidebar } from '../components/admin-sidebar.js';
import { Header } from '../components/header.js';
import { Toast } from '../components/toast.js';
import { Modal } from '../components/modal.js';
import { Utils } from '../core/utils.js';
import { APP_CONFIG } from '../core/config.js';
import { socket } from '../core/socket.js';

let activeFilter = 'all';
let searchQuery = '';
let searchDateFilter = '';

let adminAppointments = [];
let pendingCancellationUpdateIds = new Set();
let processingAppointmentActions = new Set();

let appointmentsAbortController = null;
let isAppointmentsActive = false;
let appointmentsSession = 0;

let appointmentSocketHandlers = {};
let appointmentTransitionTimers = new Map();

function initializeAppointmentFiltersFromUrl() {
  const params = new URLSearchParams(window.location.search);

  const requestedStatus = params.get('status');
  const requestedDate = params.get('date');

  activeFilter = 'all';
  searchDateFilter = '';

  if (requestedStatus) {
    const filter = getAppointmentFilterKey(requestedStatus);

    const tabs = document.getElementById('admin-status-tabs');

    const filterExists = tabs && Array.from(
      tabs.querySelectorAll('.tab-filter-btn')
    ).some(btn => getAppointmentFilterKey(btn.dataset.filter) === filter);

    if (filterExists) {
      activeFilter = filter;
    }
  }

  if (requestedDate === 'today') {
    searchDateFilter = new Date().toISOString().split('T')[0];
  }
}
export async function initializeAppointments() {
  if (isAppointmentsActive) return;

  if (!Navigation.requireAuth('admin')) return;

  isAppointmentsActive = true;
  appointmentsSession++;

  appointmentsAbortController = new AbortController();

  initializeAppointmentFiltersFromUrl();
  initControls();
  initializeSocketListeners();
  loadAppointments();
}

export function destroyAppointments() {
  if (!isAppointmentsActive) return;

  isAppointmentsActive = false;
  appointmentsSession++;

  if (appointmentsAbortController) {
    appointmentsAbortController.abort();
    appointmentsAbortController = null;
  }

  if (appointmentSocketHandlers.created) {
    socket.off('appointment:created', appointmentSocketHandlers.created);
  }

  if (appointmentSocketHandlers.updated) {
    socket.off('appointment:updated', appointmentSocketHandlers.updated);
  }

  if (appointmentSocketHandlers.connect) {
    socket.off('connect', appointmentSocketHandlers.connect);
  }

  appointmentSocketHandlers = {};
}


function initControls() {
  const searchInput = document.getElementById('admin-apt-search');

  if (searchInput) {
    searchInput.value = searchQuery;

    searchInput.addEventListener('input', Utils.debounce((e) => {
      if (!isAppointmentsActive) return;

      searchQuery = e.target.value.toLowerCase().trim();
      renderAppointments();
    }, 250), {
      signal: appointmentsAbortController.signal
    });
  }

  const tabs = document.getElementById('admin-status-tabs');

  if (tabs) {
    tabs.classList.add('filters-restoring');

    // Restore the previously selected filter when returning to this page.
    updateActiveFilterTab();

    tabs.querySelectorAll('.tab-filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        if (!isAppointmentsActive) return;

        const filter = getAppointmentFilterKey(btn.dataset.filter);

        const previousFilter = activeFilter;
        const previousDateFilter = searchDateFilter;

        activeFilter = filter;

        // All means every appointment, regardless of date.
        if (filter === 'all') {
          searchDateFilter = '';
        }

        if (
          activeFilter === previousFilter &&
          searchDateFilter === previousDateFilter
        ) return;

        updateActiveFilterTab();
        renderAppointments();

      }, {
        signal: appointmentsAbortController.signal
      });
    });

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        tabs.classList.remove('filters-restoring');
      });
    });
  }

  // Handle appointment card actions through event delegation.
  const appointmentList = document.getElementById('admin-appointments-list');

  if (appointmentList) {
    appointmentList.addEventListener('click', async (event) => {
      const actionElement = event.target.closest('[data-action]');
      if (!actionElement) return;

      const { action, id } = actionElement.dataset;

      if (!id) return;

      switch (action) {
        case 'approve':
          await window.adminApprove(id);
          break;

        case 'reject':
          window.adminReject(id);
          break;

        case 'check-in':
          await window.adminCheckIn(id);
          break;

        case 'reschedule': {
          const apt = getAppointmentById(id);

          if (apt) {
            window.adminReschedule(id, apt.appointmentDate, apt.timeSlot);
          }
          break;
        }

        case 'refer':
          await window.adminIssueReferral(id);
          break;

        case 'details':
          await window.adminViewDetails(id);
          break;
      }
    }, {
      signal: appointmentsAbortController.signal
    });
  }

  // Close appointment action menus when clicking outside.
  document.addEventListener('click', (event) => {
    document.querySelectorAll('.appointment-actions-menu[open]').forEach(menu => {
      if (!menu.contains(event.target)) {
        menu.removeAttribute('open');
      }
    });
  }, {
    signal: appointmentsAbortController.signal
  });

  // Close appointment action menus when pressing Escape.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      document.querySelectorAll('.appointment-actions-menu[open]').forEach(menu => {
        menu.removeAttribute('open');
      });
    }
  }, {
    signal: appointmentsAbortController.signal
  });

  // Appointment details modal controls.
  const detailsModal = document.getElementById('appointment-details-modal');
  const closeButton = document.getElementById('appointment-modal-close');

  if (closeButton && detailsModal) {
    closeButton.addEventListener('click', () => {
      detailsModal.hidden = true;
    }, {
      signal: appointmentsAbortController.signal
    });

    detailsModal.addEventListener('click', (event) => {
      if (event.target === detailsModal) {
        detailsModal.hidden = true;
      }
    }, {
      signal: appointmentsAbortController.signal
    });
  }

  const primaryButton = document.getElementById('appointment-modal-primary-action');
  const rescheduleButton = document.getElementById('appointment-modal-reschedule');
  const rejectButton = document.getElementById('appointment-modal-reject');

  if (primaryButton) {
    primaryButton.addEventListener('click', () => {
      if (!window.currentAdminAppointment) return;

      const apt = window.currentAdminAppointment;
      const status = getAppointmentStatus(apt.status);

      detailsModal.hidden = true;

      if (status === 'Pending') window.adminApprove(apt.id);
      if (status === 'Approved') window.adminCheckIn(apt.id);
    }, {
      signal: appointmentsAbortController.signal
    });
  }

  if (rescheduleButton) {
    rescheduleButton.addEventListener('click', () => {
      const apt = window.currentAdminAppointment;
      if (!apt) return;

      detailsModal.hidden = true;
      window.adminReschedule(apt.id, apt.appointmentDate, apt.timeSlot);
    }, {
      signal: appointmentsAbortController.signal
    });
  }

  if (rejectButton) {
    rejectButton.addEventListener('click', () => {
      const apt = window.currentAdminAppointment;
      if (!apt) return;

      detailsModal.hidden = true;
      window.adminReject(apt.id);
    }, {
      signal: appointmentsAbortController.signal
    });
  }
}


// Above load appointment 

function escape(value) {
  return Utils.escapeHtml(String(value ?? ''));
}

function getAppointmentStatusKey(status) {
  const normalized = String(status || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  if (normalized === 'canceled') return 'cancelled';
  if (normalized === 'checkedin') return 'checked_in';
  if (normalized === 'noshow') return 'no_show';

  return normalized;
}

function getAppointmentFilterKey(filter) {
  const normalized = String(filter || 'all')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  if (normalized === 'checkedin') return 'checked_in';
  if (normalized === 'noshow') return 'no_show';

  return normalized;
}

function getAppointmentStatus(status) {
  const normalized = getAppointmentStatusKey(status);

  const statusMap = {
    'pending': 'Pending',
    'pending_approval': 'Pending',
    'approved': 'Approved',
    'checked_in': 'Checked In',
    'in_consultation': 'Checked In',
    'completed': 'Completed',
    'rejected': 'Rejected',
    'cancelled': 'Cancelled',
    'no_show': 'No Show'
  };

  return statusMap[normalized] || status || 'Pending';
}

function matchesAppointmentFilter(appointment, filter) {
  const status = getAppointmentStatusKey(appointment.status);
  const filterKey = getAppointmentFilterKey(filter);

  switch (filterKey) {
    case 'all':
      return true;

    case 'pending':
      return ['pending', 'pending_approval'].includes(status);

    case 'approved':
      return status === 'approved';

    case 'checked_in':
    case 'in_progress':
      return ['checked_in', 'in_consultation'].includes(status);

    case 'completed':
      return status === 'completed';

    case 'no_show':
      return status === 'no_show';

    case 'rejected':
      return status === 'rejected';

    case 'cancelled':
      return status === 'cancelled';

    default:
      return status === filterKey;
  }
}

function updateActiveFilterTab() {
  const tabs = document.getElementById('admin-status-tabs');

  if (!tabs) return;

  tabs.querySelectorAll('.tab-filter-btn').forEach(tab => {
    tab.classList.toggle(
      'active',
      getAppointmentFilterKey(tab.dataset.filter) === activeFilter
    );
  });
}

function ensureAppointmentVisibleInActiveFilter(appointment) {
  return matchesAppointmentFilter(appointment, activeFilter);
}

function getStatusClass(status) {
  const classes = {
    'Pending': 'status-pending',
    'Approved': 'status-approved',
    'Checked In': 'status-checked-in',
    'Completed': 'status-completed',
    'Rejected': 'status-rejected',
    'Cancelled': 'status-cancelled',
    'No Show': 'status-no-show'
  };

  return classes[getAppointmentStatus(status)] || 'status-pending';
}

function getInitials(name) {
  return String(name || 'Student')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map(part => part.charAt(0).toUpperCase())
    .join('');
}

function getAppointmentDateKey(date) {
  return String(date || '').slice(0, 10);
}

function getAppointmentDateLabel(date) {
  const appointmentDate = new Date(`${date}T00:00:00`);

  return appointmentDate.toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });
}

function getAppointmentTimeValue(time) {
  const match = String(time || '').match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);

  if (!match) return 0;

  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const period = match[3]?.toUpperCase();

  if (period === 'PM' && hours !== 12) hours += 12;
  if (period === 'AM' && hours === 12) hours = 0;

  return (hours * 60) + minutes;
}

function clearNewAppointmentFlag(id) {
  const appointment = adminAppointments.find(
    apt => String(apt.id) === String(id)
  );

  if (!appointment) return;

  appointment.isNew = false;
}

function getAppointmentById(id) {
  return adminAppointments.find(
    apt => String(apt.id) === String(id)
  );
}

function updateAppointmentInState(id, updates, animateFilterExit = false) {
  const appointmentId = String(id);
  const existingAppointment = getAppointmentById(appointmentId);

  if (!existingAppointment) return;

  const updatedAppointment = {
    ...existingAppointment,
    ...updates
  };

  adminAppointments = adminAppointments.map(apt =>
    String(apt.id) === appointmentId
      ? updatedAppointment
      : apt
  );

  // Keep an existing transition running if a socket update and API response
  // report the same status change.
  if (appointmentTransitionTimers.has(appointmentId)) return;

  const shouldAnimateExit =
    animateFilterExit &&
    matchesAppointmentFilter(existingAppointment, activeFilter) &&
    !matchesAppointmentFilter(updatedAppointment, activeFilter);

  if (!shouldAnimateExit) {
    renderAppointments();
    return;
  }

  const card = document.querySelector(
    `.appointment-card[data-appointment-id="${CSS.escape(appointmentId)}"]`
  );

  if (!card) {
    renderAppointments();
    return;
  }

  const status = getAppointmentStatus(updatedAppointment.status);

  // Update the card's status badge and actions before removing it.
  const statusElement = card.querySelector('.appointment-status-badge');
  const actionsElement = card.querySelector('.appointment-card-actions');

  if (statusElement) {
    statusElement.innerHTML = Utils.getStatusBadge(status);
  }

  if (actionsElement) {
    actionsElement.outerHTML = renderAppointmentActions(updatedAppointment, status);
  }

  card.className = `appointment-card ${getStatusClass(status)}`;

  // Keep the updated status visible before starting the exit animation.
  const timer = setTimeout(() => {
    if (!card.isConnected) {
      appointmentTransitionTimers.delete(appointmentId);
      renderAppointments();
      return;
    }

    // Set the current height so the browser can animate it down to zero.
    card.style.height = `${card.offsetHeight}px`;
    card.style.overflow = 'hidden';
    card.offsetHeight;

    card.classList.add('appointment-card-filter-exit');

    const exitTimer = setTimeout(() => {
      appointmentTransitionTimers.delete(appointmentId);
      renderAppointments();
    }, 300);

    appointmentTransitionTimers.set(appointmentId, exitTimer);
  }, 1200);

  appointmentTransitionTimers.set(appointmentId, timer);
}

function renderAppointmentActions(apt, status) {
  const id = escape(apt.id);
  const isProcessing = processingAppointmentActions.has(String(apt.id));

  let primaryAction = '';

  if (status === 'Pending') {
    primaryAction = `
      <button type="button" class="appointment-action-btn appointment-action-btn-approve"
        data-action="approve" data-id="${id}"
        ${isProcessing ? 'disabled' : ''}>
        Approve
      </button>
    `;
  } else if (status === 'Approved') {
    primaryAction = `
      <button type="button" class="appointment-action-btn appointment-action-btn-check-in"
        data-action="check-in" data-id="${id}"
        ${isProcessing ? 'disabled' : ''}>
        Check In
      </button>
    `;
  }

  let menuActions = '';

  if (status === 'Pending') {
    menuActions = `
      <button type="button" data-action="reject" data-id="${id}">
        Reject Appointment
      </button>
      <button type="button" data-action="reschedule" data-id="${id}">
        Reschedule
      </button>
    `;
  } else if (status === 'Approved') {
    menuActions = `
      <button type="button" data-action="refer" data-id="${id}">
        Issue Referral
      </button>
      <button type="button" data-action="reschedule" data-id="${id}">
        Reschedule
      </button>
    `;
  } else if (status === 'Checked In') {
    menuActions = `
      <a href="queue-management.html">
        View Queue
      </a>
    `;
  }

  menuActions += `
    <button type="button" data-action="details" data-id="${id}">
      View Details
    </button>
  `;

  return `
    <div class="appointment-card-actions">

      ${primaryAction}

      <details class="appointment-actions-menu">
        <summary aria-label="More appointment actions" title="More actions"></summary>
        <div class="appointment-actions-dropdown">
          ${menuActions}
        </div>
      </details>

    </div>
  `;
}

function renderAppointmentCard(apt) {
  const status = getAppointmentStatus(apt.status);
  const statusClass = getStatusClass(status);
  const id = escape(apt.id);

  const showNewBadge =
    (apt.isNew || apt.hasUnreadUpdate) &&
    !apt.hideNewBadge &&
    !['Checked In', 'Completed', 'Rejected', 'No Show'].includes(status);

  return `
    <article class="appointment-card ${statusClass}" data-appointment-id="${id}">

      <div class="appointment-card-main">

        <!-- STUDENT INFORMATION -->
        <div class="appointment-card-student">

          <div class="appointment-avatar">
            ${escape(getInitials(apt.studentName))}
          </div>

          <div class="appointment-student-info">
            <h4>${escape(apt.studentName || 'Unknown Student')}</h4>

            <span class="appointment-matric">
                <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                >
                    <rect x="2" y="5" width="20" height="14" rx="2"/>
                    <circle cx="8" cy="11" r="2"/>
                    <path d="M5 16c.6-1.4 1.8-2 3-2s2.4.6 3 2"/>
                    <path d="M14 10h5"/>
                    <path d="M14 14h3"/>
                </svg>

                <span>${escape(apt.matricNo || 'No matric number')}</span>
            </span>
        </div>

        </div>

        <!-- SERVICE AND APPOINTMENT INFORMATION -->
        <div class="appointment-card-info">

          <div class="appointment-info-item">
            <span>Service</span>
            <strong>${escape(apt.serviceName || 'General Consultation')}</strong>
          </div>

          <div class="appointment-info-item">
            <span>Assigned Doctor</span>
            <strong>${escape(apt.doctorName || 'Medical Officer')}</strong>
          </div>

          <div class="appointment-info-item">
            <span>Time</span>
            <strong>${escape(apt.timeSlot || '--')}</strong>
          </div>

        </div>

        <!-- STATUS AND ACTIONS -->
        <div class="appointment-card-right">

          <div class="appointment-card-status">
            ${apt.queueNumber ? `
              <span class="appointment-queue-ticket">
                Q-${String(apt.queueNumber).padStart(3, '0')}
              </span>
            ` : ''}

            ${showNewBadge ? `
              <span class="appointment-new-badge">New</span>
            ` : ''}

            <span class="appointment-status-badge">
              ${Utils.getStatusBadge(status)}
            </span>
          </div>

          ${renderAppointmentActions(apt, status)}

        </div>

      </div>

      <!-- SYMPTOMS -->
      ${apt.reason?.trim() ? `
        <div
          class="appointment-card-notes"
          aria-label="Symptoms / Notes: ${escape(apt.reason)}"
        >
          <strong>Symptoms / Notes:</strong>
          <span
            class="notes-text"
            title="${escape(apt.reason)}"
          >${escape(truncateAtWord(apt.reason, 80))}</span>
        </div>
      ` : ''}

    </article>
  `;
}

// Socket Listners
function initializeSocketListeners() {
  let hasConnectedBefore = socket.connected;

  appointmentSocketHandlers.created = ({ appointment, user } = {}) => {
    if (!isAppointmentsActive) return;
    if (!appointment?.publicId) return;

    const existingAppointment = adminAppointments.some(
      apt => String(apt.id) === String(appointment.publicId)
    );

    if (existingAppointment) return;

    const [hours, minutes] = String(appointment.startTime || '')
      .split(':')
      .map(Number);

    const timeSlot = Number.isFinite(hours) && Number.isFinite(minutes)
      ? `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours >= 12 ? 'PM' : 'AM'}`
      : '--';

    const newAppointment = {
      id: appointment.publicId,
      publicId: appointment.publicId,

      studentName: user?.name || 'Unknown Student',
      matricNo: user?.matricNumber || '',
      phone: user?.phone || '',

      serviceName: appointment.service,
      doctorName: appointment.doctor,

      appointmentDate: appointment.date,
      timeSlot,

      queueNumber: null,
      reason: appointment.reason || '',

      status: 'Pending',

      isNew: true,
      hasUnreadUpdate: false,

      serviceId: null,
      doctorId: null,

      location: appointment.location
    };

    adminAppointments.unshift(newAppointment);

    renderAppointments();

    Toast.info('A new appointment has been booked.');
  };

  appointmentSocketHandlers.updated = ({ appointment } = {}) => {
    if (!isAppointmentsActive) return;
    if (!appointment?.publicId) return;

    const appointmentId = String(appointment.publicId);

    const statusMap = {
      pending: 'Pending',
      pending_approval: 'Pending',
      approved: 'Approved',
      checked_in: 'Checked In',
      in_consultation: 'Checked In',
      completed: 'Completed',
      rejected: 'Rejected',
      cancelled: 'Cancelled',
      canceled: 'Cancelled',
      no_show: 'No Show'
    };

    const updatedStatus =
      statusMap[getAppointmentStatusKey(appointment.status)];

    if (!updatedStatus) return;

    const existingAppointment = getAppointmentById(appointmentId);

    if (!existingAppointment) {
      if (
        updatedStatus === 'Cancelled' &&
        String(appointment.cancellationSource || '').toLowerCase() === 'student'
      ) {
        pendingCancellationUpdateIds.add(appointmentId);
      }

      ensureAppointmentVisibleInActiveFilter({
        ...appointment,
        status: updatedStatus
      });

      loadAppointments();
      return;
    }

    const isStudentCancellation =
      updatedStatus === 'Cancelled' &&
      String(appointment.cancellationSource || '').toLowerCase() === 'student';

    if (isStudentCancellation) {
      pendingCancellationUpdateIds.add(appointmentId);
    }

    const cancellationTimestamp = isStudentCancellation
      ? appointment.cancelledAt ||
        appointment.updatedAt ||
        new Date().toISOString()
      : existingAppointment.cancelledAt;

    const updatedAppointment = {
      ...existingAppointment,
      ...appointment,
      status: updatedStatus,

      hideNewBadge:
        updatedStatus === 'No Show' ||
        (
          updatedStatus === 'Cancelled' &&
          String(appointment.cancellationSource || '').toLowerCase() === 'admin'
        ),

      rejectionReason:
        appointment.rejectionReason ?? existingAppointment.rejectionReason,

      cancellationReason:
        appointment.cancellationReason ?? existingAppointment.cancellationReason,

      cancellationSource: appointment.cancellationSource,

      cancelledAt: cancellationTimestamp,

      hasUnreadUpdate: isStudentCancellation
        ? true
        : existingAppointment.hasUnreadUpdate
    };

    const shouldAnimateFilterExit =
      matchesAppointmentFilter(existingAppointment, activeFilter) &&
      !matchesAppointmentFilter(updatedAppointment, activeFilter);

    updateAppointmentInState(appointmentId, {
      ...updatedAppointment
    }, shouldAnimateFilterExit);

    if (isStudentCancellation) {
      Toast.info('A student has cancelled an appointment.');
    }
  };

  appointmentSocketHandlers.connect = () => {
    if (!isAppointmentsActive) return;

    if (hasConnectedBefore) {
      console.log('[Socket] Reconnected. Refreshing appointments...');
      loadAppointments();
    }

    hasConnectedBefore = true;
  };

  socket.on('appointment:created', appointmentSocketHandlers.created);
  socket.on('appointment:updated', appointmentSocketHandlers.updated);
  socket.on('connect', appointmentSocketHandlers.connect);
}

async function loadAppointments() {
  const container = document.getElementById('admin-appointments-list');
  if (!container) return;

  const currentSession = appointmentsSession;

  container.innerHTML = `
    <div style="text-align: center; padding: var(--space-8);">
      <div class="spinner" style="margin: 0 auto var(--space-2);"></div>
      <p class="text-xs text-muted">Loading clinic appointments...</p>
    </div>
  `;

  try {
    const appointments = await AppointmentService.getAllAppointments();

    if (!isAppointmentsActive || currentSession !== appointmentsSession) return;

    if (!Array.isArray(appointments)) {
      container.innerHTML = `
        <div class="empty-state" style="padding: var(--space-8);">
          <h4 class="empty-state-title">Unable to Load Appointments</h4>
          <p class="empty-state-desc">Please try again shortly.</p>
        </div>
      `;
      return;
    }

    // Preserve NEW markers for appointments already in New Bookings.
    const newAppointmentIds = new Set(
      adminAppointments
        .filter(apt => apt.isNew)
        .map(apt => String(apt.id))
    );

    // Preserve cancellation updates and their timestamps.
    const unreadUpdateIds = new Set([
      ...adminAppointments
        .filter(apt => apt.hasUnreadUpdate)
        .map(apt => String(apt.id)),
      ...pendingCancellationUpdateIds
    ]);

    const previousAppointments = new Map(
      adminAppointments.map(apt => [
        String(apt.id),
        apt
      ])
    );

    adminAppointments = appointments.map(apt => {
      const appointmentId = String(apt.id);
      const previousAppointment = previousAppointments.get(appointmentId);

      const appointmentStatus = getAppointmentStatus(apt.status);

      const isCancelled = appointmentStatus === 'Cancelled';

      const isStudentCancellation =
        String(apt.cancellationSource || '').toLowerCase() === 'student';

      const isAdminCancellation =
        isCancelled &&
        String(apt.cancellationSource || '').toLowerCase() === 'admin';

      const isNoShow = appointmentStatus === 'No Show';

      const hasUnreadUpdate =
        isCancelled &&
        (
          unreadUpdateIds.has(appointmentId) ||
          isStudentCancellation
        );

      return {
        ...apt,

        // Preserve the original NEW marker, including on cancellation updates.
        isNew: newAppointmentIds.has(appointmentId),

        // Hide the individual NEW badge for admin queue cancellations and no-shows.
        hideNewBadge:
          isAdminCancellation ||
          isNoShow ||
          previousAppointment?.hideNewBadge === true,

        hasUnreadUpdate,

        cancelledAt: hasUnreadUpdate
          ? apt.cancelledAt ||
            apt.updatedAt ||
            previousAppointment?.cancelledAt ||
            new Date().toISOString()
          : apt.cancelledAt
      };
    });

    pendingCancellationUpdateIds.clear();

    renderAppointments();
  } catch (error) {
    if (!isAppointmentsActive || currentSession !== appointmentsSession) return;

    console.error('[Appointments] Failed to load appointments:', error);

    container.innerHTML = `
      <div class="empty-state" style="padding: var(--space-8);">
        <h4 class="empty-state-title">Unable to Load Appointments</h4>
        <p class="empty-state-desc">Please try again shortly.</p>
      </div>
    `;
  }
}

function truncateAtWord(text, maxLength) {
    if (!text || text.length <= maxLength) return text;

    const truncated = text.slice(0, maxLength);
    const lastSpace = truncated.lastIndexOf(' ');

    return `${truncated.slice(0, lastSpace > 0 ? lastSpace : maxLength).replace(/[,;:.!?]+$/, '')}...`;
}

function renderAppointments() {
  if (!isAppointmentsActive) return;

  const container = document.getElementById('admin-appointments-list');
  if (!container) return;

  const appointments = adminAppointments;

  // Update status counts using all appointments.
  const counts = {
    all: appointments.length,
    pending: 0,
    approved: 0,
    checkedIn: 0,
    completed: 0,
    noShow: 0
  };

  appointments.forEach(apt => {
    const status = getAppointmentStatus(apt.status);

    if (status === 'Pending') counts.pending++;
    if (status === 'Approved') counts.approved++;
    if (status === 'Checked In') counts.checkedIn++;
    if (status === 'Completed') counts.completed++;
    if (status === 'No Show') counts.noShow++;
  });

  const countElements = {
    'count-all': counts.all,
    'count-pending': counts.pending,
    'count-approved': counts.approved,
    'count-checked-in': counts.checkedIn,
    'count-completed': counts.completed,
    'count-no-show': counts.noShow
  };

  Object.entries(countElements).forEach(([id, count]) => {
    const element = document.getElementById(id);
    if (element) element.textContent = count;
  });

  // Apply status and search filters.
  const filtered = appointments.filter(apt => {
    if (!matchesAppointmentFilter(apt, activeFilter)) return false;

    if (searchDateFilter) {
      // Replace appointmentDate with your actual appointment date property.
      const appointmentDate = new Date(apt.appointmentDate)
        .toISOString()
        .split('T')[0];

      if (appointmentDate !== searchDateFilter) return false;
    }

    if (searchQuery) {
      const nameMatch = (apt.studentName || '').toLowerCase().includes(searchQuery);
      const matricMatch = (apt.matricNo || '').toLowerCase().includes(searchQuery);
      const serviceMatch = (apt.serviceName || '').toLowerCase().includes(searchQuery);

      if (!nameMatch && !matricMatch && !serviceMatch) {
        return false;
      }
    }

    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="padding: var(--space-8);">
        <h4 class="empty-state-title">No Appointments Match</h4>
        <p class="empty-state-desc">
          No records found matching the active filter and search terms.
        </p>
      </div>
    `;
    return;
  }

  // Separate student cancellation updates only.
  const appointmentUpdates = filtered.filter(apt =>
    apt.hasUnreadUpdate &&
    getAppointmentStatus(apt.status) === 'Cancelled' &&
    String(apt.cancellationSource || '').toLowerCase() === 'student'
  );

  // Track update IDs to prevent the same appointment appearing twice.
  const appointmentUpdateIds = new Set(
    appointmentUpdates.map(apt => String(apt.id))
  );

  // Keep new bookings out of Appointment Updates.
  // The original isNew flag remains intact for the New badge.
  const newAppointments = filtered.filter(apt =>
    apt.isNew &&
    !appointmentUpdateIds.has(String(apt.id))
  );

  // Keep updates and new bookings out of the normal date groups.
  const excludedAppointmentIds = new Set([
    ...appointmentUpdateIds,
    ...newAppointments.map(apt => String(apt.id))
  ]);

  const regularAppointments = filtered.filter(apt =>
    !excludedAppointmentIds.has(String(apt.id))
  );

  const today = Utils.getTodayDateString();

  // Sort appointments by their scheduled time.
  const sortByTime = (items) => {
    items.sort((a, b) =>
      getAppointmentTimeValue(a.timeSlot) -
      getAppointmentTimeValue(b.timeSlot)
    );
  };

  // Group new bookings by their appointment date.
  const newAppointmentsByDate = new Map();

  newAppointments.forEach(apt => {
    const dateKey = getAppointmentDateKey(apt.appointmentDate) || 'unknown';

    if (!newAppointmentsByDate.has(dateKey)) {
      newAppointmentsByDate.set(dateKey, []);
    }

    newAppointmentsByDate.get(dateKey).push(apt);
  });

  // Group student cancellation updates by their scheduled appointment date.
  const appointmentUpdatesByDate = new Map();

  appointmentUpdates.forEach(apt => {
    const dateKey = getAppointmentDateKey(apt.appointmentDate) || 'unknown';

    if (!appointmentUpdatesByDate.has(dateKey)) {
      appointmentUpdatesByDate.set(dateKey, []);
    }

    appointmentUpdatesByDate.get(dateKey).push(apt);
  });

  // Sort appointments within each date by appointment time.
  newAppointmentsByDate.forEach(sortByTime);
  appointmentUpdatesByDate.forEach(sortByTime);

  // Combine dates from both sections and sort chronologically.
  const bookingUpdateDates = Array.from(new Set([
    ...newAppointmentsByDate.keys(),
    ...appointmentUpdatesByDate.keys()
  ])).sort((dateA, dateB) => {
    if (dateA === 'unknown') return 1;
    if (dateB === 'unknown') return -1;

    return dateA.localeCompare(dateB);
  });

  // Render New Bookings and Appointment Updates together by scheduled date.
  const bookingAndUpdateSections = bookingUpdateDates.map(date => {
    const newItems = newAppointmentsByDate.get(date) || [];
    const updateItems = appointmentUpdatesByDate.get(date) || [];

    const dateLabel = date === 'unknown'
      ? 'Date unavailable'
      : getAppointmentDateLabel(date);

    const newBookingsSection = newItems.length ? `
      <section class="appointment-period-group">

        <div class="appointment-date-heading">
          <h3>New Bookings · ${escape(dateLabel)}</h3>
          <span>
            ${newItems.length}
            ${newItems.length === 1 ? 'new appointment' : 'new appointments'}
          </span>
        </div>

        <div class="appointment-date-cards">
          ${newItems.map(renderAppointmentCard).join('')}
        </div>

      </section>
    ` : '';

    const updatesSection = updateItems.length ? `
      <section class="appointment-period-group appointment-updates-section">

        <div class="appointment-date-heading">
          <h3>Appointment Updates · ${escape(dateLabel)}</h3>
          <span>
            ${updateItems.length}
            ${updateItems.length === 1 ? 'appointment update' : 'appointment updates'}
          </span>
        </div>

        <div class="appointment-date-cards">
          ${updateItems.map(renderAppointmentCard).join('')}
        </div>

      </section>
    ` : '';

    return `
      ${newBookingsSection}
      ${updatesSection}
    `;
  }).join('');

  // Group regular appointments by today, upcoming, and past dates.
  const groups = {
    today: [],
    upcoming: new Map(),
    past: new Map()
  };

  regularAppointments.forEach(apt => {
    const dateKey = getAppointmentDateKey(apt.appointmentDate);

    if (!dateKey) return;

    if (dateKey === today) {
      groups.today.push(apt);
      return;
    }

    const targetGroup = dateKey > today
      ? groups.upcoming
      : groups.past;

    if (!targetGroup.has(dateKey)) {
      targetGroup.set(dateKey, []);
    }

    targetGroup.get(dateKey).push(apt);
  });

  // Sort regular appointments within each date by appointment time.
  sortByTime(groups.today);

  groups.upcoming.forEach(sortByTime);
  groups.past.forEach(sortByTime);

  // Render each regular date group.
  const renderDateGroups = (dateGroups, period) => {
    return Array.from(dateGroups.entries())
      .sort(([dateA], [dateB]) => {
        return period === 'upcoming'
          ? dateA.localeCompare(dateB)
          : dateB.localeCompare(dateA);
      })
      .map(([date, dateItems]) => `
        <section class="appointment-period-group">

          <div class="appointment-date-heading">
            <h3>${period === 'upcoming' ? 'Upcoming' : 'Past'} · ${escape(getAppointmentDateLabel(date))}</h3>
            <span>${dateItems.length} ${dateItems.length === 1 ? 'appointment' : 'appointments'}</span>
          </div>

          <div class="appointment-date-cards">
            ${dateItems.map(renderAppointmentCard).join('')}
          </div>

        </section>
      `).join('');
  };

  // Render today's appointments separately.
  const todaySection = groups.today.length ? `
    <section class="appointment-period-group">

      <div class="appointment-date-heading">
        <h3>Today · ${escape(Utils.formatDate(today))}</h3>
        <span>${groups.today.length} ${groups.today.length === 1 ? 'appointment' : 'appointments'}</span>
      </div>

      <div class="appointment-date-cards">
        ${groups.today.map(renderAppointmentCard).join('')}
      </div>

    </section>
  ` : '';

  // Render all sections in order.
  container.innerHTML = `
    ${bookingAndUpdateSections}
    ${todaySection}
    ${renderDateGroups(groups.upcoming, 'upcoming')}
    ${renderDateGroups(groups.past, 'past')}
  `;
}

// ---------------------------------------------------------------------------
// Clinical Action Handlers
// ---------------------------------------------------------------------------
window.adminApprove = async (id) => {
  const appointmentId = String(id);

  // Prevent duplicate approval requests.
  if (processingAppointmentActions.has(appointmentId)) return;

  processingAppointmentActions.add(appointmentId);
  renderAppointments();

  try {
    const res = await AppointmentService.approveAppointment(id);

    if (!res.success) {
      Toast.error(res.message || 'Unable to approve appointment.');
      return;
    }

    const updatedAppointment = {
      ...getAppointmentById(id),
      status: 'Approved',
      approvedAt: new Date().toISOString()
    };

    ensureAppointmentVisibleInActiveFilter(updatedAppointment);

    updateAppointmentInState(id, {
      status: 'Approved',
      approvedAt: updatedAppointment.approvedAt
    }, true);

    Toast.success('Appointment approved. Patient is now eligible for on-site check-in.');

    AdminSidebar.render();
  } catch (error) {
    console.error('[Appointments] Approval failed:', error);
    Toast.error('Unable to approve appointment. Please try again.');
  } finally {
    processingAppointmentActions.delete(appointmentId);

    if (!appointmentTransitionTimers.has(appointmentId)) {
      renderAppointments();
    }
  }
};

window.adminReject = (id) => {
  Modal.confirm({
    title: 'Reject Appointment Request',
    message: '<label class="form-label" for="rejection-reason">Reason for rejection</label><textarea id="rejection-reason" class="form-control" rows="3" placeholder="Explain why this request cannot be approved"></textarea>',
    confirmText: 'Confirm Rejection',
    confirmClass: 'btn-danger',
    onConfirm: async () => {
      const reason = document.getElementById('rejection-reason').value.trim();

      if (!reason) {
        Toast.warning('Please enter a reason.');
        return false;
      }

      const result = await AppointmentService.rejectAppointment(id, reason);

      if (!result.success) {
        Toast.warning(result.message);
        return false;
      }

      const updatedAppointment = {
        ...getAppointmentById(id),
        status: 'Rejected'
      };

      ensureAppointmentVisibleInActiveFilter(updatedAppointment);

      updateAppointmentInState(id, {
        status: 'Rejected',
        rejectionReason: reason,
        rejectedAt: new Date().toISOString()
      }, true);

      Toast.warning('Appointment rejected.');

      AdminSidebar.render();
    }
  });
};

window.adminCheckIn = async (id) => {
  const appointmentId = String(id);

  // Prevent duplicate check-in requests.
  if (processingAppointmentActions.has(appointmentId)) return;

  processingAppointmentActions.add(appointmentId);
  renderAppointments();

  try {
    const res = await AppointmentService.checkInPatient(id);

    if (!res.success) {
      Toast.error(res.message || 'Unable to check in patient.');
      return;
    }

    const updatedAppointment = {
      ...getAppointmentById(id),
      status: 'Checked In'
    };

    ensureAppointmentVisibleInActiveFilter(updatedAppointment);

    updateAppointmentInState(id, {
      status: 'Checked In',
      queueNumber: res.queueNumber,
      checkedInAt: new Date().toISOString()
    }, true);

    Toast.success(`Queue ticket Q-${String(res.queueNumber).padStart(3, '0')} has been issued to ${res.queueItem.patientName}.`);    
    AdminSidebar.render();
  } catch (error) {
    console.error('[Appointments] Check-in failed:', error);
    Toast.error('Unable to check in patient. Please try again.');
  } finally {
    processingAppointmentActions.delete(appointmentId);

    if (!appointmentTransitionTimers.has(appointmentId)) {
      renderAppointments();
    }
  }
};

window.adminReschedule = async (id, currentDate, currentTime) => {
  const apt = getAppointmentById(id);

  if (!apt) return;

  Modal.confirm({
    title: 'Reschedule Appointment Slot',
    message: `
      <div style="display: flex; flex-direction: column; gap: 12px; text-align: left;">
        <p class="text-xs text-muted">Current Slot: ${Utils.formatDate(currentDate)} at ${currentTime}</p>
        <div class="form-group">
          <label class="form-label">New Consultation Date:</label>
          <input type="date" id="reschedule-date-input" class="form-control" min="${Utils.getTodayDateString()}" value="${currentDate}">
        </div>
        <div class="form-group">
          <label class="form-label">New Time Slot:</label>
          <select id="reschedule-time-input" class="form-control">

          </select>
        </div>
      </div>
    `,
    confirmText: 'Save New Schedule',
    confirmClass: 'btn-teal',
    onConfirm: async () => {
      const newDate = document.getElementById('reschedule-date-input').value;
      const newTime = document.getElementById('reschedule-time-input').value;

      if (!newDate || !newTime) {
        Toast.warning('Please select a valid date and time slot.');
        return false;
      }

      const result = await AppointmentService.rescheduleAppointment(id, newDate, newTime);

      if (!result.success) {
        Toast.warning(result.message);
        return false;
      }

      updateAppointmentInState(id, {
        appointmentDate: newDate,
        timeSlot: newTime,
        status: 'Pending',
        rescheduledAt: new Date().toISOString()
      });

      ensureAppointmentVisibleInActiveFilter(getAppointmentById(id));

      Toast.success(`Appointment successfully rescheduled to ${Utils.formatDate(newDate)} at ${newTime}`);
    }
  });

  const dateInput = document.getElementById('reschedule-date-input');
  const select = document.getElementById('reschedule-time-input');

  const refresh = () => {
    const slots = availableSlots(apt.serviceId, apt.doctorId, dateInput.value, id);

    select.replaceChildren(
      ...(slots.length
        ? slots.map(s => new Option(s.time, s.time))
        : [new Option('No available times', '')]
      )
    );
  };

  dateInput.onchange = refresh;
  refresh();
};

window.adminIssueReferral = (id) => {
  const apt = getAppointmentById(id);
  const studentName = apt?.studentName || 'Patient';

  if (!apt) return;

  Modal.confirm({
    title: `Issue Clinical Referral - ${studentName}`,
    message: `
      <div style="display: flex; flex-direction: column; gap: 12px; text-align: left;">
        <p class="text-xs text-secondary">Refer patient to specialist hospital units or external university teaching hospital (OAUTHC):</p>
        <div class="form-group">
          <label class="form-label">Referral Unit / Department:</label>
          <select id="referral-dept-select" class="form-control">
            <option value="Diagnostic Laboratory">Diagnostic Laboratory (Blood/Urine/Genotype)</option>
            <option value="Dental Clinic">Dental Surgery Suite</option>
            <option value="Optometry & Eye Clinic">Optometry & Eye Clinic</option>
            <option value="Mental Health & Counselling">Mental Health & Counselling</option>
            <option value="OAUTHC Teaching Hospital">OAUTHC Teaching Hospital (Tertiary Referral)</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">Clinical Justification / Referral Notes:</label>
          <textarea id="referral-notes" class="form-control" rows="2" placeholder="State reason for referral..."></textarea>
        </div>
      </div>
    `,
    confirmText: 'Issue Referral Document',
    confirmClass: 'btn-navy',
    onConfirm: () => {
      const dept = document.getElementById('referral-dept-select').value;
      const notes = document.getElementById('referral-notes').value.trim();

      if (!notes) {
        Toast.warning('Enter the referral notes.');
        return false;
      }

      const referral = {
        department: dept,
        notes,
        issuedAt: new Date().toISOString()
      };

      const appointments = Storage.get(APP_CONFIG.STORAGE_KEYS.APPOINTMENTS, []);

      Storage.set(
        APP_CONFIG.STORAGE_KEYS.APPOINTMENTS,
        appointments.map(a =>
          String(a.id) === String(id)
            ? { ...a, referral }
            : a
        )
      );

      updateAppointmentInState(id, { referral });

      Toast.success(`Referral to ${dept} issued for ${studentName}.`);
    }
  });
};

window.adminViewDetails = (id) => {
  const apt = getAppointmentById(id);

  if (!apt) return;

  window.currentAdminAppointment = apt;

  Modal.confirm({
    title: `Medical Record - ${Utils.escapeHtml(apt.matricNo || 'N/A')}`,
    message: `
      <div style="display: flex; flex-direction: column; gap: 10px; text-align: left;">
        <div style="display: flex; justify-content: space-between;">
          <span class="text-xs text-muted">Status:</span>
          <div>${Utils.getStatusBadge(getAppointmentStatus(apt.status))}</div>
        </div>

        <div>
          <span class="text-xs text-muted">Patient:</span>
          <div class="text-sm text-bold text-navy">
            ${Utils.escapeHtml(apt.studentName || 'Unknown Student')}
            (${Utils.escapeHtml(apt.matricNo || 'N/A')})
          </div>
        </div>

        <div>
          <span class="text-xs text-muted">Phone:</span>
          <div class="text-xs">
            ${Utils.escapeHtml(apt.phone || 'N/A')}
          </div>
        </div>

        <div>
          <span class="text-xs text-muted">Service & Assigned Doctor:</span>
          <div class="text-xs text-secondary">
            ${Utils.escapeHtml(apt.serviceName || 'General Consultation')}
            &bull;
            ${Utils.escapeHtml(apt.doctorName || 'Any')}
          </div>
        </div>

        <div>
          <span class="text-xs text-muted">Symptoms / Triage Notes:</span>
          <div class="text-xs text-navy" style="background: #F8FAFC; padding: 8px; border-radius: 6px; margin-top: 4px;">
            ${Utils.escapeHtml(apt.reason || 'No symptoms provided')}
          </div>
        </div>

        ${getAppointmentStatus(apt.status) === 'Rejected' && apt.rejectionReason ? `
          <div>
            <span class="text-xs text-muted">Rejection Reason:</span>
            <div class="text-xs text-danger" style="background: #FEF2F2; padding: 8px; border-radius: 6px; margin-top: 4px;">
              ${Utils.escapeHtml(apt.rejectionReason)}
            </div>
          </div>
        ` : ''}

        ${getAppointmentStatus(apt.status) === 'Cancelled' && apt.cancellationReason ? `
          <div>
            <span class="text-xs text-muted">Cancellation Reason:</span>
            <div class="text-xs" style="background: #FFFBEB; color: #B45309; padding: 8px; border-radius: 6px; margin-top: 4px;">
              ${Utils.escapeHtml(apt.cancellationReason)}
            </div>
          </div>
        ` : ''}

        ${apt.queueNumber ? `
          <div style="background: var(--color-mint); padding: 8px; border-radius: 6px; text-align: center;">
            <span class="text-xs text-teal">Queue Ticket:</span>
            <div style="font-size: 20px; font-weight: 800; color: var(--color-teal);">
              Q-${String(apt.queueNumber).padStart(3, '0')}
            </div>
          </div>
        ` : ''}

      </div>
    `,
    confirmText: 'Done',
    confirmClass: 'btn-teal',
    cancelText: 'Close'
  });
};

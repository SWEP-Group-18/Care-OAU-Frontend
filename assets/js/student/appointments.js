import { Storage } from '../core/storage.js';
import { Navigation } from '../core/navigation.js';
/**
 * Care-OAU - Student Appointments Page Logic
 * Manages appointments list, status filtering, cancellations, and queue navigation.
 */

import { AppointmentService } from '../services/appointment-service.js';
import { StudentSidebar } from '../components/student-sidebar.js';
import { Header } from '../components/header.js';
import { Modal } from '../components/modal.js';
import { Toast } from '../components/toast.js';
import { Utils } from '../core/utils.js';
import { APP_CONFIG } from '../core/config.js';
import { SyncManager } from '../core/sync-manager.js';
import { socket } from '../core/socket.js';

let activeFilter = 'all';
const recentlyUpdatedAppointments = new Set();
let appointmentToScrollIntoView = null;

function getAppointmentIdentity(appointment) {
    return appointment.publicId || appointment.id;
}

function getAppointmentCreatedTimestamp(appointment) {
    return appointment.createdAt
        ? new Date(appointment.createdAt).getTime() || 0
        : 0;
}

function getAppointmentStatusKey(status) {
    return String(status || '')
        .toLowerCase()
        .replace(/\s+/g, '_');
}

function getAppointmentStatusClass(status) {
    const statusKey = getAppointmentStatusKey(status);

    const allowedStatuses = [
        'pending',
        'approved',
        'rejected',
        'cancelled',
        'checked_in',
        'in_consultation',
        'completed',
        'no_show'
    ];

    return allowedStatuses.includes(statusKey)
        ? `appointment-status-${statusKey}`
        : 'appointment-status-default';
}

function handleAppointmentUpdated(data) {
    const appointment = data?.appointment;

    if (!appointment) return;

    const appointmentId = getAppointmentIdentity(appointment);
    const status = getAppointmentStatusKey(appointment.status);

    const cancellationSource = String(
        appointment.cancellationSource || data.cancellationSource || ''
    ).toLowerCase();

    const isStudentCancellation =
        status === 'cancelled' &&
        cancellationSource === 'student';

    if (appointmentId) {

        if (!isStudentCancellation) {
            // If the appointment no longer belongs to the selected filter,
            // switch to All so the student can find the updated appointment.
            if (!matchesAppointmentFilter(appointment, activeFilter)) {
                activeFilter = 'all';
                updateActiveStatusTab();
            }

            appointmentToScrollIntoView = String(appointmentId);
        }
    }

    switch (status) {
        case 'approved':
            Toast.success('Your appointment has been approved!');
            break;

        case 'rejected':
            Toast.info('Unfortunately, your appointment has been rejected. Please review the rejection reason.');
            break;

        case 'cancelled':
            Toast.info('Your appointment has been cancelled.');
            break;

        case 'checked_in': {
            const queueNumber = appointment.queue?.queueNumber || appointment.queueNumber;

            const queueTicket = queueNumber
                ? `Q-${String(queueNumber).padStart(3, '0')}`
                : null;

            Toast.success(
                queueTicket
                    ? `Your appointment has been checked in! Your queue ticket is ${queueTicket}. Please wait for your turn.`
                    : 'Your appointment has been checked in successfully!'
            );
            break;
        }

        case 'completed':
            Toast.success('Your appointment has been completed!');
            break;

        case 'no_show':
            Toast.warning('You have been marked as No Show for this appointment.');
            break;
    }

    loadAppointments();
}

export function initializeMyAppointments() {
    if (!Navigation.requireAuth('student')) return;

    // Restore requested page state from URL.
    const params = new URLSearchParams(window.location.search);
    const requestedTab = params.get('tab');
    const appointmentId = params.get('appointmentId');

    if (requestedTab === 'history') {
        activeFilter = 'history';
    }

    if (appointmentId) {
        appointmentToScrollIntoView = appointmentId;
    }

    initStatusTabs();

    socket.off('appointment:updated', handleAppointmentUpdated);
    socket.on('appointment:updated', handleAppointmentUpdated);

    window.removeEventListener('storage', handleAppointmentsStorage);
    window.addEventListener('storage', handleAppointmentsStorage);

    loadAppointments();
}

export function destroyMyAppointments() {
    window.removeEventListener('storage', handleAppointmentsStorage);
}

function handleAppointmentsStorage(event) {
    if (event.key?.startsWith('care_oau_')) {
        loadAppointments();
    }
}

function initStatusTabs() {
    const container = document.getElementById('appointment-status-tabs');
    const tabs = container.querySelectorAll('.tab-filter-btn');

    container.classList.add('filters-restoring');

    tabs.forEach(tab => {
        tab.classList.toggle('active', tab.dataset.filter === activeFilter);

        tab.addEventListener('click', () => {
            const filter = tab.dataset.filter;

            if (activeFilter === filter) return;

            activeFilter = filter;

            tabs.forEach(item => {
                item.classList.toggle('active', item.dataset.filter === activeFilter);
            });

            loadAppointments();
        });
    });

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            container.classList.remove('filters-restoring');
        });
    });
}

function truncateAtWord(text, maxLength) {
    if (!text || text.length <= maxLength) return text;

    const truncated = text.slice(0, maxLength);
    const lastSpace = truncated.lastIndexOf(' ');

    const result = truncated.slice(
        0,
        lastSpace > 0 ? lastSpace : maxLength
    );

    return `${result.replace(/[,;:.!?]+$/, '')}...`;
}

function isUpcomingAppointment(appointment) {
    const rawDate = appointment.appointmentDate || appointment.date;
    if (!rawDate) return false;

    const date = String(rawDate).slice(0, 10);
    const scheduledAt = new Date(`${date}T00:00:00`);

    if (Number.isNaN(scheduledAt.getTime())) return false;

    const rawTime = String(appointment.timeSlot || appointment.startTime || '').trim();
    const timeMatch = rawTime.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);

    if (timeMatch) {
        let hours = Number(timeMatch[1]);
        const minutes = Number(timeMatch[2]);
        const period = timeMatch[3]?.toUpperCase();

        if (period === 'PM' && hours !== 12) hours += 12;
        if (period === 'AM' && hours === 12) hours = 0;

        scheduledAt.setHours(hours, minutes, 0, 0);
    }

    return scheduledAt.getTime() >= Date.now();
}

function matchesAppointmentFilter(appointment, filter) {
    const status = getAppointmentStatusKey(appointment.status);

    switch (filter) {
        case 'upcoming':
            return ['pending', 'pending_approval', 'approved'].includes(status) &&
                isUpcomingAppointment(appointment);

        case 'pending':
            return ['pending', 'pending_approval'].includes(status);

        case 'approved':
            return status === 'approved';

        case 'in_progress':
            return ['checked_in', 'in_consultation'].includes(status);

        case 'history':
            return ['completed', 'rejected', 'cancelled', 'no_show'].includes(status);

        case 'all':
        default:
            return true;
    }
}

function updateActiveStatusTab() {
    const container = document.getElementById('appointment-status-tabs');

    if (!container) return;

    container.querySelectorAll('.tab-filter-btn').forEach(tab => {
        tab.classList.toggle('active', tab.dataset.filter === activeFilter);
    });
}

async function loadAppointments() {
  const tbody = document.getElementById('appointments-tbody');
  if (!tbody) return;

  try {
    const user = Storage.get(APP_CONFIG.STORAGE_KEYS.AUTH_USER);
    const appointments = await AppointmentService.getStudentAppointments(user?.id);

    appointments.sort((a, b) =>
      getAppointmentCreatedTimestamp(b) - getAppointmentCreatedTimestamp(a)
    );

    // Ensure the requested appointment is visible under the active filter.
    if (appointmentToScrollIntoView) {
        const requestedAppointment = appointments.find(
            apt =>
                String(apt.publicId) === String(appointmentToScrollIntoView) ||
                String(apt.id) === String(appointmentToScrollIntoView)
        );

        if (requestedAppointment && !matchesAppointmentFilter(requestedAppointment, activeFilter)) {
            activeFilter = 'all';
            updateActiveStatusTab();
        }
    }

    const filtered = appointments.filter(apt => {
      switch (activeFilter) {
        case 'upcoming':
          return ['Pending', 'Pending Approval', 'Approved'].includes(apt.status) &&
              isUpcomingAppointment(apt);

        case 'pending':
            return ['Pending', 'Pending Approval'].includes(apt.status);

        case 'approved':
            return apt.status === 'Approved';

        case 'in_progress':
            return ['Checked In', 'In Consultation'].includes(apt.status);

        case 'history':
            return ['Completed', 'Rejected', 'Cancelled', 'No Show'].includes(apt.status);

        case 'all':
        default:
            return true;
      }
    });

    if (!filtered.length) {
      const hasHistory = appointments.some(a => ['Completed', 'Cancelled', 'Rejected', 'No Show'].includes(a.status));

      if (activeFilter === 'upcoming') {
        tbody.innerHTML = `
          <div class="quiet-card">
            <h3>No upcoming appointments</h3>
            <p>You have no pending or scheduled appointments right now.</p>
            <div style="display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; margin-top: 14px;">
              <a href="book-appointment.html" class="btn btn-teal">Book Appointment</a>
              ${hasHistory ? '<button type="button" class="btn btn-outline-navy" onclick="document.querySelector(\'[data-filter=\\\'history\\\']\').click()">View History</button>' : ''}
            </div>
          </div>
        `;
      } else if (activeFilter === 'history') {
        tbody.innerHTML = `
          <div class="quiet-card">
            <h3>No past appointment history</h3>
            <p>Completed, cancelled, or past consultation records will appear here.</p>
            <a href="book-appointment.html" class="btn btn-teal">Book Appointment</a>
          </div>
        `;
      } else {
        tbody.innerHTML = `
          <div class="quiet-card">
            <h3>No appointments here yet</h3>
            <p>Your visits will appear here once you book an appointment.</p>
            <a href="book-appointment.html" class="btn btn-teal">Book Appointment</a>
          </div>
        `;
      }

      appointmentToScrollIntoView = null;
      return;
    }

    tbody.innerHTML = filtered.map(apt => {
      const rawDate = apt.appointmentDate || apt.date;
      const date = rawDate ? new Date(rawDate.includes('T') ? rawDate : rawDate + 'T12:00:00') : new Date();
      const isPendingStatus = apt.status === 'Pending' || apt.status === 'Pending Approval';
      const canCancel = isPendingStatus || apt.status === 'Approved';
      const displayId = apt.referenceNo || apt.publicId || apt.id;
      const hasBeenUpdated = recentlyUpdatedAppointments.has(
          getAppointmentIdentity(apt)
      );

      return `<article
          class="appointment-list-card ${hasBeenUpdated ? 'appointment-recently-updated' : ''}"
          data-appointment-id="${Utils.escapeHtml(String(getAppointmentIdentity(apt)))}"
      >
      <div class="appointment-list-top" style: "position: relative;">
        <div>
            <div class="appointment-status-group">
                ${Utils.getStatusBadge(apt.status)}
                ${apt.queueNumber ? `
                    <span class="appointment-queue-ticket">
                        Q-${String(apt.queueNumber).padStart(3, '0')}
                    </span>
                ` : ''}
                ${hasBeenUpdated ? `
                    <span class="appointment-new-badge">New</span>
                ` : ''}
            </div>
              <h2>${Utils.escapeHtml(apt.serviceName || 'General Medical Consultation')}</h2>
              <p>Booking reference  -  ${Utils.escapeHtml(displayId)}</p>
        </div>
        <div class="large-date"><strong>${date.getDate()}</strong><span>${date.toLocaleDateString('en-GB',{month:'short',year:'numeric'})}<br>${date.toLocaleDateString('en-GB',{weekday:'long'})}</span></div></div>
        <div class="appointment-info-grid">
          <div>
              <span>Scheduled time</span>
              <strong>${Utils.escapeHtml(apt.timeSlot || '08:00 AM')}</strong>
          </div>

          <div>
              <span>Doctor</span>
              <strong>${Utils.escapeHtml(apt.doctorName || 'Assigned Physician')}</strong>
          </div>

          <div>
              <span>Location</span>
              <strong>${Utils.escapeHtml(apt.location || 'Care-OAU Health Centre')}</strong>
          </div>

          ${apt.referralCode ? `
              <div class="appointment-referral-item">
                  <span aria-hidden="true">&nbsp;</span>
                  <span class="appointment-referral-icon" title="Referral provided" aria-label="Referral provided">
                      <svg
                          viewBox="0 0 24 24"
                          width="18"
                          height="18"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          aria-hidden="true"
                      >
                          <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7zM14 2v4a2 2 0 0 0 2 2h4M8 13h8M8 17h5"/>
                      </svg>
                  </span>
              </div>
          ` : ''}
      </div>
        
        
        ${apt.reason?.trim() ? `
          <div
            class="appointment-notes"
            aria-label="Symptoms / Notes: ${Utils.escapeHtml(apt.reason)}"
          >
              <p>
                  <strong>Symptoms / Notes:</strong>
                  <span
                      class="notes-text"
                      title="${Utils.escapeHtml(apt.reason)}"
                  >${Utils.escapeHtml(truncateAtWord(apt.reason, 50))}</span>
              </p>
          </div>
        ` : ''}

        ${apt.status === 'Rejected' && apt.rejectionReason?.trim() ? `
          <div class="appointment-rejection-notice">
              <p>
                  <strong>Rejection Notice:</strong>
                  <span class="notice-text">${Utils.escapeHtml(truncateAtWord(apt.rejectionReason, 50))}</span>
              </p>
          </div>
        ` : ''}

        ${apt.status === 'Cancelled' && apt.cancellationReason?.trim() ? `
          <div class="appointment-cancellation-notice">
              <p>
                  <strong>Cancellation Notice:</strong>
                  <span class="notice-text">${Utils.escapeHtml(truncateAtWord(apt.cancellationReason, 50))}</span>
              </p>
          </div>
        ` : ''}

        <div class="appointment-list-actions">
            <button class="btn btn-outline-navy" onclick="viewAppointmentDetails('${apt.id}')">View details</button>

            ${apt.queueNumber && !['Completed', 'No Show'].includes(apt.status) ? '<a href="queue-tracking.html" class="btn btn-teal">Track Queue</a>' : ''}
            ${canCancel ? '<button class="btn btn-ghost text-danger" onclick="cancelAppointmentRequest(\'' + apt.id + '\')">Cancel appointment</button>' : ''}
        </div>
        </article>`;

    }).join('');

    // Scroll to the requested appointment after the cards have rendered.
    if (appointmentToScrollIntoView) {
        const targetId = String(appointmentToScrollIntoView);
        appointmentToScrollIntoView = null;

        const updatedCard = Array.from(
            tbody.querySelectorAll('.appointment-list-card')
        ).find(card =>
            card.dataset.appointmentId === targetId
        );

        if (updatedCard) {
            requestAnimationFrame(() => {
                updatedCard.scrollIntoView({
                    behavior: 'smooth',
                    block: 'center'
                });
            });
        }
    }

  } catch (err) {
    console.error('[Appointments] Error loading appointments:', err);
    tbody.innerHTML = '<div class="quiet-card"><h3>Unable to load appointments</h3><p>Please check your connection and try again.</p><button type="button" class="btn btn-outline-teal" onclick="location.reload()">Retry</button></div>';
  }
}

// Global cancellation handler
window.cancelAppointmentRequest = (appointmentId) => {
  Modal.confirm({
    title: 'Cancel Appointment Request?',
    message: `
      <div style="display: flex; flex-direction: column; gap: 10px; text-align: left;">
        <p class="text-xs text-secondary">
          Are you sure you want to cancel this appointment? This action cannot be reversed.
        </p>

        <div class="form-group">
          <label class="form-label" for="cancellation-reason">
              Reason for cancellation
          </label>
          <textarea
              id="cancellation-reason"
              class="form-control"
              rows="3"
              placeholder="Please explain why you want to cancel this appointment..."
          ></textarea>
        </div>
      </div>
    `,
    confirmText: 'Confirm Cancellation',
    confirmClass: 'btn-danger',
    onConfirm: async () => {
      const reasonInput = document.getElementById('cancellation-reason');
      const reason = reasonInput?.value.trim();

      if (!reason) {
        Toast.warning('Please enter a cancellation reason.');
        return false;
      }

      const res = await AppointmentService.cancelAppointment(
        appointmentId,
        reason
      );

      if (res && res.success === false) {
        Toast.error(res.message || 'Unable to cancel appointment.');
        return false;
      }

      Toast.success('Appointment cancelled successfully.');

      await loadAppointments();
    }
  });
};

// Global details modal
window.viewAppointmentDetails = async (appointmentId) => {
  const appointments = await AppointmentService.getStudentAppointments(Storage.get(APP_CONFIG.STORAGE_KEYS.AUTH_USER)?.id);
  const apt = appointments.find(a => a.id === appointmentId);
  if (!apt) return;

  Modal.confirm({
    title: `Appointment Details - ${apt.id}`,
    message: `
      <div style="display: flex; flex-direction: column; gap: 12px; text-align: left;">
        <div style="display: flex; justify-content: space-between; align-items: center;">
          <span class="text-xs text-muted">Current Status:</span>
          <div>${Utils.getStatusBadge(apt.status)}</div>
        </div>
        <div>
          <span class="text-xs text-muted">Medical Service:</span>
          <div class="text-sm text-bold text-navy">${apt.serviceName}</div>
        </div>
        <div>
          <span class="text-xs text-muted">Assigned Doctor:</span>
          <div class="text-sm text-bold text-navy">${apt.doctorName || 'Health Centre Medical Team'}</div>
        </div>
        <div>
          <span class="text-xs text-muted">Scheduled Date & Slot:</span>
          <div class="text-sm text-navy">${Utils.formatDate(apt.appointmentDate)} at ${apt.timeSlot}</div>
        </div>
        ${apt.referralCode ? `
          <div>
              <span class="text-xs text-muted">Clinical Referral Code:</span>
              <div class="text-xs text-navy" style="background: #F0F9FF; padding: 8px; border-radius: 6px; margin-top: 4px;">
                  ${Utils.escapeHtml(apt.referralCode)}
              </div>
          </div>
        ` : ''}
        <div>
          <span class="text-xs text-muted">Patient Reason / Symptoms:</span>
          <div class="text-xs text-secondary" style="background: #F8FAFC; padding: 8px 12px; border-radius: 6px; margin-top: 4px;">
            ${Utils.escapeHtml(apt.reason || 'No symptoms provided')}
          </div>
        </div>
        ${apt.queueNumber ? `
          <div style="background: var(--color-mint); padding: 8px 12px; border-radius: 6px; text-align: center;">
            <span class="text-xs text-teal">Assigned Queue Ticket:</span>
            <div style="font-size: 24px; font-weight: 800; color: var(--color-teal);">Q-${String(apt.queueNumber).padStart(3, '0')}</div>
          </div>
        ` : `
          <div class="text-xs text-muted" style="border-top: 1px solid var(--color-divider); padding-top: 8px;">
            <strong>Check-in Policy:</strong> Queue numbers are generated only after physical check-in at the Health Centre reception.
          </div>
        `}
      </div>
    `,
    confirmText: 'Close Details',
    confirmClass: 'btn-teal',
    cancelText: 'Dismiss'
  });
};

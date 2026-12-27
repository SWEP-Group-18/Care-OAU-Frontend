import { Utils } from '../core/utils.js';
import { availableSlots, localDate } from '../services/availability.js';
import { AppointmentService } from '../services/appointment-service.js';
import { Navigation } from '../core/navigation.js';
import { Modal } from '../components/modal.js';
import { Toast } from '../components/toast.js';
/**
 * OAU Health Care - Student Dashboard Logic (Figma Aligned)
 * Handles welcome banner, availability stats, upcoming appointment card, and queue state.
 */

import { Storage } from '../core/storage.js';
import { APP_CONFIG } from '../core/config.js';
import { StudentSidebar } from '../components/student-sidebar.js';
import { Header } from '../components/header.js';
import { DoctorService } from '../services/doctor-service.js';
import { INITIAL_APPOINTMENTS, INITIAL_SERVICES, INITIAL_QUEUE } from '../data/mock-data.js';
import { SyncManager } from '../core/sync-manager.js';

let dashboardPoller = null;

/**
 * Initialize student dashboard.
 */
export function initializeDashboard() {
  if (!Navigation.requireAuth('student')) return;
  DoctorService.purgeLegacyDemoDoctors();
  let user = Storage.get(APP_CONFIG.STORAGE_KEYS.AUTH_USER);
  if (!user) {
    if (APP_CONFIG.USE_MOCK_DATA) {
      user = {
        id: 'usr_student_01',
        name: 'Amina Yusuf',
        matricNo: '21/SCI/1048',
        email: 'amina@university.edu',
        phone: '+234 800 000 0000',
        role: 'student',
        isVerified: true
      };
      Storage.set(APP_CONFIG.STORAGE_KEYS.AUTH_USER, user);
    } else {
      window.location.href = '../student/auth.html';
      return;
    }
  }

  // Seed storage only in isolated mock/test mode
  if (APP_CONFIG.USE_MOCK_DATA) {
    if (!Storage.get(APP_CONFIG.STORAGE_KEYS.APPOINTMENTS)) {
      Storage.set(APP_CONFIG.STORAGE_KEYS.APPOINTMENTS, INITIAL_APPOINTMENTS);
    }
    if (!Storage.get(APP_CONFIG.STORAGE_KEYS.SERVICES)) {
      Storage.set(APP_CONFIG.STORAGE_KEYS.SERVICES, INITIAL_SERVICES);
    }
    if (!Storage.get(APP_CONFIG.STORAGE_KEYS.QUEUE)) {
      Storage.set(APP_CONFIG.STORAGE_KEYS.QUEUE, INITIAL_QUEUE);
    }
  }


  // Set greeting & current date eyebrow
  renderWelcomeRow(user);

  // Load appointment and queue state
  loadDashboardData();

  dashboardPoller = SyncManager.createPoller({
    name: 'student-dashboard-sync',
    interval: 10000,
    fetchFn: () => loadDashboardData(),
    immediate: false
  });
  dashboardPoller.start();

  window.addEventListener('storage', handleDashboardStorage);
}

/**
 * Clean up dashboard resources before leaving the page.
 */
export function destroyDashboard() {
  dashboardPoller?.stop();
  dashboardPoller = null;

  window.removeEventListener('storage', handleDashboardStorage);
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
  const user = Storage.get(APP_CONFIG.STORAGE_KEYS.AUTH_USER);
  const appointments = await AppointmentService.getStudentAppointments(user?.id);
  const doctors = Storage.get(APP_CONFIG.STORAGE_KEYS.DOCTORS, []);
  const queue = Storage.get(APP_CONFIG.STORAGE_KEYS.QUEUE, []);

  // Today's day of week name
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const todayName = dayNames[new Date().getDay()];

  // Filter available doctors
  const doctorsToday = doctors.filter(
    (d) => (d.workingDays || []).includes(todayName) && d.isAvailable
  );

  const statDoctors = document.getElementById('stat-doctors-today');
  const statSlot = document.getElementById('stat-next-slot');

  if (statDoctors) {
    statDoctors.textContent = doctorsToday.length;
  }
  if (statSlot) {
    const services = Storage.get(APP_CONFIG.STORAGE_KEYS.SERVICES, []);
    const slot = services.flatMap(s => availableSlots(s.id, null, localDate()))[0];
    statSlot.textContent = slot?.time || 'No slots';
  }

  renderUpcomingAppointment(appointments);
  renderQueueStatus(queue, appointments);
}

/**
 * =========================================
 * UPCOMING APPOINTMENT CARD
 * =========================================
 */
function renderUpcomingAppointment(appointments) {
  const container = document.getElementById('latest-appointment-container');
  if (!container) return;

  // Only display active upcoming appointments
  const activeAppt = appointments.find(
    (a) => !['Cancelled', 'Rejected', 'Completed', 'No Show'].includes(a.status)
  );

  const hasHistory = appointments.some(
    (a) => ['Cancelled', 'Rejected', 'Completed', 'No Show'].includes(a.status)
  );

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
          ${hasHistory ? '<a href="my-appointments.html?tab=history" class="button button-secondary">View History</a>' : ''}
        </div>
      </div>
    `;
    return;
  }

  // Format date parts
  let month = 'MAY';
  let dayNum = '15';
  let dayName = 'Thursday';

  if (activeAppt.appointmentDate) {
    const d = new Date(activeAppt.appointmentDate.includes('T') ? activeAppt.appointmentDate : activeAppt.appointmentDate + 'T12:00:00');
    if (!isNaN(d.getTime())) {
      month = d.toLocaleDateString('en-US', { month: 'short' }).toUpperCase();
      dayNum = d.getDate();
      dayName = d.toLocaleDateString('en-US', { weekday: 'long' });
    }
  }

  // Status badge logic
  let badgeTone = 'badge-warning';
  let statusText = 'Pending Approval';
  let statusClass = 'pending';

  if (activeAppt.status === APP_CONFIG.APPOINTMENT_STATUS.APPROVED) {
    badgeTone = 'badge-success';
    statusText = 'Approved';
    statusClass = 'approved';
  } else if (activeAppt.status === APP_CONFIG.APPOINTMENT_STATUS.CHECKED_IN) {
    badgeTone = 'badge-info';
    statusText = 'Checked In';
    statusClass = 'checked_in';
  }
  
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
            <h3>${activeAppt.serviceName || 'General Consultation'}</h3>
            <p>${activeAppt.doctorName || 'Dr. Nneka Okafor'}</p>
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
            ${activeAppt.timeSlot || '10:30 AM'}
          </span>
          <span>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"></path>
              <circle cx="12" cy="10" r="2.5"></circle>
            </svg>
            Care-OAU Clinic
          </span>
        </div>
        <div class="appointment-actions">
          <span>Ref: ${activeAppt.referenceNo || activeAppt.id}</span>
          <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
            <a href="my-appointments.html?appointmentId=${encodeURIComponent(activeAppt.id)}" class="button button-secondary">
              View appointment
            </a>
            ${hasHistory ? '<a href="my-appointments.html?tab=history" class="button button-ghost">View History</a>' : ''}
          </div>
        </div>
      </div>
    </article>
  `;
}

function renderQueueStatus(queue, appointments) {
  const container = document.getElementById('queue-status-container');
  if (!container) return;

  // Check if student has checked in
  const user = Storage.get(APP_CONFIG.STORAGE_KEYS.AUTH_USER);
  const userMatric = user ? user.matricNo : '21/SCI/1048';

  const checkedInEntry = queue.find(
    (q) =>
      (q.patientId === userMatric || q.matricNo === userMatric) &&
      ['Waiting', 'Called', 'In Progress', 'In Consultation'].includes(q.status)
  );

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

  // Get doctor from queue entry or its linked appointment
  const linkedAppointment = appointments.find(
    (appointment) => appointment.id === checkedInEntry.appointmentId
  );

  const doctorName =
    checkedInEntry.doctorName ||
    linkedAppointment?.doctorName ||
    'Not assigned';

  // Queue status badge
  const status = checkedInEntry.status;
  let statusClass = 'waiting';
  let statusText = status;

  if (status === 'Called') {
    statusClass = 'called';
  } else if (status === 'In Progress' || status === 'In Consultation') {
    statusClass = 'in-progress';
    statusText = 'In Consultation';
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
        <span>${checkedInEntry.queueNumber || checkedInEntry.ticketNo || '—'}</span>
      </div>

      <div class="queue-card-details">
        <div class="queue-card-detail">
          <div class="queue-card-icon location">
            <svg viewBox="0 0 24 24" role="img" aria-label="Location">
              <path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0z"/>
              <circle cx="12" cy="10" r="3"/>
            </svg>
          </div>
          <strong>${checkedInEntry.room || 'Not assigned'}</strong>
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

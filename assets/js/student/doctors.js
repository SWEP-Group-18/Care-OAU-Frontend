import { attendanceStatus, attendanceAllowsDate } from '../services/doctor-status.js';
import { Utils } from '../core/utils.js';
import { availableSlots, localDate } from '../services/availability.js';
import { Navigation } from '../core/navigation.js';
import { Storage } from '../core/storage.js';
import { APP_CONFIG } from '../core/config.js';
import { StudentSidebar } from '../components/student-sidebar.js';
import { Header } from '../components/header.js';
import { DoctorService } from '../services/doctor-service.js';
import { INITIAL_SERVICES, INITIAL_APPOINTMENTS } from '../data/mock-data.js';

const keys = APP_CONFIG.STORAGE_KEYS;
const seededAppointmentIds = new Set(INITIAL_APPOINTMENTS.map(appointment => appointment.id));

let selectedDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Lagos'
}).format(new Date());

let specialty = 'All';

const escape = value => Utils.escapeHtml(String(value ?? ''));
const specialtyOf = doctor => doctor.specialization || doctor.specialty || 'General Medicine';

const formatDate = date => new Date(`${date}T12:00:00`).toLocaleDateString('en-GB', {
  day: 'numeric',
  month: 'short'
});

const formatTime = (time) => {
  if (!time) return '';

  const [hours, minutes] = time.split(':');
  const hour = Number(hours);
  const period = hour >= 12 ? 'PM' : 'AM';
  const hour12 = hour % 12 || 12;

  return `${String(hour12).padStart(2, '0')}:${minutes} ${period}`;
};

function doctorState(doctor) {
  const statusMap = {
    available: { label: 'Available', tone: 'available' },
    in_consultation: { label: 'In Consultation', tone: 'consultation' },
    on_break: { label: 'On Break', tone: 'break' },
    arriving_soon: { label: 'Arriving Soon', tone: 'consultation' },
    off_duty: { label: 'Off Duty', tone: 'off-duty' },
    on_leave: { label: 'On Leave', tone: 'off-duty' }
  };

  const status = statusMap[String(doctor.status || '').toLowerCase()] || {
    label: doctor.status || 'Unavailable',
    tone: 'off-duty'
  };

  return {
    ...status,
    remaining: Number(doctor.appointmentSlots?.remaining ?? 0),
    next: doctor.nextAvailable || null,
    isAvailable: doctor.isAvailable === true &&
      !['off_duty', 'on_leave'].includes(String(doctor.status || '').toLowerCase())
    };
}

function renderCard(doctor) {
  const state = doctorState(doctor);

  const initials = (doctor.name || 'Doctor')
    .replace(/^Dr\.?\s*(\(Mrs\)\s*)?/i, '')
    .split(/\s+/)
    .filter(Boolean)
    .map(part => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  const href = date => `book-appointment.html?${new URLSearchParams({
    doctorId: doctor.id,
    date
  })}`;

  const nextLabel = state.next
    ? `${state.next.date === selectedDate ? '' : formatDate(state.next.date) + ' · '}${formatTime(state.next.time)}`
    : 'No upcoming opening';

  return `<article class="availability-card" data-doctor-id="${escape(doctor.id)}">
    <div class="availability-card-top">
      <span class="availability-avatar" aria-hidden="true">${escape(initials)}</span>
      <span class="availability-badge availability-badge--${state.tone}"><span aria-hidden="true"></span>${escape(state.label)}</span>
    </div>
    <div class="availability-identity">
      <h2>${escape(doctor.name)}</h2>
      <p>${escape(specialtyOf(doctor))}</p>
    </div>
    <dl class="availability-details">
      <div><dt>Working hours</dt><dd>${escape(formatTime(doctor.startTime))} – ${escape(formatTime(doctor.endTime))}</dd></div>
      <div><dt>Appointment slots</dt><dd class="availability-slots ${state.remaining ? '' : 'availability-slots--empty'}">${state.remaining} ${state.remaining === 1 ? 'slot' : 'slots'} left</dd></div>
      <div><dt>Next available</dt><dd>${escape(nextLabel)}</dd></div>
    </dl>
        <div class="availability-actions">
      ${state.isAvailable
        ? `<a class="button button-primary" href="${escape(href(selectedDate))}" aria-label="Book appointment with ${escape(doctor.name)}">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="18" rx="2"/>
              <path d="M16 2v4M8 2v4M3 10h18"/>
            </svg>
            Book Appointment
          </a>`
        : `<button class="button button-primary" disabled aria-disabled="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="18" rx="2"/>
              <path d="M16 2v4M8 2v4M3 10h18"/>
            </svg>
            Book Appointment
          </button>`}
    </div>
  </article>`;
}

let currentAvailabilityState = {
  status: 'loading',
  doctors: [],
  statusCode: null
};

function refreshSpecialties(doctorsList = []) {
  const select = document.getElementById('filter-specialty');
  if (!select) return;
  const values = [...new Set(doctorsList.map(specialtyOf))].sort();
  if (!values.includes(specialty)) specialty = 'All';
  select.replaceChildren(new Option('All specialties', 'All'), ...values.map(value => new Option(value, value)));
  select.value = specialty;
}

function renderDoctors() {
  const listEl = document.getElementById('doctor-list');
  const countEl = document.getElementById('doctors-on-duty-count');
  const summaryEl = document.getElementById('doctor-results-summary');
  const updatedEl = document.getElementById('filter-updated-text');
  if (!listEl || !countEl || !summaryEl || !updatedEl) return;

  updatedEl.textContent = `For ${formatDate(selectedDate)} · Updated ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;

  // Loading state
  if (currentAvailabilityState.status === 'loading') {
    countEl.textContent = 'Checking duty schedules';
    summaryEl.textContent = 'Loading doctor records...';
    listEl.innerHTML = `
      <div class="availability-loading" role="status" aria-live="polite">
        <div class="spinner" aria-hidden="true"></div>
        <p>Checking doctor availability...</p>
      </div>`;
    return;
  }

  const allDoctors = currentAvailabilityState.doctors || [];

  // When no doctors exist (either empty confirmed, unavailable/not seeded yet, or 0 doctors)
  if (currentAvailabilityState.status === 'unavailable' || currentAvailabilityState.status === 'empty' || allDoctors.length === 0) {
    countEl.textContent = '0 doctors on duty';
    const badge = countEl.closest('.badge');
    if (badge) badge.className = 'badge badge-neutral';
    summaryEl.textContent = '0 doctors available';
    listEl.innerHTML = `
      <div class="availability-empty">
        <div class="empty-icon" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
            <circle cx="12" cy="7" r="4"></circle>
          </svg>
        </div>
        <h2>No doctors available yet</h2>
        <p>Doctor profiles and availability will appear here once the health centre team adds and publishes them. Please check back later.</p>
      </div>`;
    return;
  }

  // Filtered by specialty
  const filtered = allDoctors.filter(doctor => specialty === 'All' || specialtyOf(doctor) === specialty);

  // Filter empty state: records exist, but none match the filter
  if (filtered.length === 0) {
    countEl.textContent = '0 doctors on duty';
    const badge = countEl.closest('.badge');
    if (badge) badge.className = 'badge badge-neutral';
    summaryEl.textContent = `0 doctors in ${specialty}`;
    listEl.innerHTML = `
      <div class="availability-empty">
        <div class="empty-icon" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <circle cx="11" cy="11" r="8"></circle>
            <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
          </svg>
        </div>
        <h2>No doctors found</h2>
        <p>Try another specialty or check back for updated schedules.</p>
      </div>`;
    return;
  }

  // Normal populated state
  const count = filtered.length;
  countEl.textContent = `${count} ${count === 1 ? 'doctor' : 'doctors'} on duty`;
  const badge = countEl.closest('.badge');
  if (badge) badge.className = count > 0 ? 'badge badge-success' : 'badge badge-neutral';
  summaryEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'doctor' : 'doctors'}${specialty === 'All' ? ' across all specialties' : ' in ' + specialty}`;
  listEl.innerHTML = filtered.map(renderCard).join('');
}

async function fetchAndDisplayDoctors() {
  currentAvailabilityState = { status: 'loading', doctors: [] };
  renderDoctors();

  const availability = await DoctorService.getDoctorAvailability(selectedDate);
  currentAvailabilityState = availability;
  refreshSpecialties(availability.doctors || []);
  renderDoctors();
}

export function initializeDoctors() {
  if (!Navigation.requireAuth('student')) return;
  const dateInput = document.getElementById('filter-date');
  dateInput.min = selectedDate;
  dateInput.value = selectedDate;
  dateInput.addEventListener('change', () => {
    if (!dateInput.value || !dateInput.checkValidity()) {
      dateInput.value = selectedDate;
      return;
    }

    selectedDate = dateInput.value;
    fetchAndDisplayDoctors();
  });
  document.getElementById('filter-specialty').addEventListener('change', event => {
    specialty = event.target.value;
    renderDoctors();
  });

  const gridBtn = document.getElementById('view-grid');
  const listBtn = document.getElementById('view-list');
  const grid = document.getElementById('doctor-list');
  if (gridBtn && listBtn && grid) {
    grid.classList.add('list-view');
    listBtn.setAttribute('aria-pressed', 'true');
    gridBtn.setAttribute('aria-pressed', 'false');
  }
  
  if (gridBtn && listBtn && grid) {
    gridBtn.addEventListener('click', () => {
      grid.classList.remove('list-view');
      gridBtn.setAttribute('aria-pressed', 'true');
      listBtn.setAttribute('aria-pressed', 'false');
    });
    listBtn.addEventListener('click', () => {
      grid.classList.add('list-view');
      listBtn.setAttribute('aria-pressed', 'true');
      gridBtn.setAttribute('aria-pressed', 'false');
    });
  }

  fetchAndDisplayDoctors();
}

export function destroyDoctors() {

}

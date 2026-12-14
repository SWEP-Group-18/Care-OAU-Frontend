import { Storage } from '../core/storage.js';
import { APP_CONFIG } from '../core/config.js';
import { INITIAL_APPOINTMENTS } from '../data/mock-data.js';
import { Api } from './api-client.js';

export const DOCTOR_STATUSES = [
  'Available',
  'In Consultation',
  'On Break',
  'Off Duty',
  'On Leave'
];

export const statusTone = status => ({
  Available: 'success',
  'In Consultation': 'in-consultation',
  'On Break': 'warning',
  'Off Duty': 'neutral',
  'On Leave': 'neutral'
})[status] || 'neutral';

export const dateKey = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

export function attendanceStatus(doctor, date = dateKey()) {
  if (!doctor) return 'Available';

  const statusMap = {
    available: 'Available',
    in_consultation: 'In Consultation',
    on_break: 'On Break',
    off_duty: 'Off Duty',
    on_leave: 'On Leave'
  };

  const status = statusMap[doctor.status] || doctor.status;

  if (!DOCTOR_STATUSES.includes(status)) {
    return doctor.isAvailable === false ? 'On Leave' : 'Available';
  }

  if (date !== (doctor.statusDate || dateKey())) return 'Available';

  return status;
}

export function attendanceAllowsDate(doctor, date) {
  return !['Off Duty', 'On Leave'].includes(attendanceStatus(doctor, date));
}

export function attendanceAllowsTime(doctor, date, slotMinutes) {
  if (!attendanceAllowsDate(doctor, date)) return false;
  if (date !== dateKey()) return true;

  const status = attendanceStatus(doctor);

  if (['On Break', 'In Consultation'].includes(status)) {
    const now = new Date();
    return slotMinutes >= now.getHours() * 60 + now.getMinutes() + 30;
  }

  return true;
}

export function doctorLoad(doctor, date = dateKey()) {
  if (!doctor) return 0;

  const initialIds = new Set(INITIAL_APPOINTMENTS.map(a => a.id));
  const docId = doctor.publicId || doctor.id;

  const booked = Storage.get(APP_CONFIG.STORAGE_KEYS.APPOINTMENTS, []).filter(a =>
    (a.doctorId === docId || a.doctorId === doctor.id) &&
    (a.appointmentDate || a.date) === date &&
    !['Cancelled', 'Rejected'].includes(a.status)
  );

  return date === dateKey()
    ? (doctor.currentLoad || 0) + booked.filter(a => !initialIds.has(a.id)).length
    : booked.length;
}

export async function saveDoctorStatus(id, status) {
  if (Storage.get(APP_CONFIG.STORAGE_KEYS.AUTH_USER)?.role !== 'admin') {
    throw new Error('Please sign in as staff to update attendance.');
  }

  if (!id) {
    throw new Error('Invalid doctor ID.');
  }

  if (!DOCTOR_STATUSES.includes(status)) {
    throw new Error('Choose a valid status.');
  }

  const statusMap = {
    'Available': 'available',
    'In Consultation': 'in_consultation',
    'On Break': 'on_break',
    'Off Duty': 'off_duty',
    'On Leave': 'on_leave'
  };

  const backendStatus = statusMap[status];

  const response = await Api.patch(
    `/admin/doctors/${id}/status`,
    { status: backendStatus }
  );

  const updatedDoctor = response?.data?.doctor;

  if (!updatedDoctor?.publicId) {
    throw new Error('Invalid doctor response from server.');
  }

  return {
    success: true,
    doctor: updatedDoctor,
    status
  };
}

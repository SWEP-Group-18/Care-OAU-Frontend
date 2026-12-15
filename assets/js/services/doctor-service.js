/**
 * Care-OAU - Doctor Service
 * Manages doctor profiles, weekly schedules, operating hours, and availability.
 * Connects to the backend doctors endpoint when available, and respects admin-published records.
 */

import { Storage } from '../core/storage.js';
import { APP_CONFIG } from '../core/config.js';
import { Api } from './api-client.js';

// Legacy demo doctors seeded in prototype stages that must be purged for every user
export const DEMO_DOCTOR_IDS = new Set(['doc_lab', 'doc_01', 'doc_02', 'doc_03', 'doc_04', 'doc_05']);
export const DEMO_DOCTOR_NAMES = new Set([
  'Dr. Mariam Sule',
  'Dr. O. A. Adeleke',
  'Dr. (Mrs) F. K. Babalola',
  'Dr. A. M. Ibrahim',
  'Dr. E. O. Okonjo',
  'Dr. (Mrs) C. Y. Bello'
]);

export const DAY_SHORT_TO_LONG = {
  Mon: 'Monday',
  Tue: 'Tuesday',
  Wed: 'Wednesday',
  Thu: 'Thursday',
  Fri: 'Friday',
  Sat: 'Saturday',
  Sun: 'Sunday'
};

export const DAY_LONG_TO_SHORT = {
  Monday: 'Mon',
  Tuesday: 'Tue',
  Wednesday: 'Wed',
  Thursday: 'Thu',
  Friday: 'Fri',
  Saturday: 'Sat',
  Sunday: 'Sun'
};

/**
 * Normalizes backend doctor records into unified frontend doctor model
 */
export function fromBackendDoctor(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const item = raw.doctor || raw;
  const publicId = String(item.publicId || item.id || '').trim();

  if (!publicId) return null;

  const serviceId = item.service?.publicId || item.serviceId || '';
  const serviceName = item.service?.name || item.serviceName || item.specialization || 'General Medical Consultation';

  const schedule = item.schedule || {};

  const startTime = item.workingHours?.start || schedule.startTime || item.startTime || '08:00:00';
  const endTime = item.workingHours?.end || schedule.endTime || item.endTime || '16:00:00';

  const rawWorkingDays = schedule.workingDays || item.workingDays || [];
  const workingDays = Array.isArray(rawWorkingDays)
    ? rawWorkingDays.map(day => DAY_SHORT_TO_LONG[day] || day)
    : [];

  const appointmentSlots = {
    total: Number(item.appointmentSlots?.total ?? 0),
    booked: Number(item.appointmentSlots?.booked ?? 0),
    remaining: Number(item.appointmentSlots?.remaining ?? 0)
  };

  const bookableSlots = {
    total: Number(item.bookableSlots?.total ?? 0),
    remaining: Number(item.bookableSlots?.remaining ?? 0)
  };

  const dailyCapacity = {
    total: Number(item.dailyCapacity?.total ?? 0),
    booked: Number(item.dailyCapacity?.booked ?? 0),
    remaining: Number(item.dailyCapacity?.remaining ?? 0)
  };

  return {
    id: publicId,
    publicId,
    name: item.name || '',
    title: item.title || 'Medical Doctor',
    specialization: serviceName,
    serviceId,
    serviceName,
    service: item.service || { publicId: serviceId, name: serviceName },

    workingDays,
    startTime: String(startTime).slice(0, 5),
    endTime: String(endTime).slice(0, 5),
    rawStartTime: startTime,
    rawEndTime: endTime,

    dailyCapacity,
    appointmentSlots,
    bookableSlots,
    nextAvailable: item.nextAvailable || null,

    status: item.status || 'off_duty',
    isAvailable: item.isAvailable === true || item.status === 'available',

    room: schedule.consultingRoom || item.consultingRoom || '',
    consultingRoom: schedule.consultingRoom || item.consultingRoom || '',
    location: schedule.consultingRoom || item.consultingRoom || '',

    currentLoad: dailyCapacity.booked,
    isAdminCreated: true
  };
}

/**
 * Checks if a doctor record matches prototype demo data
 */
export function isDemoDoctor(doc) {
  if (!doc) return false;
  if (doc.isAdminCreated) return false;
  if (DEMO_DOCTOR_IDS.has(doc.id)) return true;
  if (DEMO_DOCTOR_NAMES.has(doc.name)) return true;
  return false;
}

/**
 * Filters out prototype demo doctors, keeping only real/admin-created records
 */
export function sanitizeDoctors(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(doc => !isDemoDoctor(doc));
}

export const DoctorService = {
  /**
   * Purges residual prototype demo doctors from local storage so real users never see demo records.
   * Returns clean array of remaining real/admin-created doctors.
   */
  purgeLegacyDemoDoctors(provided = null) {
    const list = provided !== null ? provided : Storage.get(APP_CONFIG.STORAGE_KEYS.DOCTORS, null);
    if (!Array.isArray(list)) return [];
    const sanitized = sanitizeDoctors(list);
    if (sanitized.length !== list.length) {
      Storage.set(APP_CONFIG.STORAGE_KEYS.DOCTORS, sanitized);
    }
    return sanitized;
  },

  /**
   * Fetch doctor records from API or local storage.
   * Distinguishes between:
   * - 'available': Real records returned
   * - 'empty': Real/valid data source confirmed empty (0 doctors)
   * - 'unavailable': Endpoint missing (404) or network failure with no admin records
   */
  


  async getDoctorAvailability(date) {
    try {
      const response = await Api.get(
        `/doctors?date=${encodeURIComponent(date)}`
      );

      const availability = response?.data?.doctors;
      const rawList = availability?.doctors;

      if (!Array.isArray(rawList)) {
        throw new Error('Invalid doctor availability response');
      }

      const doctors = rawList
        .map(fromBackendDoctor)
        .filter(Boolean);

      return {
        status: doctors.length > 0 ? 'available' : 'empty',
        date: availability.date || date,
        doctors,
        message: doctors.length === 0
          ? 'No doctors are scheduled to work on this date.'
          : ''
      };

    } catch (error) {
      console.error('[DoctorService] Failed to fetch doctor availability:', error);

      return {
        status: 'unavailable',
        statusCode: error.status || 0,
        doctors: [],
        message: 'Doctor availability could not be loaded. Please try again.'
      };
    }
  },

  /**
   * Retrieve all doctors from data source
   */
  async getAllDoctors() {
    const response = await Api.get('/admin/doctors');

    const rawDoctors = response?.data?.doctors;

    if (!Array.isArray(rawDoctors)) {
      throw new Error('Invalid doctors response from server.');
    }

    return rawDoctors
      .map(fromBackendDoctor)
      .filter(Boolean);
  },

  /**
   * Get doctor by ID
   */
  async getDoctorById(id) {
    const doctors = await this.getAllDoctors();
    return doctors.find(d => d.id === id) || null;
  },

  /**
   * Filter doctors by day of week and/or search query
   */
  async getFilteredDoctors({ day = 'All', query = '', serviceId = '' } = {}) {
    const doctors = await this.getAllDoctors();
    const cleanQuery = query.toLowerCase().trim();

    return doctors.filter(doc => {
      // Day filter
      if (day !== 'All' && !(doc.workingDays || []).includes(day)) {
        return false;
      }

      // Service filter
      if (serviceId && doc.serviceId !== serviceId) {
        return false;
      }

      // Search query
      if (cleanQuery) {
        const matchName = (doc.name || '').toLowerCase().includes(cleanQuery);
        const matchSpec = (doc.specialization || '').toLowerCase().includes(cleanQuery);
        const matchTitle = (doc.title || '').toLowerCase().includes(cleanQuery);
        if (!matchName && !matchSpec && !matchTitle) return false;
      }

      return true;
    });
  },

  /**
   * Save or update doctor record (Used in Admin portal).
   * Calls documented POST /admin/doctors (create) or PATCH /admin/doctors/{publicId} (update).
   */
  async saveDoctor(doctorData) {
    const publicId = doctorData.publicId || doctorData.id;
    const isUpdate = Boolean(publicId);

    // Convert working days to backend enum values.
    const shortDays = (doctorData.workingDays || ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'])
      .map(d => DAY_LONG_TO_SHORT[d] || (typeof d === 'string' ? d.slice(0, 3) : 'Mon'));

    // Format start and end times to 24-hour HH:mm:ss.
    const toSeconds = (t, fallback) => {
      if (!t) return fallback;
      const s = String(t).trim();
      if (/^\d{2}:\d{2}:\d{2}$/.test(s)) return s;
      if (/^\d{2}:\d{2}$/.test(s)) return `${s}:00`;
      return fallback;
    };

    const startTimeFormatted = toSeconds(doctorData.startTime, '08:00:00');
    const endTimeFormatted = toSeconds(doctorData.endTime, '16:00:00');
    const room = String(doctorData.room || doctorData.consultingRoom || 'Consulting Room 1').trim();
    const servicePublicId = doctorData.serviceId || doctorData.service?.publicId;

    if (!servicePublicId) {
      throw new Error('Please select a medical service for this doctor.');
    }

    const payload = {
      name: String(doctorData.name).trim(),
      title: String(doctorData.title || 'Medical Doctor').trim(),
      service: { publicId: servicePublicId },
      workingDays: shortDays,
      startTime: startTimeFormatted,
      endTime: endTimeFormatted,
      consultingRoom: room
    };

    let response;

    if (isUpdate) {
      const patchPayload = {
        name: payload.name,
        title: payload.title,
        consultingRoom: room,
        schedule: {
          workingDays: shortDays,
          startTime: startTimeFormatted,
          endTime: endTimeFormatted,
          consultingRoom: room
        },
        service: { publicId: servicePublicId }
      };

      response = await Api.patch(`/admin/doctors/${publicId}`, patchPayload);
    } else {
      response = await Api.post('/admin/doctors', payload);
    }

    const savedDoctor = response?.data?.doctor || response?.data;

    if (!savedDoctor?.publicId) {
      throw new Error('Invalid doctor response from server.');
    }

    return {
      success: true,
      doctor: fromBackendDoctor(savedDoctor),
      createdOnBackend: !isUpdate,
      updatedOnBackend: isUpdate
    };
  },

  /**
   * Update doctor attendance status using documented PATCH /admin/doctors/{publicId}/status
   */
  async updateDoctorStatus(publicId, status) {
    const cleanId = String(publicId || '').trim();

    if (!cleanId) {
      throw new Error('Doctor publicId is required to update status');
    }

    const statusMap = {
      'available': 'available',
      'Available': 'available',
      'in_consultation': 'in_consultation',
      'In Consultation': 'in_consultation',
      'on_break': 'on_break',
      'On Break': 'on_break',
      'arriving_soon': 'arriving_soon',
      'Arriving Soon': 'arriving_soon',
      'off_duty': 'off_duty',
      'Off Duty': 'off_duty',
      'on_leave': 'on_leave',
      'On Leave': 'on_leave'
    };

    const backendStatus = statusMap[status] || 'available';

    const response = await Api.patch(
      `/admin/doctors/${cleanId}/status`,
      { status: backendStatus }
    );

    return {
      success: true,
      doctor: fromBackendDoctor(response?.data?.doctor),
      status: backendStatus
    };
  },

  /**
   * Toggle temporary doctor availability
   */
  async toggleAvailability(publicId, isAvailable) {
    return this.updateDoctorStatus(publicId, isAvailable ? 'available' : 'on_break');
  },

  /**
   * Publish a doctor roster
   */
  async publishDoctor(publicId) {
    return this.updateDoctorStatus(publicId, 'available');
  },

  /**
   * Deactivate a doctor (preserves historical bookings)
   */
  async deactivateDoctor(publicId) {
    return this.updateDoctorStatus(publicId, 'off_duty');
  },

  /**
   * Delete (soft-delete) a doctor using documented DELETE /admin/doctors/{publicId}
   */
  async deleteDoctor(publicId) {
    const cleanId = String(publicId || '').trim();

    if (!cleanId) {
      throw new Error('Doctor publicId is required for deletion');
    }

    await Api.delete(`/admin/doctors/${cleanId}`);

    return { success: true };
  },
};

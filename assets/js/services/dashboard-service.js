
/**
 * Care-OAU - Dashboard API Service
 * Handles admin and student dashboard data.
 */

import { Api } from './api-client.js';

export const DashboardService = {

    /**
     * Fetches all admin dashboard data from the backend.
     * Calls GET /admin/dashboard.
     */
    async getAdminDashboard() {
        const res = await Api.get('/admin/dashboard');

        return res?.data?.dashboard || res?.data;
    },

    /**
     * Fetches student dashboard data from the backend.
     * Calls GET /student/dashboard.
     */
    async getStudentDashboard() {
        const res = await Api.get('/dashboard');

        return res?.data?.dashboard || res?.data;
    }

};

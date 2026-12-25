// /api/notify.js — single serverless entry point for every notification-type
// endpoint (email + phone push). Vercel Hobby caps a project at 12 functions,
// so these were merged into ONE function. The handlers themselves are
// unchanged and live in /api/_lib/notify/ (underscore folders are not deployed
// as functions). The original URLs still work via rewrites in vercel.json:
//
//   /api/send-event-push          -> /api/notify?action=push
//   /api/send-event-confirmation  -> /api/notify?action=event-confirmation
//   /api/send-course-confirmation -> /api/notify?action=course-confirmation
//   /api/event-checkin-reminders  -> /api/notify?action=checkin-reminders  (daily cron)
export const config = { maxDuration: 60 };

export default async function handler(req, res) {
    const action = (req.query && req.query.action) || '';
    try {
        switch (action) {
            case 'push':
                return (await import('./_lib/notify/eventPush.js')).default(req, res);
            case 'event-confirmation':
                return (await import('./_lib/notify/eventConfirmation.js')).default(req, res);
            case 'course-confirmation':
                return (await import('./_lib/notify/courseConfirmation.js')).default(req, res);
            case 'checkin-reminders':
                return (await import('./_lib/notify/checkinReminders.js')).default(req, res);
            default:
                return res.status(404).json({ error: 'Unknown notify action' });
        }
    } catch (e) {
        console.error('notify dispatcher error:', e);
        return res.status(500).json({ error: e.message });
    }
}
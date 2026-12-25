// /api/create-order.js — Vercel Serverless Function

import Razorpay from 'razorpay';
import { createClient } from '@supabase/supabase-js';

// ── Initialized once, reused across warm invocations ──────────
const supabaseAdmin = createClient(
  process.env.VITE_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

const MEMBERSHIP_PRICES = { Standard: 500, Renewal: 200 };
// ─────────────────────────────────────────────────────────────

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, SUPABASE_SERVICE_ROLE_KEY, VITE_SUPABASE_URL } = process.env;
    if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
      return res.status(500).json({ error: 'Payment gateway not configured. Please contact support.' });
    }
    if (!SUPABASE_SERVICE_ROLE_KEY || !VITE_SUPABASE_URL) {
      return res.status(500).json({ error: 'Database not configured. Please contact support.' });
    }

    const { userId, purchaseType, itemRefId, planName, planPrice, rsvpData, gstData } = req.body;
    // Logged-out checkout is allowed for events only; the event itself must
    // also have "Allow registration without login" switched on (checked below).
    const isGuest = !userId && purchaseType === 'event';
    if ((!userId && !isGuest) || !purchaseType) {
      return res.status(400).json({ error: 'Missing required fields: userId and purchaseType' });
    }

    // Verify user exists
    let profile = null;
    if (!isGuest) {
      const { data, error: pErr } = await supabaseAdmin
        .from('profiles')
        .select('id, full_name, email, membership_status, account_type, role, is_admin')
        .eq('id', userId)
        .single();
      if (pErr || !data) return res.status(401).json({ error: 'User not found.' });
      profile = data;
    }

    // Determine amount
    let amount, itemName;
    if (purchaseType === 'membership') {
      // Use admin-set price from site_settings if available, fallback to planPrice or default
      let basePrice = planPrice || MEMBERSHIP_PRICES[planName] || 500;
      try {
        const { data: settings } = await supabaseAdmin
          .from('site_settings').select('value').eq('key', 'membership').maybeSingle();
        if (settings?.value) {
          const v = settings.value;
          basePrice = planName === 'Renewal'
            ? (v.renewal_price || basePrice)
            : (v.standard_price || basePrice);
        }
      } catch (e) { /* use fallback */ }
      amount = Number(basePrice);
      itemName = `FIP ${planName || 'Standard'} Membership`;
    } else if (purchaseType === 'course') {
      const { data: course, error: cErr } = await supabaseAdmin
        .from('courses').select('id, title, price, slug').eq('slug', itemRefId).single();
      if (cErr || !course) return res.status(400).json({ error: 'Course not found' });
      if (!course.price || course.price === 0) return res.status(400).json({ error: 'This course is free' });
      amount = course.price;
      itemName = course.title;

    } else if (purchaseType === 'event') {
      const { data: event, error: eErr } = await supabaseAdmin
        .from('events').select('*').eq('id', itemRefId).single();
      if (eErr || !event) return res.status(400).json({ error: 'Event not found' });

      // Private events are FIP-members-only. The frontend already hides these
      // from non-members in the events list, but that's just a display
      // filter — it never actually stopped a paid registration from going
      // through if someone reached this endpoint another way. This is the
      // real enforcement point, checked server-side against the requester's
      // actual membership status, not whatever the client sends.
      const isAdmin = profile?.role === 'admin' || profile?.is_admin === true;
      const isActiveMember = profile?.membership_status === 'Active' || profile?.account_type === 'fip_member';
      if ((event.is_private || event.members_only_registration) && !isAdmin && !isActiveMember) {
        return res.status(403).json({ error: 'This event is open to active FIP Members only.' });
      }

      // Profession restriction — same story as above. The registration form
      // now locks this field when the admin set exactly one profession, but
      // a disabled input is still just a client-side hint; someone could
      // still submit a different value directly to this endpoint. This is
      // the actual enforcement.
      const allowedProfessions = event.allowed_professions || [];
      if (allowedProfessions.length > 0 && !allowedProfessions.includes(rsvpData?.profession)) {
        return res.status(403).json({ error: `This event is open to ${allowedProfessions.join(' / ')} only.` });
      }

      // Capacity is checked BEFORE creating the Razorpay order — without this,
      // someone could pay for an event that's already full and only discover
      // it after being charged, since the DB trigger only fires at the actual
      // enrollment insert (which for a paid event happens later, via the
      // webhook, after payment). This narrows but can't fully close the
      // window — the event could still fill in the gap between this check and
      // the payment completing. The DB trigger (see check_event_capacity())
      // is the real, race-safe backstop that guarantees the seat count is
      // never actually exceeded; this check just avoids charging someone
      // needlessly in the common case.
      if (event.capacity != null) {
        const { count: takenSeats } = await supabaseAdmin
          .from('event_rsvps')
          .select('id', { count: 'exact', head: true })
          .eq('event_id', event.id)
          .not('status', 'eq', 'cancelled');
        if ((takenSeats || 0) >= event.capacity) {
          return res.status(400).json({ error: 'This event has reached its maximum capacity.' });
        }
      }

      // The enrollment is created later from this saved data, so never let the
      // browser point it at a different event from the one being paid for.
      if (rsvpData) {
        rsvpData.event_id = event.id;
        rsvpData.event_name = event.title;
      }

      if (isGuest) {
        if (!event.allow_guest_registration || !['upcoming', 'ongoing'].includes(event.status)) {
          return res.status(403).json({ error: 'Please log in to register for this event.' });
        }
        const email = String(rsvpData?.email || '').trim().toLowerCase();
        const name = String(rsvpData?.full_name || '').trim();
        const phone = String(rsvpData?.phone || '').trim();
        if (!name || !phone || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return res.status(400).json({ error: 'Name, a valid email and mobile number are required.' });
        }
        Object.assign(rsvpData, { email, full_name: name, phone, user_id: null, status: 'confirmed' });

        // Refuse BEFORE charging if the enrollment would be rejected as a duplicate.
        const { data: sameEmail } = await supabaseAdmin.from('event_rsvps')
          .select('id').eq('event_id', event.id)
          .ilike('email', email.replace(/[\\%_]/g, '\\$&')).limit(1);
        const { data: samePhone } = await supabaseAdmin.from('event_rsvps')
          .select('id').eq('event_id', event.id).eq('phone', phone).neq('status', 'cancelled').limit(1);
        if (sameEmail?.length || samePhone?.length) {
          return res.status(400).json({ error: 'This email or mobile number is already registered for this event.' });
        }
      }

      // Dual pricing (member vs non-member) takes priority when the admin has
      // set it; events created before this feature falls back to the single
      // price/is_free they already had. Membership status is read from OUR
      // OWN profiles lookup above — never trust anything the client sent.
      const hasDualPricing = event.price_member != null || event.price_non_member != null;
      const isMember = profile?.membership_status === 'Active';
      const eventAmount = hasDualPricing
        ? Number(isMember ? (event.price_member || 0) : (event.price_non_member || 0))
        : (event.is_free ? 0 : Number(event.price || 0));

      if (!eventAmount || eventAmount === 0) return res.status(400).json({ error: 'This event is free for you' });
      amount = eventAmount;
      itemName = event.title;

    } else {
      return res.status(400).json({ error: 'Invalid purchaseType' });
    }

    const gst = Math.round(amount * 0.18);
    const total = amount + gst;

    // Create Razorpay order
    const order = await razorpay.orders.create({
      amount: total * 100,
      currency: 'INR',
      receipt: `fip_${purchaseType}_${Date.now()}`,
      notes: { userId: userId || 'guest', purchaseType, itemRefId: itemRefId || '', itemName },
    });

    // Record in DB
    const { data: paymentRow, error: iErr } = await supabaseAdmin
      .from('payments')
      .insert({
        user_id: userId || null,
        purchase_type: purchaseType,
        item_name: itemName,
        item_ref_id: itemRefId || null,
        amount,
        gst_amount: gst,
        total_amount: total,
        razorpay_order_id: order.id,
        status: 'created',
        metadata: (rsvpData || gstData) ? {
          ...(rsvpData ? { rsvp: rsvpData } : {}),
          ...(gstData ? { gst: gstData } : {}),
        } : null,
      })
      .select().single();

    if (iErr) {
      console.error('DB insert error:', iErr);
      return res.status(500).json({ error: 'Failed to record order: ' + iErr.message });
    }

    return res.status(200).json({
      orderId: order.id,
      amount: total * 100,
      currency: 'INR',
      keyId: RAZORPAY_KEY_ID,
      paymentRowId: paymentRow.id,
      prefill: isGuest
        ? { name: rsvpData.full_name, email: rsvpData.email, contact: rsvpData.phone }
        : { name: profile.full_name, email: profile.email },
      itemName,
      breakdown: { amount, gst, total },
    });

  } catch (err) {
    console.error('create-order fatal:', err);
    return res.status(500).json({ error: err.message || 'Internal server error' });
  }
}
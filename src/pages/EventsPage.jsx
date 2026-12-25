import { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { useApp } from '../context/AppContext.jsx';
import { useRazorpay } from '../hooks/useRazorpay.js';
import { supabase } from '../lib/supabase.js';
import FlyerGenerator from '../components/FlyerGenerator.jsx';

function formatDate(dateStr) {
  if (!dateStr) return 'Every Sunday';
  return new Date(dateStr).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
}

function formatDateRange(start, end) {
  if (!start) return 'Every Sunday';
  if (!end || end === start) return formatDate(start);
  const s = new Date(start), e = new Date(end);
  const sameMonth = s.getMonth() === e.getMonth() && s.getFullYear() === e.getFullYear();
  const startFmt = s.toLocaleDateString('en-IN', sameMonth ? { day: 'numeric' } : { day: 'numeric', month: 'long' });
  const endFmt = e.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
  return `${startFmt} – ${endFmt}`;
}

function daysLeft(startStr, endStr) {
  if (!startStr) return null;
  const now = new Date();
  const start = new Date(startStr);
  const end = endStr ? new Date(endStr) : start;
  if (now > end) return null;
  if (now >= start) return 'Ongoing';
  const diff = Math.ceil((start - now) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  return `${diff} days left`;
}

// Resolves what THIS user should be charged for an event. Dual pricing
// (price_member/price_non_member) takes priority when set; older events that
// predate this feature fall back to the single price/is_free they already had.
function getEventPrice(event, isMember) {
  if (!event) return 0;
  const hasDual = event.price_member != null || event.price_non_member != null;
  if (hasDual) return Number(isMember ? (event.price_member || 0) : (event.price_non_member || 0));
  return event.is_free ? 0 : Number(event.price || 0);
}

const TYPE_STYLE = {
  Physical: { cls: 'evt-physical', icon: 'fa-location-dot' },
  Virtual: { cls: 'evt-virtual', icon: 'fa-video' },
  Hybrid: { cls: 'evt-hybrid', icon: 'fa-circle-nodes' },
};

export default function EventsPage() {
  const { user, profile, updateProfile } = useAuth();
  const { showToast, openModal } = useApp();
  const { pay } = useRazorpay();
  const navigate = useNavigate();
  const location = useLocation();
  const isFipMember = profile?.membership_status === 'Active';

  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [rsvpOpen, setRsvpOpen] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [registeredEventIds, setRegisteredEventIds] = useState(new Set());
  const [flyerEvent, setFlyerEvent] = useState(null); // event to show flyer for after registration
  const [form, setForm] = useState({
    full_name: '', email: '', phone: '',
    designation: '', organisation: '',
    wants_gst: false, gst_number: '', gst_company_name: '', gst_address: '',
    customFieldResponses: {},
  });

  const effectiveEventPrice = getEventPrice(rsvpOpen, isFipMember);

  useEffect(() => {
    // status alone isn't enough — nothing auto-flips an event to 'completed'
    // once its date passes, so a past event with status still 'upcoming'
    // (the common case: nobody remembered to update it) used to stay stuck
    // in this list forever. Cross-check event_date >= today too, so a stale
    // status can no longer surface a past event here.
    const todayStr = new Date().toISOString().split('T')[0];
    supabase.from('events').select('*')
      .in('status', ['upcoming', 'ongoing', 'paused'])
      .or(`event_date.gte.${todayStr},event_end_date.gte.${todayStr},event_date.is.null`)
      .order('event_date', { ascending: true, nullsFirst: false })
      .then(async ({ data }) => {
        if (!data?.length) { setLoading(false); return; }
        // Fetch registration counts for each event
        const counts = await Promise.all(
          data.map(ev =>
            supabase.rpc('get_event_registration_count', { p_event_id: ev.id })
              .then(({ data: count }) => ({ id: ev.id, count: count || 0 }))
          )
        );
        const countMap = Object.fromEntries(counts.map(c => [c.id, c.count]));
        const isMember = false; // checked per-user below
        const allEvs = data.map(ev => ({ ...ev, registered_count: countMap[ev.id] || 0 }));
        setEvents(allEvs); // store all; filter in render using profile
        setLoading(false);
      });
  }, []);

  /* Fetch events user already registered for */
  useEffect(() => {
    if (!user) return;
    supabase.from('event_rsvps').select('event_id')
      .eq('email', user.email)
      .then(({ data }) => {
        if (data?.length) setRegisteredEventIds(new Set(data.map(r => r.event_id).filter(Boolean)));
      });
  }, [user]);

  useEffect(() => {
    if (!location.hash) return;
    const targetId = location.hash.slice(1);
    const scrollToTarget = () => {
      const el = document.getElementById(targetId);
      if (!el) return;
      const navHeight = document.getElementById('navbar')?.offsetHeight || 80;
      const y = el.getBoundingClientRect().top + window.scrollY - navHeight - 16;
      window.scrollTo({ top: y, behavior: 'smooth' });
    };
    // Fire more than once — content above the target can still be
    // loading/growing taller after the first attempt, which would
    // otherwise leave the final scroll position short.
    const timers = [300, 1200, 2200].map(delay => setTimeout(scrollToTarget, delay));
    return () => timers.forEach(clearTimeout);
  }, [loading, location.hash]);

  // Pre-fill form from profile when opening RSVP
  const openRsvp = (event) => {

    // Autofill GST from whatever's saved on the profile — from any past
    // event, course, or membership purchase. Still fully editable; if they
    // change it here, the new values become the saved default going forward.
    const hasSavedGst = !!(profile?.gst_number || profile?.gst_company_name);
    // Profession: locked to the event's restriction when the admin set
    // exactly one. This is the real fix for the restriction never actually
    // being enforced — instead of validating a free-choice field against
    // allowed_professions after the fact, the field itself can't be
    // anything else in the first place.
    const restricted = event.allowed_professions || [];
    const lockedProfession = restricted.length === 1 ? restricted[0] : '';
    setForm({
      full_name: profile?.full_name || user?.user_metadata?.full_name || '',
      email: user?.email || '',
      phone: profile?.phone || '',
      profession: lockedProfession,
      icai_membership_no: '',
      wants_gst: hasSavedGst,
      gst_number: profile?.gst_number || '',
      gst_company_name: profile?.gst_company_name || '',
      gst_address: profile?.gst_address || '',
      customFieldResponses: {},
    });
    setSubmitted(false);
    setRsvpOpen(event);
  };

  const handleChange = e => {
    const { name, value, type, checked } = e.target;
    setForm(f => ({ ...f, [name]: type === 'checkbox' ? checked : value }));
  };

  /* ── Save registration to DB ── */
  const saveRsvp = async () => {
    const { error } = await supabase.from('event_rsvps').insert({
      event_id: rsvpOpen.id,
      user_id: user?.id || null,
      full_name: form.full_name.trim(),
      email: form.email.trim(),
      phone: form.phone.trim() || null,
      profession: form.profession.trim() || null,
      icai_membership_no: form.icai_membership_no.trim() || null,
      event_name: rsvpOpen.title,
      status: 'confirmed',
      gst_number: form.wants_gst ? form.gst_number.trim() || null : null,
      gst_company_name: form.wants_gst ? form.gst_company_name.trim() || null : null,
      gst_address: form.wants_gst ? form.gst_address.trim() || null : null,
    });
    return error;
  };

  const handleRsvpSubmit = async (e) => {
    e.preventDefault();
    if (!form.full_name.trim() || !form.email.trim()) return;
    setSubmitting(true);

    // ── Validation ──────────────────────────────────────────────────────
    const missing = [];
    if (!form.full_name.trim()) missing.push('Full Name');
    if (!form.email.trim()) missing.push('Email');
    if (!form.phone.trim()) missing.push('Mobile Number');
    if (!form.profession.trim()) missing.push('Profession');
    if (form.profession === 'Chartered Accountant' && !form.icai_membership_no.trim())
      missing.push('ICAI Membership Number');
    if (missing.length > 0) {
      setSubmitting(false);
      showToast(`Please fill in: ${missing.join(', ')}`, true);
      return;
    }

    // Belt-and-suspenders client-side check — the real enforcement is
    // server-side (create-order.js) and the database trigger, since this
    // alone can't stop a manipulated request.
    const restricted = rsvpOpen?.allowed_professions || [];
    if (restricted.length > 0 && !restricted.includes(form.profession)) {
      setSubmitting(false);
      showToast(`This event is open to ${restricted.join(' / ')} only.`, true);
      return;
    }

    // ── Guest check — logged-out visitors only if the event allows it ────
    if (!user && !rsvpOpen?.allow_guest_registration) {
      setSubmitting(false);
      setRsvpOpen(null);
      showToast('Please log in to register for this event.', true);
      openModal('login');
      return;
    }

    // ── Members-only event check ─────────────────────────────────────────
    // Immediate, clean feedback here — the actual enforcement (which can't
    // be bypassed by editing client-side state) is the database trigger and,
    // for paid events, a check in create-order.js before any charge happens.
    if (rsvpOpen?.is_private || rsvpOpen?.members_only_registration) {
      const isAdmin = profile?.role === 'admin' || profile?.is_admin;
      const isActiveMember = profile?.membership_status === 'Active' || profile?.account_type === 'fip_member';
      if (!isAdmin && !isActiveMember) {
        setSubmitting(false);
        showToast('This event is open to active FIP Members only.', true);
        return;
      }
    }

    // ── Capacity check ───────────────────────────────────────────────────
    if (rsvpOpen?.capacity) {
      // Guests can't read the registrations table, so they use the count RPC.
      const { count } = user
        ? await supabase.from('event_rsvps')
          .select('id', { count: 'exact', head: true })
          .eq('event_id', rsvpOpen.id).neq('status', 'cancelled')
        : { count: (await supabase.rpc('get_event_registration_count', { p_event_id: rsvpOpen.id })).data };
      if ((count || 0) >= rsvpOpen.capacity) {
        setSubmitting(false);
        showToast('Sorry, this event is now fully booked!', true);
        return;
      }
    }

    const isPaid = effectiveEventPrice > 0;

    if (isPaid) {
      // Capture event + form data NOW before closing modal (avoids stale closure)
      const capturedEvent = { ...rsvpOpen };
      const capturedForm = { ...form };

      setRsvpOpen(null);    // close modal
      setSubmitting(false);

      await pay({
        purchaseType: 'event',
        guest: !user,
        itemName: capturedEvent.title,
        itemRefId: capturedEvent.id,
        // Save form data with order so webhook can enroll if browser closes
        rsvpData: {
          event_id: capturedEvent.id,
          event_name: capturedEvent.title,
          user_id: user?.id || null,
          full_name: capturedForm.full_name.trim(),
          email: capturedForm.email.trim(),
          phone: capturedForm.phone?.trim() || null,
          profession: capturedForm.profession?.trim() || null,
          icai_membership_no: capturedForm.icai_membership_no?.trim() || null,
          gst_number: capturedForm.wants_gst ? capturedForm.gst_number : null,
          gst_company_name: capturedForm.wants_gst ? capturedForm.gst_company_name : null,
          gst_address: capturedForm.wants_gst ? capturedForm.gst_address : null,
          status: 'confirmed',
        },
        onSuccess: async () => {
          // Use captured data — not stale rsvpOpen/form
          // Guests are enrolled server-side (verify-payment / webhook); the
          // database doesn't let an anonymous browser add a paid seat.
          const { error } = !user ? { error: null } : await supabase.from('event_rsvps').insert({
            event_id: capturedEvent.id,
            event_name: capturedEvent.title,
            user_id: user?.id || null,
            full_name: capturedForm.full_name.trim(),
            email: capturedForm.email.trim(),
            phone: capturedForm.phone?.trim() || null,
            profession: capturedForm.profession?.trim() || null,
            icai_membership_no: capturedForm.icai_membership_no?.trim() || null,
            status: 'confirmed',
          });
          // 23505 = unique violation, meaning the webhook already inserted
          // this exact row first. That's the redundancy working, not an error.
          if (error && error.code !== '23505') {
            showToast('Payment done but RSVP save failed. Please contact support.', true);
          } else {
            setRegisteredEventIds(prev => new Set([...prev, capturedEvent.id]));
            showToast(`Registration received for ${capturedEvent.title} — currently under review.`);
            // Save GST details back to the profile so they autofill next
            // time — same as the free-registration path.
            if (user && capturedForm.wants_gst && (capturedForm.gst_number?.trim() || capturedForm.gst_company_name?.trim())) {
              updateProfile({
                gst_number: capturedForm.gst_number?.trim() || null,
                gst_company_name: capturedForm.gst_company_name?.trim() || null,
                gst_address: capturedForm.gst_address?.trim() || null,
              }).catch(() => { });
            }
            // NOTE: no client-side email send here. For a paid event the
            // confirmation email is already sent server-side — by the
            // webhook, or by verify-payment.js's fallback if the webhook
            // hasn't fired. Both of those are guarded against each other
            // (only the call that actually creates the enrollment row sends
            // the email). This client-side code has no way to know whether
            // that already happened, so a third, unguarded send here was
            // producing a duplicate email on every single paid registration.
            // Show flyer if enabled
            if (capturedEvent.enable_flyer !== false) {
              setTimeout(() => setFlyerEvent({ event: capturedEvent, name: capturedForm.full_name }), 400);
            }
          }
        },
      });
      return;
    }

    // Free event — save directly
    let error;
    try {
      error = await saveRsvp();
    } catch (err) {
      // Safety net: if anything unexpected throws here, the button must
      // still recover rather than hang indefinitely — that silent-hang
      // failure mode is exactly what the "extras is not defined" bug caused.
      setSubmitting(false);
      showToast('Registration failed: ' + (err.message || 'Please try again.'), true);
      return;
    }
    setSubmitting(false);

    if (error) {
      setSubmitting(false);
      if (error.code === '23505' || error.message?.includes('unique')) {
        showToast('You have already registered for this event!', true);
        setRegisteredEventIds(prev => new Set([...prev, rsvpOpen.id]));
        setRsvpOpen(null);
      } else if (error.message?.includes('EVENT_FULL')) {
        showToast('Sorry, this event is now fully booked!', true);
        // Refresh event counts so card shows Fully Booked
        setEvents(prev => prev.map(ev => ev.id === rsvpOpen.id
          ? { ...ev, registered_count: ev.capacity }
          : ev
        ));
        setRsvpOpen(null);
      } else {
        showToast('Registration failed: ' + (error.message || 'Please try again.'), true);
      }
      return;
    }

    // Save GST details back to the profile so they autofill next time —
    // fire-and-forget, since this is a nice-to-have, not something that
    // should block or fail the registration itself.
    if (user && form.wants_gst && (form.gst_number.trim() || form.gst_company_name.trim())) {
      updateProfile({
        gst_number: form.gst_number.trim() || null,
        gst_company_name: form.gst_company_name.trim() || null,
        gst_address: form.gst_address.trim() || null,
      }).catch(() => { });
    }

    // Send confirmation email (non-blocking)
    fetch('/api/send-event-confirmation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: form.full_name,
        email: form.email,
        eventTitle: rsvpOpen.title,
        eventDate: rsvpOpen.event_date,
        eventTime: rsvpOpen.event_time,
        eventLocation: rsvpOpen.location,
        eventType: rsvpOpen.event_type,
        isPaid: false,
        eventId: rsvpOpen.id,
        zoomLink: rsvpOpen.zoom_link,
        whatsappGroupLink: rsvpOpen.whatsapp_group_link,
        customSubject: rsvpOpen.email_subject || null,
        customBody: rsvpOpen.email_body || null,
      }),
    }).catch(() => { });

    // Update registered count on card
    setEvents(prev => prev.map(ev => ev.id === rsvpOpen.id
      ? { ...ev, registered_count: (ev.registered_count || 0) + 1 }
      : ev
    ));
    setRegisteredEventIds(prev => new Set([...prev, rsvpOpen.id]));
    // Show flyer if event has it enabled
    if (rsvpOpen.enable_flyer !== false) {
      const captured = { ...rsvpOpen };
      const capturedName = form.full_name;
      setSubmitted(true);
      setTimeout(() => { setRsvpOpen(null); setFlyerEvent({ event: captured, name: capturedName }); }, 600);
    } else {
      setSubmitted(true);
    }
  };

  return (
    <>
      {/* Flyer popup after event registration */}
      {flyerEvent && (
        <FlyerGenerator
          name={flyerEvent.name}
          flyerTemplateUrl={flyerEvent.event.flyer_template_url}
          onClose={() => setFlyerEvent(null)}
        />
      )}
      <div className="page-hero" style={{ position: 'relative' }}>
        <button onClick={() => navigate('/feedback')}
          style={{
            position: 'absolute', top: '24px', right: '24px', zIndex: 2,
            background: 'rgba(255,255,255,0.12)', border: '1px solid rgba(255,255,255,0.35)', borderRadius: '10px',
            padding: '10px 18px', fontSize: '13px', fontWeight: 700, color: '#fff',
            cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', backdropFilter: 'blur(4px)',
          }}
          onMouseOver={e => e.currentTarget.style.background = 'rgba(255,255,255,0.22)'}
          onMouseOut={e => e.currentTarget.style.background = 'rgba(255,255,255,0.12)'}>
          <i className="fa-solid fa-comment-dots"></i> Give Feedback
        </button>
        <div className="container">
          <div className="breadcrumb">Home <i className="fa-solid fa-chevron-right"></i> <span>Events</span></div>
          <h1>Events &amp; Programmes</h1>
          <p>Events are at the heart of the Federation of Indian Professionals (FIP), bringing together finance, legal, and business professionals through conferences, seminars, workshops, networking sessions, leadership forums, and community initiatives. Every event is designed to inspire learning, encourage meaningful connections, and create opportunities for collaboration, professional excellence, and collective growth.</p>
        </div>
      </div>

      {/* ── UPCOMING EVENTS ── */}
      <section className="section" id="upcoming-events">
        <div className="container">
          <div className="shflex" style={{ marginBottom: '32px' }}>
            <div>
              <span className="eyebrow">Upcoming</span>
              <h2 className="section-heading">Upcoming <span>Events</span></h2>
              <p className="section-sub">FIP hosts physical meet-ups, heritage visits, webinars, and multi-city summits.</p>
            </div>
          </div>

          {loading ? (
            <div style={{ textAlign: 'center', padding: '60px', color: 'var(--text-muted)' }}>
              <i className="fa-solid fa-spinner fa-spin" style={{ fontSize: '28px', display: 'block', marginBottom: '12px', color: 'var(--orange)' }}></i>
              Loading events…
            </div>
          ) : events.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '60px', color: 'var(--text-muted)' }}>
              <i className="fa-solid fa-calendar-xmark" style={{ fontSize: '36px', display: 'block', marginBottom: '12px', opacity: .3 }}></i>
              No upcoming events right now. Check back soon!
            </div>
          ) : (
            <div className="event-grid">
              {events.filter(ev => !ev.is_private || profile?.role === 'admin' || profile?.is_admin || profile?.membership_status === 'Active' || profile?.account_type === 'fip_member').map(ev => {
                const ts = TYPE_STYLE[ev.event_type] || TYPE_STYLE.Physical;
                const dl = daysLeft(ev.event_date, ev.event_end_date);
                return (
                  <div className="ev-card" key={ev.id}>
                    {ev.image_url ? (
                      <div className="ev-card-banner">
                        <img src={ev.image_url} alt={ev.title}
                          onError={e => e.target.closest('.ev-card-banner').style.display = 'none'} />
                      </div>
                    ) : <div className="ev-card-accent" />}

                    <div className="ev-card-body">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                        <div className="ev-datestamp">
                          <div className="ev-datestamp-box">
                            <span className="ev-datestamp-day">{ev.event_date ? new Date(ev.event_date).getDate() : '—'}</span>
                            <span className="ev-datestamp-month">{ev.event_date ? new Date(ev.event_date).toLocaleDateString('en-IN', { month: 'short' }) : ''}</span>
                          </div>
                          <div className="ev-datestamp-text">
                            <strong>{formatDateRange(ev.event_date, ev.event_end_date)}</strong>
                            {ev.event_time && <><br />{ev.event_time}</>}
                          </div>
                        </div>
                        {dl && <span style={{ fontSize: '10.5px', fontWeight: 700, color: 'var(--orange)', background: 'var(--orange-pale)', border: '1px solid #F5C4A8', padding: '3px 10px', borderRadius: '20px', whiteSpace: 'nowrap' }}>{dl}</span>}
                      </div>

                      <div className="ev-card-title">{ev.title}</div>
                      <div className="ev-card-desc">{ev.description}</div>

                      {ev.tags?.length > 0 && (
                        <div className="ev-tag-row">
                          {ev.tags.map((t, i) => <span key={i} className="ev-tag">{t}</span>)}
                        </div>
                      )}

                      <div className="ev-meta-row">
                        <span className={`ev-meta-chip ${ts.cls}`}>
                          <i className={`fa-solid ${ts.icon}`}></i> {ev.event_type}
                          {ev.city && ` · ${ev.city}`}
                        </span>
                        {ev.is_private && (
                          <span className="ev-meta-chip" style={{ background: 'rgba(242,101,34,0.1)', color: 'var(--orange)', border: '1px solid rgba(242,101,34,0.3)' }}>
                            <i className="fa-solid fa-lock"></i> Members Only
                          </span>
                        )}
                        {!ev.is_private && ev.members_only_registration && (
                          <span className="ev-meta-chip" style={{ background: 'rgba(242,101,34,0.1)', color: 'var(--orange)', border: '1px solid rgba(242,101,34,0.3)' }}>
                            <i className="fa-solid fa-user-lock"></i> Registration for FIP Members Only
                          </span>
                        )}
                        {ev.capacity && (
                          <span className="ev-meta-note">
                            <i className="fa-solid fa-users" style={{ marginRight: '4px' }}></i>
                            {(ev.registered_count || 0) >= (ev.capacity || 999999)
                              ? 'Fully booked'
                              : (profile?.role === 'admin' || profile?.is_admin)
                                ? `${ev.registered_count || 0}/${ev.capacity} seats filled`
                                : null}
                          </span>
                        )}
                      </div>

                      {(() => {
                        const hasDual = ev.price_member != null || ev.price_non_member != null;
                        if (hasDual) {
                          const pMember = Number(ev.price_member || 0);
                          const pNonMember = Number(ev.price_non_member || 0);
                          if (pMember === 0 && pNonMember === 0) {
                            return (
                              <div className="ev-price-block">
                                {ev.members_only_registration
                                  ? <span className="ev-price-free" style={{ color: 'var(--orange)' }}><i className="fa-solid fa-user-lock"></i> This event is available for FIP Members only</span>
                                  : <span className="ev-price-free"><i className="fa-solid fa-circle-check"></i> Free for everyone</span>}
                              </div>
                            );
                          }
                          return (
                            <div className="ev-price-block">
                              <div className="ev-price-tiers">
                                <div className="ev-price-tier">
                                  <div className="ev-price-tier-label">FIP Members</div>
                                  <div className="ev-price-tier-amt">₹{pMember.toLocaleString('en-IN')} <small>+18% GST</small></div>
                                </div>
                                <div className="ev-price-tier">
                                  <div className="ev-price-tier-label">Non-FIP Members</div>
                                  <div className="ev-price-tier-amt">₹{pNonMember.toLocaleString('en-IN')} <small>+18% GST</small></div>
                                </div>
                              </div>
                            </div>
                          );
                        }
                        return (
                          <div className="ev-price-block">
                            {ev.members_only_registration
                              ? <span className="ev-price-free" style={{ color: 'var(--orange)' }}><i className="fa-solid fa-user-lock"></i> This event is available for FIP Members only</span>
                              : ev.is_free
                                ? <span className="ev-price-free"><i className="fa-solid fa-circle-check"></i> Free to attend</span>
                                : <span className="ev-price-single">₹{ev.price}</span>}
                          </div>
                        );
                      })()}

                      {(() => {
                        const isFull = ev.capacity && (ev.registered_count || 0) >= ev.capacity;
                        const isReg = registeredEventIds.has(ev.id);
                        const evPrice = getEventPrice(ev, isFipMember);
                        const isAdminUser = profile?.role === 'admin' || profile?.is_admin;
                        const isActiveMemberForGate = profile?.membership_status === 'Active' || profile?.account_type === 'fip_member';
                        // Registration is member-restricted and this viewer
                        // isn't one — show a distinct state pointing at
                        // membership instead of opening a form they'd be
                        // rejected from at the last step anyway. Uses the
                        // same broader membership check as the actual
                        // submit-time validation, not the narrower
                        // isFipMember used for pricing elsewhere on this
                        // page — keeps this button and the real enforcement
                        // in agreement.
                        const blockedNonMember = ev.members_only_registration && !isActiveMemberForGate && !isAdminUser;
                        const isPaused = ev.status === 'paused';
                        return (
                          <button
                            className="ev-card-cta"
                            style={{
                              background: isReg ? 'var(--green)' : (isFull || blockedNonMember || isPaused) ? '#6B7280' : evPrice > 0 ? 'var(--orange)' : 'var(--blue)',
                              color: '#fff',
                              cursor: (isReg || isFull || blockedNonMember || isPaused) ? (blockedNonMember ? 'pointer' : 'default') : 'pointer',
                              opacity: (isFull || blockedNonMember || isPaused) && !isReg ? 0.85 : 1,
                            }}
                            onClick={() => {
                              if (isReg || isFull || isPaused) return;
                              if (blockedNonMember) { navigate('/membership'); return; }
                              if (!user && !ev.allow_guest_registration) {
                                showToast('Please log in to register for this event.', true);
                                openModal('login');
                                return;
                              }
                              openRsvp(ev);
                            }}>
                            {isReg
                              ? <><i className="fa-solid fa-circle-check"></i> Already Registered</>
                              : isPaused
                                ? <><i className="fa-solid fa-pause"></i> Registration Paused</>
                                : isFull
                                  ? <><i className="fa-solid fa-ban"></i> Fully Booked</>
                                  : blockedNonMember
                                    ? <><i className="fa-solid fa-user-lock"></i> Members Only — Join FIP</>
                                    : evPrice > 0
                                      ? <><i className="fa-solid fa-lock"></i> Register Now</>
                                      : <><i className="fa-solid fa-calendar-check"></i> Register Now</>
                            }
                          </button>
                        );
                      })()}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* ── RECENT HIGHLIGHTS ── */}
      <section className="section section-alt">
        <div className="container">
          <div className="shflex" style={{ marginBottom: '32px' }}>
            <div>
              <span className="eyebrow">Recent Highlights</span>
              <h2 className="section-heading">Past <span>Events</span></h2>
              <p className="section-sub">Explore highlights from our recent events that brought together distinguished speakers, industry leaders, and professionals from across the country. These moments reflect FIP's commitment to knowledge sharing, networking, and creating lasting professional impact.</p>
            </div>
          </div>
          <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--text-muted)' }}>
            <i className="fa-solid fa-images" style={{ fontSize: '36px', display: 'block', marginBottom: '12px', opacity: .3 }}></i>
            <p style={{ fontSize: '14px' }}>Event highlights and photo galleries coming soon.</p>
          </div>
        </div>
      </section>


      {/* ══════════════════════════════════
          REGISTRATION MODAL
      ══════════════════════════════════ */}
      {rsvpOpen && (
        <div className="modal-overlay">
          <div className="modal-box" onClick={e => e.stopPropagation()} style={{ maxWidth: '560px' }}>
            {!submitting && (
              <button className="modal-close" onClick={() => setRsvpOpen(null)}>&#x2715;</button>
            )}

            {submitted ? (
              /* ── Under Review ── */
              <div style={{ textAlign: 'center', padding: '24px 8px' }}>
                <div style={{ width: '68px', height: '68px', borderRadius: '50%', background: '#FEF3C7', border: '2px solid #B45309', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 18px', fontSize: '26px', color: '#B45309' }}>
                  <i className="fa-solid fa-clock"></i>
                </div>
                <div className="modal-title">Registration Received — Under Review</div>
                <p style={{ fontSize: '14px', color: 'var(--text-muted)', lineHeight: 1.7, marginBottom: '8px' }}>
                  Your registration for <strong>{rsvpOpen.title}</strong> has been received and is currently under review.
                  You'll receive a confirmation email once it's approved.
                </p>
                <button className="btn btn-outline-blue btn-sm" onClick={() => setRsvpOpen(null)}>Close</button>
              </div>
            ) : (
              <>
                {/* ── Event info ── */}
                <div style={{ background: 'var(--blue-pale)', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', padding: '14px 16px', marginBottom: '20px' }}>
                  <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--blue)', marginBottom: '4px' }}>{rsvpOpen.title}</div>
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)', display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                    <span><i className="fa-regular fa-calendar" style={{ marginRight: '4px' }}></i>{formatDateRange(rsvpOpen.event_date, rsvpOpen.event_end_date)}</span>
                    {rsvpOpen.event_time && <span><i className="fa-regular fa-clock" style={{ marginRight: '4px' }}></i>{rsvpOpen.event_time}</span>}
                    {rsvpOpen.venue && <span><i className="fa-solid fa-location-dot" style={{ marginRight: '4px' }}></i>{rsvpOpen.venue}</span>}
                  </div>
                </div>

                <div className="modal-title" style={{ marginBottom: '4px' }}>Register for this Event</div>
                <p style={{ fontSize: '13px', color: 'var(--text-muted)', marginBottom: '10px' }}>
                  Fields marked * are required.
                </p>

                {!user && (
                  <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '14px' }}>
                    You're registering as a guest.{' '}
                    <span style={{ color: 'var(--orange)', fontWeight: 700, cursor: 'pointer' }}
                      onClick={() => { setRsvpOpen(null); openModal('login'); }}>
                      Log in
                    </span>{' '}if you have an FIP account.
                  </p>
                )}

                {/* Paid event pricing banner */}
                {effectiveEventPrice > 0 && (
                  <div style={{ background: 'linear-gradient(135deg,#FFF5E6,#FFE8CC)', border: '2px solid var(--orange)', borderRadius: '10px', padding: '14px 16px', marginBottom: '18px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                      <span style={{ fontSize: '13px', fontWeight: 600, color: '#92400E' }}>
                        Event Registration Fee{isFipMember ? ' (Member price)' : ''}
                      </span>
                      <span style={{ fontSize: '20px', fontWeight: 900, color: 'var(--orange)' }}>
                        ₹{Number(effectiveEventPrice).toLocaleString('en-IN')}
                      </span>
                    </div>
                    <div style={{ fontSize: '11px', color: '#92400E', display: 'flex', alignItems: 'center', gap: '5px' }}>
                      <i className="fa-solid fa-lock" style={{ color: 'var(--orange)' }}></i>
                      Fill your details below then you'll be redirected to secure payment via Razorpay.
                    </div>
                  </div>
                )}

                <form onSubmit={handleRsvpSubmit}>
                  <div className="form-row">
                    <div className="form-group">
                      <label className="form-label">Full Name *</label>
                      <input className="form-input" name="full_name" type="text"
                        placeholder="Your full name"
                        value={form.full_name} onChange={handleChange} required />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Email *</label>
                      <input className="form-input" name="email" type="email"
                        placeholder="you@example.com"
                        value={form.email} onChange={handleChange} required />
                    </div>
                  </div>

                  <div className="form-row">
                    <div className="form-group">
                      <label className="form-label">Mobile No. *</label>
                      <input className="form-input" name="phone" type="tel"
                        placeholder="+91 XXXXX XXXXX" required
                        value={form.phone} onChange={handleChange} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Profession *</label>
                      {(rsvpOpen?.allowed_professions || []).length === 1 ? (
                        // Locked to the event's restriction — this is the actual
                        // fix for allowed_professions never being enforced: the
                        // field can't be anything else in the first place,
                        // rather than trusting a free-choice input.
                        <input className="form-input" type="text" disabled
                          value={form.profession}
                          style={{ background: 'var(--off-white)', color: 'var(--text-muted)', cursor: 'not-allowed' }} />
                      ) : (
                        <select className="form-select" name="profession" required
                          value={form.profession} onChange={handleChange}>
                          <option value="">Select…</option>
                          {(((rsvpOpen?.allowed_professions || []).length > 0)
                            ? rsvpOpen.allowed_professions
                            : ['Chartered Accountant', 'Company Secretary', 'Cost Accountant', 'Advocate', 'Student', 'Other']
                          ).map(p => <option key={p} value={p}>{p}</option>)}
                        </select>
                      )}
                    </div>
                  </div>

                  {form.profession === 'Chartered Accountant' && (
                    <div className="form-row">
                      <div className="form-group">
                        <label className="form-label">ICAI Membership Number *</label>
                        <input className="form-input" name="icai_membership_no" type="text"
                          placeholder="e.g. 123456" required
                          value={form.icai_membership_no} onChange={handleChange} />
                      </div>
                    </div>
                  )}

                  {/* GST Invoice section */}
                  <div className="form-group">
                    <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', padding: '12px 14px', background: 'var(--blue-pale)', border: '1px solid #C0CDE8', borderRadius: 'var(--radius-md)' }}>
                      <input type="checkbox" checked={form.wants_gst}
                        onChange={e => setForm(f => ({ ...f, wants_gst: e.target.checked }))}
                        style={{ width: '16px', height: '16px', accentColor: 'var(--blue)', flexShrink: 0 }} />
                      <div>
                        <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--blue)' }}>
                          <i className="fa-solid fa-file-invoice" style={{ marginRight: '6px', color: 'var(--orange)' }}></i>
                          I need a GST Invoice
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px' }}>
                          A tax invoice will be sent to your email for business reimbursement
                        </div>
                      </div>
                    </label>
                    {form.wants_gst && (
                      <div style={{ marginTop: '12px', padding: '14px', background: '#F7F9FC', border: '1px solid var(--border)', borderRadius: '8px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        <div className="form-group" style={{ margin: 0 }}>
                          <label className="form-label">GSTIN (GST Number) *</label>
                          <input className="form-input" type="text" placeholder="e.g. 07AABCU9603R1ZV"
                            value={form.gst_number} onChange={e => setForm(f => ({ ...f, gst_number: e.target.value.toUpperCase() }))}
                            style={{ textTransform: 'uppercase', letterSpacing: '.5px' }} />
                        </div>
                        <div className="form-group" style={{ margin: 0 }}>
                          <label className="form-label">Company / Firm Name *</label>
                          <input className="form-input" type="text" placeholder="Registered business name"
                            value={form.gst_company_name} onChange={e => setForm(f => ({ ...f, gst_company_name: e.target.value }))} />
                        </div>
                        <div className="form-group" style={{ margin: 0 }}>
                          <label className="form-label">Registered Address *</label>
                          <textarea className="form-input" rows={2} placeholder="Full registered address with PIN code"
                            value={form.gst_address} onChange={e => setForm(f => ({ ...f, gst_address: e.target.value }))}
                            style={{ resize: 'none' }} />
                        </div>
                      </div>
                    )}
                  </div>


                  <button type="submit" className="btn btn-primary" style={{ width: '100%', justifyContent: 'center', marginTop: '4px' }} disabled={submitting}>
                    {submitting
                      ? <><i className="fa-solid fa-spinner fa-spin"></i> Registering…</>
                      : <><i className="fa-solid fa-calendar-check"></i> Confirm RSVP</>
                    }
                  </button>
                  <p style={{ textAlign: 'center', fontSize: '11px', color: 'var(--text-light)', marginTop: '10px' }}>
                    <i className="fa-solid fa-lock" style={{ marginRight: '4px', color: 'var(--green)' }}></i>
                    Your details are secure and will only be used for this event.
                  </p>
                </form>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
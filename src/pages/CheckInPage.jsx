import { useState, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useApp } from '../context/AppContext.jsx';

// Landing page for the event-day email: /checkin?event=<id>
// Public route (so a logged-out visitor sees a sign-in prompt instead of being
// bounced to the home page); the actual check-in needs a logged-in user with a
// registration for the event, and the DB trigger enforces event-day + range.

function distanceMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000, toRad = d => d * Math.PI / 180;
    const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export default function CheckInPage() {
    const { user, loading: authLoading } = useAuth();
    const { showToast, openModal } = useApp();
    const [params] = useSearchParams();
    const eventId = params.get('event');

    const [loading, setLoading] = useState(true);
    const [event, setEvent] = useState(null);
    const [rsvp, setRsvp] = useState(null);
    const [problem, setProblem] = useState('');       // blocking message
    const [stage, setStage] = useState('ready');  // ready | locating | ok | too_far | error | done
    const [geo, setGeo] = useState(null);
    const [errorMsg, setErrorMsg] = useState('');
    const [confirming, setConfirming] = useState(false);

    useEffect(() => {
        if (authLoading) return;
        if (!eventId) { setProblem('This check-in link is missing its event.'); setLoading(false); return; }
        if (!user) { setLoading(false); return; }
        let cancelled = false;
        (async () => {
            setLoading(true);
            const { data: ev } = await supabase.from('events')
                .select('id,title,event_date,event_end_date,event_time,venue,location,city,venue_lat,venue_lng,checkin_radius_meters')
                .eq('id', eventId).maybeSingle();
            if (cancelled) return;
            if (!ev) { setProblem('We could not find this event.'); setLoading(false); return; }
            setEvent(ev);

            let q = supabase.from('event_rsvps')
                .select('id,status,attended,checked_in_at').eq('event_id', eventId).neq('status', 'cancelled');
            q = user.email ? q.or(`user_id.eq.${user.id},email.ilike.${user.email}`) : q.eq('user_id', user.id);
            const { data: rows } = await q;
            if (cancelled) return;
            const mine = (rows || [])[0];
            if (!mine) setProblem("We couldn't find a registration for this event under your account. Please log in with the account you registered with.");
            else { setRsvp(mine); if (mine.attended) setStage('done'); }
            setLoading(false);
        })();
        return () => { cancelled = true; };
    }, [user, authLoading, eventId]);

    const todayInRange = (ev) => {
        const s = new Date(ev.event_date); s.setHours(0, 0, 0, 0);
        const e = new Date(ev.event_end_date || ev.event_date); e.setHours(23, 59, 59, 999);
        const now = new Date(); return now >= s && now <= e;
    };

    const verifyLocation = () => {
        if (!navigator.geolocation) { setStage('error'); setErrorMsg('Your browser does not support location services.'); return; }
        setStage('locating');
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                const { latitude, longitude } = pos.coords;
                const dist = distanceMeters(latitude, longitude, Number(event.venue_lat), Number(event.venue_lng));
                const radius = event.checkin_radius_meters || 300;
                setGeo({ lat: latitude, lng: longitude, distance: dist, radius });
                setStage(dist <= radius ? 'ok' : 'too_far');
            },
            (err) => {
                setStage('error');
                setErrorMsg(err.code === 1 ? 'Location permission denied — please allow location access and try again.' : 'Could not get your location: ' + err.message);
            },
            { enableHighAccuracy: true, timeout: 15000 }
        );
    };

    const confirmCheckIn = async () => {
        if (!geo || stage !== 'ok') return;
        setConfirming(true);
        const { data, error } = await supabase.from('event_rsvps').update({
            attended: true,
            checked_in_at: new Date().toISOString(),
            checkin_lat: geo.lat, checkin_lng: geo.lng,
            checkin_distance_meters: Math.round(geo.distance),
        }).eq('id', rsvp.id).select('id');
        setConfirming(false);
        if (error) { showToast('Check-in failed: ' + error.message, true); return; }
        if (!data?.length) { showToast('Check-in could not be saved. Please log in with the account you registered with.', true); return; }
        setStage('done'); showToast('Checked in! 🎉');
    };

    const card = { background: '#fff', borderRadius: '16px', maxWidth: '460px', width: '100%', padding: '30px 26px', boxShadow: '0 10px 40px rgba(26,60,110,0.12)', border: '1px solid var(--border)' };
    const btn = (bg) => ({ flex: 1, background: bg, color: '#fff', border: 'none', borderRadius: '10px', padding: '13px', fontWeight: 700, fontSize: '14px', cursor: 'pointer' });

    let body;
    if (loading || authLoading) {
        body = <div style={{ textAlign: 'center', padding: '30px 0' }}><i className="fa-solid fa-spinner fa-spin" style={{ fontSize: '26px', color: 'var(--orange)' }}></i></div>;
    } else if (problem) {
        body = (<div style={{ textAlign: 'center' }}>
            <i className="fa-solid fa-circle-info" style={{ fontSize: '30px', color: 'var(--orange)', marginBottom: '12px', display: 'block' }}></i>
            <p style={{ fontSize: '14px', color: 'var(--text-muted)', lineHeight: 1.6, marginBottom: '18px' }}>{problem}</p>
            <Link to="/events" className="btn btn-secondary btn-sm">Browse Events</Link></div>);
    } else if (!user) {
        body = (<div style={{ textAlign: 'center' }}>
            <i className="fa-solid fa-user-lock" style={{ fontSize: '30px', color: 'var(--blue)', marginBottom: '12px', display: 'block' }}></i>
            <div style={{ fontSize: '18px', fontWeight: 800, color: 'var(--blue)', marginBottom: '6px' }}>Log in to check in</div>
            <p style={{ fontSize: '13.5px', color: 'var(--text-muted)', lineHeight: 1.6, marginBottom: '20px' }}>Please log in with the account you used to register for the event.</p>
            <button onClick={() => openModal('login')} style={{ ...btn('var(--orange)'), width: '100%' }}>Log In</button></div>);
    } else {
        const where = event.venue || event.location || event.city;
        const canToday = todayInRange(event);
        const noCoords = event.venue_lat == null || event.venue_lng == null;
        body = (<>
            <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--orange)', letterSpacing: '1px', textTransform: 'uppercase', marginBottom: '6px' }}>Event Check-In</div>
            <div style={{ fontSize: '20px', fontWeight: 800, color: 'var(--blue)', marginBottom: '6px' }}>{event.title}</div>
            <div style={{ fontSize: '13px', color: 'var(--text-muted)', marginBottom: '20px', lineHeight: 1.7 }}>
                {event.event_time && <div><i className="fa-regular fa-clock"></i> {event.event_time}</div>}
                {where && <div><i className="fa-solid fa-location-dot"></i> {where}</div>}
            </div>

            {stage === 'done' ? (
                <div style={{ background: 'var(--green-pale)', border: '1px solid #9ADDC3', borderRadius: '12px', padding: '20px', textAlign: 'center' }}>
                    <i className="fa-solid fa-circle-check" style={{ color: 'var(--green)', fontSize: '34px', display: 'block', marginBottom: '8px' }}></i>
                    <div style={{ fontWeight: 800, color: '#166534', fontSize: '16px' }}>You're checked in!</div>
                    <div style={{ fontSize: '12.5px', color: '#166534', marginTop: '4px' }}>Your attendance has been recorded. Enjoy the event.</div>
                </div>
            ) : noCoords ? (
                <p style={{ fontSize: '13.5px', color: 'var(--text-muted)' }}>Location check-in isn't enabled for this event. Please mark attendance with the organisers.</p>
            ) : !canToday ? (
                <p style={{ fontSize: '13.5px', color: '#92400E', background: '#FEF3E2', border: '1px solid #F5C98E', borderRadius: '10px', padding: '12px 14px' }}>Check-in is only open on the day of the event.</p>
            ) : stage === 'locating' ? (
                <div style={{ textAlign: 'center', padding: '18px 0' }}><i className="fa-solid fa-spinner fa-spin" style={{ fontSize: '24px', color: 'var(--orange)', display: 'block', marginBottom: '10px' }}></i>Getting your location…</div>
            ) : stage === 'error' ? (<>
                <p style={{ fontSize: '13px', color: '#B91C1C', marginBottom: '14px' }}>{errorMsg}</p>
                <button onClick={verifyLocation} style={{ ...btn('var(--blue)'), width: '100%' }}><i className="fa-solid fa-rotate-right"></i> Try Again</button></>
            ) : (stage === 'ok' || stage === 'too_far') && geo ? (<>
                <div style={{ background: stage === 'ok' ? 'var(--green-pale)' : '#FEF3E2', border: `1px solid ${stage === 'ok' ? '#9ADDC3' : '#F5C98E'}`, borderRadius: '10px', padding: '12px 14px', marginBottom: '14px', fontSize: '13px', fontWeight: 700, color: stage === 'ok' ? '#166534' : '#92400E' }}>
                    {stage === 'ok' ? `You're at the venue — ${Math.round(geo.distance)}m away, within range.` : `About ${Math.round(geo.distance)}m away — you need to be within ${geo.radius}m.`}
                </div>
                <iframe title="map" style={{ width: '100%', height: '180px', border: '1px solid var(--border)', borderRadius: '10px', marginBottom: '14px' }}
                    src={`https://www.openstreetmap.org/export/embed.html?bbox=${geo.lng - 0.003}%2C${geo.lat - 0.003}%2C${geo.lng + 0.003}%2C${geo.lat + 0.003}&layer=mapnik&marker=${geo.lat}%2C${geo.lng}`}></iframe>
                {stage === 'ok'
                    ? <button onClick={confirmCheckIn} disabled={confirming} style={{ ...btn('var(--orange)'), width: '100%' }}>{confirming ? 'Checking in…' : <><i className="fa-solid fa-check"></i> Confirm Check-In</>}</button>
                    : <button onClick={verifyLocation} style={{ ...btn('var(--blue)'), width: '100%' }}><i className="fa-solid fa-rotate-right"></i> Refresh Location</button>}
            </>) : (<>
                <p style={{ fontSize: '13.5px', color: 'var(--text-muted)', lineHeight: 1.6, marginBottom: '16px' }}>Tap below to verify you're at the venue. Your browser will ask for location access.</p>
                <button onClick={verifyLocation} style={{ ...btn('var(--orange)'), width: '100%' }}><i className="fa-solid fa-location-dot"></i> Check In Now</button></>)}
        </>);
    }

    return (
        <div style={{ minHeight: '70vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '110px 16px 50px', background: 'var(--bg, #F7F9FC)' }}>
            <div style={card}>{body}</div>
        </div>
    );
}
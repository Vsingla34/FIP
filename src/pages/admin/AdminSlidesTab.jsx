import * as React from 'react';
import { BUILTIN_KEY, MIN_SECONDS, MAX_SECONDS, readBuiltins, sortSlides, toOrder, toSeconds } from '../../lib/heroSlides.js';

const SLIDE_ACTIONS = ['join', 'courses', 'events', 'webinars', 'committees', 'directory', 'about', 'membership'];
const emptySlide = { image_url: '', badge: '', title: '', subtitle: '', description: '', btn_label: '', btn_action: 'join', tag: '', sort_order: '', duration_seconds: '', is_active: true };

const BUILTINS = [
  { type: 'exec', key: 'exec', title: 'Executive Committee', icon: 'fa-users' },
  { type: 'hero', key: 'hero', title: 'Main FIP Hero', icon: 'fa-shield-halved' },
];

const sqlHint = (msg) => msg.includes('duration_seconds')
  ? 'Run hero_slide_duration.sql in Supabase first.' : 'Error: ' + msg;

/* Small number box that saves when you leave it or press Enter */
function NumberBox({ label, value, min, max, onSave }) {
  const [draft, setDraft] = React.useState(String(value));
  React.useEffect(() => { setDraft(String(value)); }, [value]);
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '10px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', flexShrink: 0 }}>
      {label}
      <input className="form-input" type="number" min={min} max={max} value={draft}
        style={{ width: '72px', padding: '6px 8px', fontSize: '13px' }}
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        onBlur={() => {
          if (Number(draft) > 0 && Number(draft) !== value) onSave(Number(draft));
          setDraft(String(value));
        }} />
    </label>
  );
}

export default function AdminSlidesTab({
  editingSlideId, setEditingSlideId, slideForm, setSlideForm,
  slideSaving, setSlideSaving, supabase, showToast, setSlides, slides, slidesLoading,
}) {
  const [builtins, setBuiltins] = React.useState(() => readBuiltins(null));
  React.useEffect(() => {
    supabase.from('site_settings').select('value').eq('key', BUILTIN_KEY).maybeSingle()
      .then(({ data }) => setBuiltins(readBuiltins(data?.value)));
  }, [supabase]);

  // Everything on the home page slider, in the order visitors see it
  const rows = sortSlides([
    ...BUILTINS.map(b => ({ ...b, ...builtins[b.key], builtin: true, is_active: true })),
    ...slides.map(s => ({
      ...s, type: 'image', key: s.id,
      order: toOrder(s.sort_order, 999), duration: toSeconds(s.duration_seconds)
    })),
  ]);
  const nextOrder = Math.max(0, ...rows.map(r => r.order)) + 1;

  const saveRow = async (row, field, raw) => {
    const value = field === 'order' ? toOrder(raw, row.order) : toSeconds(raw, row.duration);
    if (row.builtin) {
      const next = { ...builtins, [row.key]: { ...builtins[row.key], [field]: value } };
      const { error } = await supabase.from('site_settings').upsert(
        { key: BUILTIN_KEY, value: next, updated_at: new Date().toISOString() },
        { onConflict: 'key' }
      );
      if (error) { showToast('Error: ' + error.message, true); return; }
      setBuiltins(next);
    } else {
      const column = field === 'order' ? 'sort_order' : 'duration_seconds';
      const { data, error } = await supabase.from('slides').update({ [column]: value }).eq('id', row.id).select();
      if (error) { showToast(sqlHint(error.message), true); return; }
      if (!data?.length) { showToast('Not saved — no permission to edit this slide.', true); return; }
      setSlides(prev => prev.map(x => x.id === row.id ? data[0] : x));
    }
    showToast('Slide ' + (field === 'order' ? 'order' : 'duration') + ' saved!');
  };

  let shown = 0; // position among visible slides

  return (
    <div>
      <h2 className="admin-page-title">Hero Slides</h2>
      <p style={{ fontSize: '13px', color: 'var(--text-muted)', marginBottom: '24px' }}>
        Each slide has an order number (lowest shows first) and a duration in seconds.
        Change them in the list below. Add image slides with the form.
      </p>

      {/* ── Add / Edit Slide Form ── */}
      <div className="admin-form-card" style={{ marginBottom: '28px' }}>
        <div className="admin-form-title" style={{ marginBottom: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>
            <i className={`fa-solid ${editingSlideId ? 'fa-pen' : 'fa-plus-circle'}`} style={{ color: 'var(--orange)', marginRight: '8px' }}></i>
            {editingSlideId ? 'Edit Slide' : 'Add New Slide'}
          </span>
          {editingSlideId && (
            <button onClick={() => { setEditingSlideId(null); setSlideForm(emptySlide); }}
              style={{ fontSize: '12px', color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer' }}>
              ✕ Cancel Edit
            </button>
          )}
        </div>

        {/* Image URL + preview */}
        <div className="form-group" style={{ marginBottom: '12px' }}>
          <label className="form-label">Image URL <span style={{ color: 'var(--orange)' }}>*</span></label>
          <input className="form-input" placeholder="https://… or /image.jpg"
            value={slideForm.image_url}
            onChange={e => setSlideForm(f => ({ ...f, image_url: e.target.value }))} />
          {slideForm.image_url && (
            <div style={{ marginTop: '10px', borderRadius: '10px', overflow: 'hidden', height: '140px', background: '#000' }}>
              <img src={slideForm.image_url} alt="preview" onError={e => e.target.style.display = 'none'}
                style={{ width: '100%', height: '100%', objectFit: 'cover', opacity: .85 }} />
            </div>
          )}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '12px' }}>
          <div className="form-group">
            <label className="form-label">Badge text <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>(top label)</span></label>
            <input className="form-input" placeholder="e.g. Community Events"
              value={slideForm.badge}
              onChange={e => setSlideForm(f => ({ ...f, badge: e.target.value }))} />
          </div>
          <div className="form-group">
            <label className="form-label">Tag <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>(small pill)</span></label>
            <input className="form-input" placeholder="e.g. Coming Soon"
              value={slideForm.tag}
              onChange={e => setSlideForm(f => ({ ...f, tag: e.target.value }))} />
          </div>
        </div>

        <div className="form-group" style={{ marginBottom: '12px' }}>
          <label className="form-label">Title <span style={{ color: 'var(--orange)' }}>*</span></label>
          <input className="form-input" placeholder="Main headline for this slide"
            value={slideForm.title}
            onChange={e => setSlideForm(f => ({ ...f, title: e.target.value }))} />
        </div>

        <div className="form-group" style={{ marginBottom: '12px' }}>
          <label className="form-label">Subtitle</label>
          <input className="form-input" placeholder="Sub-headline line"
            value={slideForm.subtitle}
            onChange={e => setSlideForm(f => ({ ...f, subtitle: e.target.value }))} />
        </div>

        <div className="form-group" style={{ marginBottom: '12px' }}>
          <label className="form-label">Description</label>
          <textarea className="form-textarea" rows={3} placeholder="Short description shown on the slide"
            value={slideForm.description}
            onChange={e => setSlideForm(f => ({ ...f, description: e.target.value }))}
            style={{ minHeight: '70px' }} />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: '12px', marginBottom: '20px' }}>
          <div className="form-group">
            <label className="form-label">Button Label</label>
            <input className="form-input" placeholder="e.g. Join FIP"
              value={slideForm.btn_label}
              onChange={e => setSlideForm(f => ({ ...f, btn_label: e.target.value }))} />
          </div>
          <div className="form-group">
            <label className="form-label">Button Action</label>
            <select className="form-select" value={slideForm.btn_action}
              onChange={e => setSlideForm(f => ({ ...f, btn_action: e.target.value }))}>
              {SLIDE_ACTIONS.map(a => <option key={a} value={a}>{a}</option>)}
            </select>
          </div>
          <div className="form-group">
            <label className="form-label">Order No.</label>
            <input className="form-input" type="number" min="1" placeholder={`Last (${nextOrder})`}
              value={slideForm.sort_order || ''}
              onChange={e => setSlideForm(f => ({ ...f, sort_order: e.target.value }))} />
          </div>
          <div className="form-group">
            <label className="form-label">Duration (sec)</label>
            <input className="form-input" type="number" min={MIN_SECONDS} max={MAX_SECONDS} placeholder="5"
              value={slideForm.duration_seconds || ''}
              onChange={e => setSlideForm(f => ({ ...f, duration_seconds: e.target.value }))} />
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
          <button className="btn btn-primary"
            disabled={slideSaving || !slideForm.image_url.trim() || !slideForm.title.trim()}
            onClick={async () => {
              setSlideSaving(true);
              const payload = {
                image_url: slideForm.image_url.trim(), badge: slideForm.badge.trim() || null,
                title: slideForm.title.trim(), subtitle: slideForm.subtitle.trim() || null,
                description: slideForm.description.trim() || null, btn_label: slideForm.btn_label.trim() || null,
                btn_action: slideForm.btn_action, tag: slideForm.tag.trim() || null,
                sort_order: toOrder(slideForm.sort_order, nextOrder),
                duration_seconds: toSeconds(slideForm.duration_seconds),
              };
              if (editingSlideId) {
                const { data, error } = await supabase.from('slides').update(payload).eq('id', editingSlideId).select();
                setSlideSaving(false);
                if (error) { showToast(sqlHint(error.message), true); return; }
                setSlides(prev => prev.map(s => s.id === editingSlideId ? data[0] : s));
                setEditingSlideId(null); setSlideForm(emptySlide); showToast('Slide updated!');
              } else {
                const { data, error } = await supabase.from('slides').insert([{ ...payload, is_active: true }]).select();
                setSlideSaving(false);
                if (error) { showToast(sqlHint(error.message), true); return; }
                setSlides(prev => [...prev, data[0]]);
                setSlideForm(emptySlide); showToast('Slide added!');
              }
            }}>
            {slideSaving
              ? <><i className="fa-solid fa-spinner fa-spin"></i> Saving…</>
              : editingSlideId
                ? <><i className="fa-solid fa-check"></i> Update Slide</>
                : <><i className="fa-solid fa-plus"></i> Add Slide</>}
          </button>
          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: 'var(--text-muted)', cursor: 'pointer' }}>
            <input type="checkbox" checked={slideForm.is_active}
              onChange={e => setSlideForm(f => ({ ...f, is_active: e.target.checked }))} />
            Active (visible on homepage)
          </label>
        </div>
      </div>

      {/* ── Existing Slides List ── */}
      <div className="admin-form-card">
        <div className="admin-form-title" style={{ marginBottom: '16px' }}>
          Current Slides
          <span style={{ fontSize: '12px', fontWeight: 400, color: 'var(--text-muted)', marginLeft: '8px' }}>
            ({rows.length} slides, in home page order)
          </span>
        </div>

        {slidesLoading ? (
          <div style={{ textAlign: 'center', padding: '40px', color: 'var(--text-muted)' }}>
            <i className="fa-solid fa-spinner fa-spin" style={{ fontSize: '22px', display: 'block', marginBottom: '8px' }}></i>
            Loading slides…
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {rows.map((s) => (
              <div key={s.key} style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', background: 'var(--off-white)', borderRadius: '10px', padding: '12px 14px', border: '1px solid var(--border)' }}>

                {/* Thumbnail */}
                <div style={{ width: '90px', height: '56px', borderRadius: '8px', overflow: 'hidden', flexShrink: 0, background: s.builtin ? 'var(--blue)' : '#111', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#FFD09B', fontSize: '20px' }}>
                  {s.builtin
                    ? <i className={`fa-solid ${s.icon}`}></i>
                    : <img src={s.image_url} alt={s.title}
                      onError={e => { e.target.style.display = 'none'; }}
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
                </div>

                {/* Info */}
                <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: '14px', color: 'var(--blue)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {s.is_active ? `${++shown}. ` : '— '}{s.title}
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '3px', display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                    {s.badge && <span><i className="fa-solid fa-tag" style={{ marginRight: '3px' }}></i>{s.badge}</span>}
                    {s.btn_action && <span><i className="fa-solid fa-arrow-pointer" style={{ marginRight: '3px' }}></i>{s.btn_action}</span>}
                    {s.builtin && <span>Built-in slide</span>}
                  </div>
                </div>

                <NumberBox label="Order" value={s.order} min={1} onSave={v => saveRow(s, 'order', v)} />
                <NumberBox label="Seconds" value={s.duration} min={MIN_SECONDS} max={MAX_SECONDS} onSave={v => saveRow(s, 'duration', v)} />

                {!s.builtin && <>
                  {/* Active toggle */}
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--text-muted)', cursor: 'pointer', flexShrink: 0 }}>
                    <input type="checkbox" checked={s.is_active}
                      onChange={async (e) => {
                        const checked = e.target.checked;
                        await supabase.from('slides').update({ is_active: checked }).eq('id', s.id);
                        setSlides(prev => prev.map(x => x.id === s.id ? { ...x, is_active: checked } : x));
                      }} />
                    {s.is_active ? 'Active' : 'Hidden'}
                  </label>

                  {/* Edit */}
                  <button
                    onClick={() => {
                      setEditingSlideId(s.id);
                      setSlideForm({
                        image_url: s.image_url || '',
                        badge: s.badge || '',
                        title: s.title || '',
                        subtitle: s.subtitle || '',
                        description: s.description || '',
                        btn_label: s.btn_label || '',
                        btn_action: s.btn_action || 'join',
                        tag: s.tag || '',
                        sort_order: s.sort_order || '',
                        duration_seconds: s.duration_seconds || 5,
                        is_active: s.is_active,
                      });
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    style={{ background: 'var(--blue-pale)', color: 'var(--blue)', border: '1px solid #C0CDE8', borderRadius: '8px', padding: '6px 10px', cursor: 'pointer', flexShrink: 0, fontSize: '13px' }}>
                    <i className="fa-solid fa-pen"></i>
                  </button>

                  {/* Delete */}
                  <button
                    onClick={async () => {
                      if (!window.confirm(`Delete slide "${s.title}"?`)) return;
                      await supabase.from('slides').delete().eq('id', s.id);
                      setSlides(prev => prev.filter(x => x.id !== s.id));
                    }}
                    style={{ background: '#FEE2E2', color: '#C0392B', border: '1px solid #F5BDBA', borderRadius: '8px', padding: '6px 10px', cursor: 'pointer', flexShrink: 0, fontSize: '13px' }}>
                    <i className="fa-solid fa-trash"></i>
                  </button>
                </>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
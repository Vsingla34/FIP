import { Link } from 'react-router-dom';
import '../styles/execSlide.css';

const getInitials = (name = '') =>
    name.split(' ').filter(w => w.length > 2).map(w => w[0]).join('').slice(0, 2).toUpperCase() || '?';

const toSlug = (name = '') =>
    name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// First hero slide: the Executive Committee.
// members: null while loading, otherwise [{ name, role, photo }].
// onLinkClick lets the slider swallow the click that follows a swipe/drag.
export default function ExecutiveSlide({ members, onLinkClick }) {
    return (
        <section className="exec-slide">
            <div className="exec-slide-inner">
                <div className="exec-eyebrow"><i className="fa-solid fa-crown"></i>&nbsp; Leadership</div>
                <h2 className="exec-title">Meet Our <em>Executive Committee</em></h2>
                <p className="exec-sub">The professionals leading the Federation of Indian Professionals.</p>

                <div className="exec-grid">
                    {(members || [null, null, null, null]).map((m, i) => m ? (
                        <Link key={m.name} to={`/member/${toSlug(m.name)}`} className="exec-card"
                            style={{ animationDelay: `${0.15 + i * 0.12}s` }}
                            draggable={false} onClick={onLinkClick}>
                            <span className="exec-photo">
                                {m.photo ? <img src={m.photo} alt={m.name} /> : getInitials(m.name)}
                            </span>
                            <span className="exec-name">{m.name}</span>
                            <span className="exec-role">{m.role}</span>
                        </Link>
                    ) : (
                        <span key={i} className="exec-card exec-card-loading" aria-hidden="true">
                            <span className="exec-photo"></span>
                        </span>
                    ))}
                </div>

                <Link to="/team" className="btn btn-outline-white exec-cta" draggable={false} onClick={onLinkClick}>
                    Meet the Full Team <i className="fa-solid fa-arrow-right"></i>
                </Link>
            </div>
        </section>
    );
}
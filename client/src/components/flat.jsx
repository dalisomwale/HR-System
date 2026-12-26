import { Link } from 'react-router';
import { ChevronRight } from 'lucide-react';

/*
 * The flat, open style (D148), tried on the Leave Home page first: no cards, boxes or shadows.
 * A page is a title, a row of plain figures, and blocks that are a small heading over a thin
 * line. Once approved these replace Section, KpiRow and Notice in components/ui.jsx.
 */

const cx = (...c) => c.filter(Boolean).join(' ');

/** A row of headline figures, no boxes. Wraps on narrow screens. */
export function Figures({ children }) {
  return <dl className="flat-figures">{children}</dl>;
}

/** One figure: a small label above a large number. `to` makes the whole figure a link. */
export function Figure({ label, value, unit, note, to, tone }) {
  const body = (
    <>
      <dt className="flat-figure-label">
        {label}
        {to && <ChevronRight aria-hidden className="flat-figure-arrow" />}
      </dt>
      <dd className={cx('flat-figure-value', tone && `is-${tone}`)}>
        {value}
        {unit && <span className="flat-figure-unit"> {unit}</span>}
      </dd>
      {note && <dd className="flat-figure-note">{note}</dd>}
    </>
  );
  return to ? (
    <Link to={to} className="flat-figure is-link">
      {body}
    </Link>
  ) : (
    <div className="flat-figure">{body}</div>
  );
}

/** A part of a page: a small heading over a thin line, with an optional link on the right. */
export function Block({ title, action, children, className }) {
  return (
    <section className={cx('flat-block', className)}>
      <div className="flat-block-head">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A link on the right of a block's heading. */
export function BlockLink({ to, children }) {
  return (
    <Link to={to} className="flat-block-link">
      {children}
    </Link>
  );
}

/** Things the person must do: one line each, marked by a thin orange bar, no box. */
export function Attention({ items }) {
  if (!items.length) return null;
  return (
    <ul className="flat-attention" aria-label="Needs your attention">
      {items.map((a) => (
        <li key={a.key}>
          <Link to={a.to}>{a.text}</Link>
        </li>
      ))}
    </ul>
  );
}

// Shown when a page could not be fetched or broke while drawing. The table
// and the admin page are their own downloads, so a lost connection, or a tab
// left open across an update of the site, can fail here. The files an old
// tab asks for are gone after an update; a reload gets the new ones.

import { useRouteError } from 'react-router-dom';

export function LoadFailedPage() {
  const error = useRouteError();
  console.error('The page did not load.', error);
  return (
    <div className="page">
      <h1>This page did not load</h1>
      <p className="muted">Check your connection, then try again. A game in progress is saved.</p>
      <p><button type="button" className="btn" onClick={() => window.location.reload()}>Reload the page</button></p>
      <p><a href="/">Back to the games</a></p>
    </div>
  );
}

/** Shown while the first page of a visit is fetched, when it is its own download. */
export function PageLoading() {
  return <div className="page"><p className="muted">Loading…</p></div>;
}

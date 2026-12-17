import './fonts.css';
import '@zekel/tokens/css';
import '@zekel/primitives/css';
import '@zekel/glue-kit/css';
import './app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { SessionProvider } from './session';
import { HomePage } from './pages/Home';
import { GamePage } from './pages/Game';
import { RulesPage } from './pages/Rules';
import { MyTablesPage } from './pages/MyTables';
import { DesignerPage, DesignersPage } from './pages/Designer';
import { SetupPage } from './pages/Setup';
import { LobbyPage } from './pages/Lobby';
import { ProfilePage } from './pages/Profile';
import { SignInPage, SignInCompletePage, SignInCallbackPage } from './pages/SignIn';
import { NotFoundPage } from './pages/NotFound';
import { LoadFailedPage, PageLoading } from './pages/LoadFailed';
import { PrivacyPolicyPage, TermsOfServicePage, WithFooter } from './pages/Legal';
import { startAnalytics, trackPageview } from './analytics';

// The pages that draw a table (the table, the watch page, the gallery) load
// on their own, and so does each game's code (glue/index.ts): the home page
// downloads none of it. tests/first-load.test.ts keeps it that way.
const router = createBrowserRouter([
  {
    // One place for a page that cannot be fetched or breaks while drawing.
    errorElement: <LoadFailedPage />,
    HydrateFallback: PageLoading,
    children: [
      // Every page but the game table carries the site footer.
      {
        element: <WithFooter />,
        children: [
          { path: '/', element: <HomePage /> },
          { path: '/games/:id', element: <GamePage /> },
          { path: '/games/:id/setup', element: <SetupPage /> },
          { path: '/games/:id/rules', element: <RulesPage /> },
          { path: '/tables', element: <MyTablesPage /> },
          { path: '/designers', element: <DesignersPage /> },
          { path: '/designers/:slug', element: <DesignerPage /> },
          { path: '/table/:id/watch', lazy: () => import('./pages/Watch').then((m) => ({ Component: m.WatchPage })) },
          { path: '/table/:id/lobby', element: <LobbyPage /> },
          { path: '/profile', element: <ProfilePage /> },
          { path: '/signin', element: <SignInPage /> },
          { path: '/signin/complete', element: <SignInCompletePage /> },
          { path: '/auth/callback', element: <SignInCallbackPage /> },
          { path: '/gallery', lazy: () => import('./pages/Gallery').then((m) => ({ Component: m.GalleryPage })) },
          { path: '/privacy_policy', element: <PrivacyPolicyPage /> },
          { path: '/terms_of_service', element: <TermsOfServicePage /> },
          // The admin page loads on its own: players never download it.
          { path: '/admin', lazy: () => import('./pages/Admin').then((m) => ({ Component: m.AdminPage })) },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
      // The table fills the screen: no footer.
      { path: '/table/:id', lazy: () => import('./pages/Table').then((m) => ({ Component: m.TablePage })) },
      // Development only: captured NGnG views, drawn without a game. Loaded
      // lazily inside the dev-only branch, so a production build drops the page
      // and every captured view with it.
      ...(import.meta.env.DEV
        ? [
            { path: '/dev/ngg', lazy: () => import('./pages/DevNgg').then((m) => ({ Component: m.DevNggPage })) },
            { path: '/dev/ao', lazy: () => import('./pages/DevAo').then((m) => ({ Component: m.DevAoPage })) },
            { path: '/dev/ww', lazy: () => import('./pages/DevWw').then((m) => ({ Component: m.DevWwPage })) },
          ]
        : []),
    ],
  },
]);

// Analytics: off unless the server says otherwise. One pageview for the
// first page, then one per route change (the router changes pages without
// reloading). Only the path counts as a change, not a query or fragment.
void startAnalytics();
let lastPath = router.state.location.pathname;
trackPageview(lastPath);
router.subscribe((state) => {
  if (state.location.pathname === lastPath) return;
  lastPath = state.location.pathname;
  trackPageview(lastPath);
});

// The theme follows the OS unless the person picked one in settings.
try {
  const theme = localStorage.getItem('universe:theme');
  if (theme === 'dark' || theme === 'light') document.documentElement.dataset['theme'] = theme;
  else if (window.matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.dataset['theme'] = 'dark';
} catch { /* storage unavailable */ }

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SessionProvider>
      <RouterProvider router={router} />
    </SessionProvider>
  </StrictMode>,
);

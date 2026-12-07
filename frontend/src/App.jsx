import { useEffect } from 'react';
import { Outlet, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';

import TopNav from './components/marketing/TopNav';
import Footer from './components/marketing/Footer';
import AppShell from './components/app/AppShell';

// Marketing
import Home from './pages/marketing/Home';
import Protocol from './pages/marketing/Protocol';
import Docs from './pages/marketing/Docs';
import Faq from './pages/marketing/Faq';

// Application
import Dashboard from './pages/app/Dashboard';
import Invoices from './pages/app/Invoices';
import Automation from './pages/app/Automation';
import Tools from './pages/app/Tools';
import Settings from './pages/app/Settings';
import CreateInvoice from './pages/CreateInvoice';
import PayInvoice from './pages/PayInvoice';

/** Scroll to top on navigation — the browser keeps position across routes. */
function ScrollToTop() {
  const { pathname, hash } = useLocation();

  useEffect(() => {
    // In-page anchors (`/docs#mcp`) should land on their section, not the top.
    if (hash) {
      const el = document.querySelector(hash);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [pathname, hash]);

  return null;
}

function MarketingLayout() {
  return (
    <div className="flex min-h-screen flex-col">
      <TopNav />
      <main className="flex-1">
        <Outlet />
      </main>
      <Footer />
    </div>
  );
}

function AppLayout() {
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}

/**
 * Share links created before the app moved under /app.
 *
 * Old pay URLs are already in the wild — they went out in Telegram messages and
 * email — so they keep resolving rather than 404ing at the person you invoiced.
 */
function LegacyPay() {
  const { invoiceId } = useParams();
  return <Navigate to={`/app/pay/${invoiceId}`} replace />;
}

export default function App() {
  return (
    <>
      <ScrollToTop />

      <Routes>
        {/* ── Marketing site ───────────────────────────────────────────── */}
        <Route element={<MarketingLayout />}>
          <Route path="/" element={<Home />} />
          <Route path="/protocol" element={<Protocol />} />
          <Route path="/docs" element={<Docs />} />
          <Route path="/faq" element={<Faq />} />
        </Route>

        {/* ── Application ──────────────────────────────────────────────── */}
        <Route path="/app" element={<Navigate to="/app/dashboard" replace />} />
        <Route element={<AppLayout />}>
          <Route path="/app/dashboard" element={<Dashboard />} />
          <Route path="/app/create" element={<CreateInvoice />} />
          <Route path="/app/pay" element={<PayInvoice />} />
          <Route path="/app/pay/:invoiceId" element={<PayInvoice />} />
          <Route path="/app/invoices" element={<Invoices />} />
          <Route path="/app/automation" element={<Automation />} />
          <Route path="/app/tools" element={<Tools />} />
          <Route path="/app/settings" element={<Settings />} />
          {/* Deep links from earlier builds still land somewhere sensible. */}
          <Route path="/app/telegram" element={<Navigate to="/app/tools" replace />} />
          <Route path="/app/export" element={<Navigate to="/app/settings" replace />} />
        </Route>

        {/* ── Legacy paths ─────────────────────────────────────────────── */}
        <Route path="/pay/:invoiceId" element={<LegacyPay />} />
        <Route path="/pay" element={<Navigate to="/app/pay" replace />} />
        <Route path="/create" element={<Navigate to="/app/create" replace />} />
        <Route path="/dashboard" element={<Navigate to="/app/dashboard" replace />} />

        {/* ── Fallback ─────────────────────────────────────────────────── */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}

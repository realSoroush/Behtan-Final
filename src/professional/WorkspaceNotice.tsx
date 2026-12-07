import { useEffect, useState } from 'react';
import { CalendarClock, ChevronLeft, CircleAlert, X } from 'lucide-react';
import type { WorkspaceStatus } from './realCaseApi';

const DAY = 86_400_000;

export function SubscriptionNotice({ status, openSubscription }: { status?: WorkspaceStatus; openSubscription: () => void }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!status?.expires_at) return;
    const update = () => setNow(Date.now());
    const timer = window.setInterval(update, 60_000);
    window.addEventListener('focus', update);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', update); };
  }, [status?.expires_at]);
  const expires = status?.expires_at ? Date.parse(status.expires_at) : NaN;
  if (!Number.isFinite(expires) || expires - now > 10 * DAY) return null;
  const expired = expires <= now;
  const Icon = expired ? CircleAlert : CalendarClock;
  return <aside className="pro-license-notice" data-expired={expired} aria-label="وضعیت اشتراک">
    <Icon size={19} aria-hidden="true" />
    <div><strong>{expired ? 'اشتراک فضای کاری به پایان رسیده' : `${Math.ceil((expires - now) / DAY).toLocaleString('fa-IR')} روز تا پایان اشتراک فضای کاری`}</strong>
      {expired && <p>سوابق و PDFها در دسترس‌اند. برای ساخت برنامه و ویرایش پرونده، اشتراک را تمدید کنید.</p>}
    </div>
    <button type="button" onClick={openSubscription}>مدیریت اشتراک <ChevronLeft size={15} aria-hidden="true" /></button>
  </aside>;
}

export function WorkspaceErrorToast({ message, dismiss }: { message: string; dismiss: () => void }) {
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(dismiss, 6500);
    return () => window.clearTimeout(timer);
  }, [message, dismiss]);
  if (!message) return null;
  return <div className="pro-workspace-toast" role="alert"><CircleAlert size={18} aria-hidden="true" />
    <span>{message}</span><button type="button" onClick={dismiss} aria-label="بستن پیام خطا"><X size={17} /></button>
  </div>;
}

import { AppLoading } from '@/components/ui/AppLoading';
import { ArrowUpLeft, ChevronLeft, Dumbbell, FileText, Layers, Plus, RefreshCw, ShieldCheck, Sparkles, Users, Utensils } from 'lucide-react';
import type { CaseSummary, WorkspaceStatus } from './realCaseApi';

export type ProView = 'overview' | 'cases' | 'training' | 'nutrition' | 'history' | 'subscription' | 'settings';

export function StudioOverview({ status, recent, busy, error, canCreate, navigate, retry }: {
  status: WorkspaceStatus | null;
  recent: CaseSummary[];
  busy: boolean;
  error: string;
  canCreate: boolean;
  navigate: (view: ProView, target?: string) => void;
  retry: () => void;
}) {
  const modules = [status?.modules?.nutrition && 'تغذیه', status?.modules?.training && 'تمرین'].filter(Boolean);
  const shortcuts = [
    { view: 'nutrition', title: 'برنامهٔ تغذیه', label: 'استودیوی تغذیه', copy: 'انتخاب مراجع برای ساخت برنامهٔ غذایی', icon: Utensils },
    { view: 'training', title: 'برنامهٔ تمرین', label: 'استودیوی تمرین', copy: 'انتخاب مراجع برای ساخت برنامهٔ تمرینی', icon: Dumbbell },
    { view: 'history', title: 'برنامه‌های ذخیره‌شده', label: 'برنامه‌های ذخیره‌شده', copy: 'انتخاب مراجع برای مرور سوابق', icon: FileText },
  ] as const;

  return (
    <section className="studio-overview">
      <h1 className="pro-page-title">نمای کلی</h1>
      <div className="studio-overview-hero">
        <div className="studio-hero-copy">
          <span className="pro-section-kicker"><Sparkles size={16} aria-hidden="true" /> فضای کاری متخصص</span>
          <h2>از پرونده تا برنامه،<br />در یک مسیر.</h2>
          <p>پروندهٔ مراجع را باز کنید و برنامهٔ تغذیه یا تمرین را از همان‌جا ادامه دهید.</p>
          <div className="studio-hero-actions">
            <button type="button" className="pro-primary" onClick={() => navigate('cases')}><ArrowUpLeft size={17} aria-hidden="true" />رفتن به مراجعان</button>
            <button type="button" disabled={!canCreate} onClick={() => navigate('cases', 'new')}><Plus size={17} aria-hidden="true" />پرونده جدید</button>
          </div>
        </div>
        <div className="studio-hero-art" aria-hidden="true"><img src="/mascot/behtan-rest.svg" alt="" /></div>
      </div>
      {error && <p className="pro-error" role="alert">{error}<button onClick={retry}><RefreshCw size={15} />تلاش دوباره</button></p>}
      {busy && !status && <AppLoading label="در حال دریافت وضعیت فضای کاری…" />}
      {status && (
        <div className="studio-stats" aria-label="وضعیت فضای کاری">
          <article><span className="studio-tile-icon"><Users size={19} aria-hidden="true" /></span><div><small>پرونده‌های ثبت‌شده</small><strong>{status.case_count.toLocaleString('fa-IR')}</strong><span>{status.case_limit === null ? 'بدون سقف ظرفیت' : 'از ' + status.case_limit.toLocaleString('fa-IR') + ' ظرفیت'}</span></div></article>
          <article><span className="studio-tile-icon"><ShieldCheck size={19} aria-hidden="true" /></span><div><small>وضعیت دسترسی</small><strong>{status.can_write ? 'فعال' : 'مشاهدهٔ سوابق'}</strong><span>{status.can_write ? 'آمادهٔ ساخت برنامه' : 'دسترسی فقط برای مشاهده'}</span></div></article>
          <article><span className="studio-tile-icon"><Layers size={19} aria-hidden="true" /></span><div><small>ابزارهای فعال</small><strong>{modules.join(' و ') || 'مشاهدهٔ سوابق'}</strong><span>{modules.length.toLocaleString('fa-IR')} ماژول</span></div></article>
        </div>
      )}
      <div className="studio-overview-grid">
        <section className="studio-shortcut-panel studio-recent" aria-labelledby="pro-recent-heading">
          <div className="studio-panel-heading">
            <h2 id="pro-recent-heading">مراجعان اخیر</h2>
            <button type="button" aria-label="مشاهده همه مراجعان" onClick={() => navigate('cases')}>مشاهده همه</button>
          </div>
          {recent.length > 0 ? (
            <ul>{recent.map((item, index) => (
              <li key={item.id}>
                <button type="button" onClick={() => navigate('cases', item.id)}>
                  <span className="pro-avatar" data-tone={index % 4} aria-hidden="true">{item.display_name.trim().slice(0, 1)}</span>
                  <span className="studio-shortcut-copy"><strong>{item.display_name}</strong>{item.phone && <small><bdi dir="ltr">{item.phone.replace(/[0-9]/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)])}</bdi></small>}</span>
                  <time dateTime={item.updated_at}>{new Date(item.updated_at).toLocaleDateString('fa-IR', {day:'numeric', month:'long', year:'numeric', timeZone:'Asia/Tehran'})}</time>
                  <ChevronLeft size={17} aria-hidden="true" />
                </button>
              </li>
            ))}</ul>
          ) : !busy && !error && <p className="studio-recent-empty">پرونده‌ای برای نمایش در دسترس نیست.</p>}
        </section>
        <section className="studio-shortcut-panel" aria-labelledby="pro-shortcuts-heading">
          <div className="studio-panel-heading"><h2 id="pro-shortcuts-heading">دسترسی سریع</h2></div>
          <ul className="studio-shortcuts">
            {shortcuts.map(({ view, title, label, copy, icon: Icon }) => (
              <li key={view}><button type="button" aria-label={label} onClick={() => navigate(view)}>
                <span className="studio-tile-icon"><Icon size={20} aria-hidden="true" /></span>
                <span className="studio-shortcut-copy"><strong>{title}</strong><small>{copy}</small></span>
                <ChevronLeft size={17} aria-hidden="true" />
              </button></li>
            ))}
          </ul>
        </section>
      </div>
    </section>
  );
}

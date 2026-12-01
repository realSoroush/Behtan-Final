import { AppLoading } from '@/components/ui/AppLoading';
import { useEffect, useState } from 'react';
import { ArrowUpLeft, ChevronLeft, Dumbbell, FileText, FolderHeart, Layers, RefreshCw, ShieldCheck, Sparkles, Users, Utensils } from 'lucide-react';
import { realCaseApi, type WorkspaceStatus } from './realCaseApi';
import { proErrorMessage } from './contracts';
export type ProView = 'overview' | 'cases' | 'training' | 'nutrition' | 'history' | 'subscription' | 'settings';
export function StudioOverview({ org, navigate }: { org: string; navigate: (view: ProView) => void }) {
  const [status, setStatus] = useState<WorkspaceStatus | null>(null), [error, setError] = useState(''), [tick, setTick] = useState(0);
  useEffect(() => { let alive = true; setError(''); realCaseApi.status(org).then(s => { if (alive) setStatus(s); }).catch(e => { if (alive) setError(proErrorMessage(e)); }); return () => { alive = false; }; }, [org, tick]);
  const tools = [
    { view: 'cases', title: 'مراجعان', copy: 'ثبت پرونده و پیگیری مراجعان', icon: FolderHeart },
    { view: 'nutrition', title: 'استودیوی تغذیه', copy: 'انتخاب مراجع برای برنامه غذایی', icon: Utensils },
    { view: 'training', title: 'استودیوی تمرین', copy: 'انتخاب مراجع برای برنامه تمرینی', icon: Dumbbell },
    { view: 'history', title: 'برنامه‌های ذخیره‌شده', copy: 'انتخاب مراجع برای مرور سوابق', icon: FileText },
  ] as const;
  return (
    <section className="studio-overview">
      <div className="studio-overview-hero">
        <div className="studio-hero-copy">
          <span className="pro-section-kicker"><Sparkles size={16} aria-hidden="true" /> فضای کاری متخصص</span>
          <h2>از پرونده تا برنامه،<br />در یک مسیر.</h2>
          <p>پروندهٔ مراجع را باز کنید و برنامهٔ تغذیه یا تمرین را از همان‌جا ادامه دهید.</p>
          <button className="pro-primary" onClick={() => navigate('cases')}>رفتن به مراجعان<ArrowUpLeft size={17} aria-hidden="true" /></button>
        </div>
        <div className="studio-hero-art" aria-hidden="true"><img src="/mascot/behtan-rest.svg" alt="" width="520" height="610" /></div>
      </div>
      {error && <p className="pro-error" role="alert">{error}<button onClick={() => setTick(t => t + 1)}><RefreshCw size={15} />تلاش دوباره</button></p>}
      {!status && !error && <AppLoading label="در حال دریافت وضعیت فضای کاری…" />}
      {status && (
        <div className="studio-stats" aria-label="وضعیت فضای کاری">
          <article><span className="studio-tile-icon"><Users size={19} aria-hidden="true" /></span><div><small>پرونده‌های ثبت‌شده</small><strong>{status.case_count.toLocaleString('fa-IR')}</strong><span>{status.case_limit === null ? 'بدون سقف ظرفیت' : 'ظرفیت کل ' + status.case_limit.toLocaleString('fa-IR') + ' پرونده'}</span></div></article>
          <article><span className="studio-tile-icon"><ShieldCheck size={19} aria-hidden="true" /></span><div><small>دسترسی فضای کاری</small><strong>{status.can_write ? 'فعال' : 'مشاهده سوابق'}</strong>{status.plan_label && <small>{status.plan_label}</small>}<span>{status.expires_at ? 'تا ' + new Date(status.expires_at).toLocaleDateString('fa-IR') : 'اعتبار فضای کاری'}</span></div></article>
          <article><span className="studio-tile-icon"><Layers size={19} aria-hidden="true" /></span><div><small>ابزارهای فعال</small><strong>{[status.modules?.training && 'تمرین', status.modules?.nutrition && 'تغذیه'].filter(Boolean).join(' و ') || 'مشاهده سوابق'}</strong><span>پرونده و خروجی‌های قبلی در دسترس‌اند.</span></div></article>
        </div>
      )}
      <section className="studio-shortcut-panel" aria-labelledby="pro-shortcuts-heading">
        <h2 id="pro-shortcuts-heading">دسترسی سریع</h2>
        <div className="studio-shortcuts">
          {tools.map(({ view, title, copy, icon: Icon }) => (
            <button type="button" key={view} onClick={() => navigate(view)}>
              <span className="studio-tile-icon"><Icon size={20} aria-hidden="true" /></span>
              <span className="studio-shortcut-copy"><strong>{title}</strong><small>{copy}</small></span>
              <ChevronLeft size={17} aria-hidden="true" />
            </button>
          ))}
        </div>
      </section>
    </section>
  );
}

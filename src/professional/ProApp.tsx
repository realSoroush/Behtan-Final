import { APP_LOGO_PATH } from '@/constants/brand';
import { AppLoading } from '@/components/ui/AppLoading';
import type { ProView } from './StudioOverview';
import { createPortal } from 'react-dom';
import './studio-shell.css';
import './studio-parity.css';
import {track} from '../member/analytics';
import {ProOnboarding} from './ProOnboarding';
import { SpecialistProfileForm } from './SpecialistProfileForm';
import { specialistApi } from './specialistApi';
import type { SpecialistProfile } from './specialistProfile';
import {paymentRequest} from '../lib/payments';
import { ProSubscription } from "./ProSubscription";
import { PanelSelect } from "@/components/ui/PanelSelect";
import { Building2, ChevronLeft, FolderHeart, LifeBuoy, LogOut, LayoutDashboard, CreditCard, Settings } from "lucide-react";
import { ProServiceCheck } from './ProServiceCheck';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useAuth } from "@/hooks/useAuth";
import { PhoneAuth } from "@/components/PhoneAuth";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { proApi } from "./api";
import {
  proErrorMessage,
  type ProMembership,
  type ProOrganization,
} from "./contracts";
import { SubscriptionNotice, WorkspaceErrorToast } from './WorkspaceNotice';
import type { WorkspaceStatus } from './realCaseApi';
const RealCaseWorkspace = lazy(() => import("./RealCaseWorkspace").then(m => ({ default: m.RealCaseWorkspace })));
const navigation = [
  {id:'overview',label:'نمای کلی',icon:LayoutDashboard},{id:'cases',label:'مراجعان',icon:FolderHeart},
  {id:'subscription',label:'اشتراک و ظرفیت',short:'اشتراک',icon:CreditCard},
  {id:'settings',label:'حساب و تنظیمات',short:'تنظیمات',icon:Settings},
] as const;
export function ProApp() {
  const [view, setView] = useState<ProView>(() =>
    new URLSearchParams(location.search).get('view') === 'cases' ? 'cases' : 'overview',
  );
  const [caseTarget, setCaseTarget] = useState<string | null>(null);
  const desktopPicker = useRef<HTMLDivElement>(null);
  const mobilePicker = useRef<HTMLDivElement>(null);
  const [caseVisit,setCaseVisit]=useState(0);
  const unsaved=useRef(false);
  function navigate(next: ProView, target: string | null = null) {
    if(next==='cases'||next==='training'||next==='nutrition'||next==='history'){
      if(unsaved.current&&!window.confirm('تغییرات ثبت‌نشده کنار گذاشته شوند و فهرست همهٔ مراجعان باز شود؟')){setView('cases');return;}
      unsaved.current=false;setCaseTarget(target);setCaseVisit(n=>n+1);
    }
    setView(next);
    window.scrollTo(0, 0);
  }
  const activeSection = view === 'training' || view === 'nutrition' || view === 'history' ? 'cases' : view;
  const sectionLabel = navigation.find(item => item.id === activeSection)?.label;
  const wordmark = (
    <>
      <img src={APP_LOGO_PATH} width="39" height="42" alt="" />
      <span><strong>به‌تن پرو</strong><small dir="ltr">BEHTAN PRO</small></span>
    </>
  );
  const markDirty=useCallback((dirty:boolean)=>{unsaved.current=dirty;},[]);
  const { user, loading, signOut } = useAuth();
  const authenticatedUserId = user?.id;
  useEffect(()=>{if(authenticatedUserId)track('app_open',{source:'pro'});},[authenticatedUserId]);
  if (import.meta.env.VITE_PRO_SANDBOX_ENABLED !== "true")
    return (
      <main className="pro-app" dir="rtl">
        <h1>به‌تن حرفه‌ای</h1>
        <p>این محیط فعال نشده است.</p>
      </main>
    );
  if (loading)
    return (
      <main className="pro-app" dir="rtl">
        <AppLoading label="در حال بررسی ورود…" variant="page" />
      </main>
    );
  if (!user) return <PhoneAuth />;
  return (
    <div className="pro-app pro-shell pro-reference" dir="rtl">
      <a className="pro-skip" href="#pro-workspace">رفتن به فضای کاری</a>
      <aside className="pro-sidebar" aria-label="راهنمای پنل">
        <button type="button" className="pro-wordmark" aria-label="به‌تن پرو، نمای کلی" onClick={() => navigate('overview')}>{wordmark}</button>
        <div className="pro-sidebar-section">فضای کاری متخصص</div>
        <nav aria-label="ناوبری اصلی">
          {navigation.map(({id,label,icon:Icon})=><button key={id} type="button" className="pro-nav-link" aria-current={activeSection===id?'page':undefined} onClick={()=>navigate(id)}><Icon size={19} aria-hidden="true"/>{label}{activeSection===id&&<ChevronLeft className="pro-nav-arrow" size={15} aria-hidden="true"/>}</button>)}
        </nav>
        <nav className="pro-sidebar-help" aria-label="پشتیبانی">
          <a href="https://t.me/Behtan_Support" target="_blank" rel="noopener noreferrer" className="pro-nav-link"><LifeBuoy size={20} />راهنمای استفاده</a>
        </nav>
        <div ref={desktopPicker} className="pro-picker-desktop" />
      </aside>
      <div className="pro-content">
        <div className="pro-reference-topbar"><header className="pro-header">
          <div className="pro-brand"><span>به‌تن پرو</span><ChevronLeft size={15} aria-hidden="true"/><strong>{sectionLabel}</strong></div>
          <button type="button" className="pro-wordmark pro-mobile-wordmark" aria-label="به‌تن پرو، نمای کلی" onClick={() => navigate('overview')}>{wordmark}</button>
          <div className="pro-actions">
            <a className="pro-help-link" href="https://t.me/Behtan_Support" target="_blank" rel="noopener noreferrer" aria-label="راهنمای استفاده"><LifeBuoy size={18} /></a>
            <div ref={mobilePicker} className="pro-picker-mobile" />
            <ThemeToggle className="pro-theme" />
            <button className="pro-signout" aria-label="خروج" onClick={() => {if(!unsaved.current||window.confirm("تغییرات ثبت‌نشده دارید. از حساب خارج شوید؟"))void signOut();}}><LogOut size={17} /><span>خروج</span></button>
          </div>
        </header></div>
        <nav className="studio-mobile-nav" aria-label="ناوبری پنل در موبایل">{navigation.map(({id,label,icon:Icon,...item})=><button type="button" key={id} aria-label={label} aria-current={activeSection===id?'page':undefined} onClick={()=>navigate(id)}><Icon size={19} aria-hidden="true"/>{'short' in item ? item.short : label}</button>)}</nav>
        <Workspace key={user.id} userId={user.id} phone={user.phone||''} view={view} caseVisit={caseVisit} navigate={navigate} onDirty={markDirty} caseTarget={caseTarget} desktopPicker={desktopPicker} mobilePicker={mobilePicker}/>
      </div>
    </div>
  );
}
function Workspace({ userId, phone, view, caseVisit, navigate, onDirty, caseTarget, desktopPicker, mobilePicker }: {
  userId: string;
  phone: string;
  view: ProView;
  caseVisit: number;
  navigate: (view: ProView, target?: string) => void;
  onDirty: (dirty: boolean) => void;
  caseTarget: string | null;
  desktopPicker: RefObject<HTMLDivElement | null>;
  mobilePicker: RefObject<HTMLDivElement | null>;
}) {
  const [profile, setProfile] = useState<SpecialistProfile | null>(null);
  const [profileNotice, setProfileNotice] = useState('');
  const [status, setStatus] = useState<{org: string; status: WorkspaceStatus}>();
  const onStatus = useCallback((org: string, value: WorkspaceStatus) => setStatus({org, status:value}), []);
  const [toast, setToast] = useState('');
  const dismissToast = useCallback(() => setToast(''), []);
  const loadedAt = useRef(0);
  const loadingWorkspace = useRef(false);
  const unsaved=useRef(false);
  const markDirty=useCallback((dirty:boolean)=>{unsaved.current=dirty;onDirty(dirty);},[onDirty]);
  const [orgs, setOrgs] = useState<ProOrganization[]>([]),
    [members, setMembers] = useState<ProMembership[]>([]),
    [selected, setSelected] = useState(""),
    [busy, setBusy] = useState(false),
    [allowed, setAllowed] = useState<boolean | null>(null),
    [error, setError] = useState("");
  const hadAccess = useRef(false);
  const seq = useRef(0),
    createKey = useRef(crypto.randomUUID()),
    pending = useRef(false);
  const load = useCallback(async (background = false) => {
    if (background && loadingWorkspace.current) return;
    // Keep the workspace list fresh without delaying a revoked-access signal.
    const cachedWorkspace = background && hadAccess.current && Date.now() - loadedAt.current < 60_000;
    const n = ++seq.current;
    loadingWorkspace.current = true;
    if (!background) { setBusy(true); setError(''); }
    try {
      if (!cachedWorkspace) {
        const specialist = await specialistApi.get();
        if (seq.current !== n) return;
        setProfile(specialist);
        if (!specialist.completed) {
          setAllowed(null); setOrgs([]); setMembers([]); setSelected('');
          return;
        }
      }
      const access = await proApi.status();
      if (seq.current !== n) return;
      setAllowed(access);
      if (access) hadAccess.current = true;
      if (!access) {
        loadedAt.current = 0;
        setOrgs([]);
        setMembers([]);
        setSelected("");
        return;
      }
      if (cachedWorkspace) return;
      const data = await proApi.workspaces();
      if (seq.current !== n) return;
      loadedAt.current = Date.now();
      setOrgs(data.organizations);
      setMembers(data.memberships);
      setSelected((s) =>
        data.organizations.some((o) => o.id === s)
          ? s
          : data.organizations[0]?.id || "",
      );
    } catch (e) {
      if (seq.current === n) {
        // A network outage must not unmount a case with unsaved edits.
        // An explicit pilot-status false above still clears access immediately.
        if (background) setToast(proErrorMessage(e));
        else setError(proErrorMessage(e));
      }
    } finally {
      if (seq.current === n) { loadingWorkspace.current = false; setBusy(false); }
    }
  }, []);
  useEffect(() => {
    let alive=true,verifying=false;
    const refresh=async(background = false)=>{
      if(verifying||pending.current)return;
      const token=new URLSearchParams(window.location.search).get('payment');
      if(!token){await load(background);return;}
      verifying=true;
      try{
        const result=await paymentRequest<{order:{status:string}}>({action:'verify',token});
        if(!alive)return;
        if(result.order.status!=='paid'){
          setError(result.order.status==='failed'?'پرداخت تأیید نشد. برای بررسی دوباره صفحه را تازه کن.':'نتیجهٔ پرداخت هنوز قطعی نیست. برای بررسی دوباره صفحه را تازه کن.');setBusy(false);return;
        }
        window.history.replaceState(null,'',window.location.pathname);await load();
      }catch{if(alive){setError('تأیید پرداخت انجام نشد؛ صفحه را دوباره باز کن.');setBusy(false);}}
      finally{verifying=false;}
    };
    void refresh();
    const focus=()=>{void refresh(true);};
    window.addEventListener("focus", focus);
    const workspaceRequests = seq;
    return () => {
      alive=false;
      workspaceRequests.current++;
      window.removeEventListener("focus", focus);
    };
  }, [load]);
  async function create() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await proApi.createOrganization(createKey.current);
      await load();
    } catch (e) {
      setError(proErrorMessage(e));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  if (!profile?.completed) return <main id="pro-workspace" tabIndex={-1}>
    {error && <p className="pro-error" role="alert">{error}<button disabled={busy} onClick={() => void load()}>تلاش مجدد</button></p>}
    {!profile && busy && <AppLoading label="در حال دریافت مشخصات حرفه‌ای…" />}
    {profile && <SpecialistProfileForm initial={profile} onSaved={saved => { setProfile(saved); void load(); }} />}
  </main>;
  const roles =
    members.find(
      (m) =>
        m.organization_id === selected &&
        m.user_id === userId &&
        m.status === "active",
    )?.roles || [];
  const caseView = view !== 'subscription' && view !== 'settings';
  const workspacePicker = (
    <div className="pro-reference-picker">
      <Building2 size={20} aria-hidden="true" />
      <PanelSelect aria-label="فضای کاری" minMenuWidth={180} value={selected} onChange={(event) => {
        if (!unsaved.current || window.confirm("تغییرات ثبت‌نشده کنار گذاشته و فضای کاری عوض شود؟")) {
          setSelected(event.target.value);
        }
      }} disabled={busy}>
        {orgs.map((org) => (
          <option key={org.id} value={org.id}>{org.name === "کلینیک آزمایشی" ? "فضای کاری به‌تن" : org.name}</option>
        ))}
      </PanelSelect>
    </div>
  );
  return (
    <main id="pro-workspace" tabIndex={-1}>
      {orgs.length > 0 && desktopPicker.current && createPortal(workspacePicker, desktopPicker.current)}
      {orgs.length > 0 && mobilePicker.current && createPortal(workspacePicker, mobilePicker.current)}
      {orgs.length === 0 && <h1 className="pro-page-title">فضای کاری به‌تن پرو</h1>}
      {error && (
        <p className="pro-error" role="alert">
          {error}<button disabled={busy} onClick={()=>void load()}>تلاش مجدد</button>
        </p>
      )}
      {busy && !orgs.length && <AppLoading label="در حال دریافت فضای کاری…" />}
      <WorkspaceErrorToast message={toast} dismiss={dismissToast} />
      {allowed && selected && <SubscriptionNotice key={selected} status={status?.org===selected ? status.status : undefined} openSubscription={()=>navigate('subscription')} />}
      {allowed === false && (
        hadAccess.current ? <p role="alert" className="pro-error">دسترسی این حساب به پنل فعال نیست.</p> : <ProOnboarding profile={profile} onComplete={()=>void load()}/>
      )}
      {allowed && !orgs.length && !busy && !error && (
        <button className="pro-primary" onClick={() => void create()}>
          ساخت فضای کاری
        </button>
      )}
      {orgs.length > 0 && (
        <>
          <div hidden={!caseView}>
            <Suspense fallback={<AppLoading label="در حال بازکردن فضای کاری…" />}>
              <RealCaseWorkspace key={selected + ':' + caseVisit} org={selected} roles={roles} view={view}
                onDirty={markDirty} navigate={navigate} initialCase={caseTarget} onStatus={onStatus} />
            </Suspense>
          </div>
          {view==='subscription'&&<section className="studio-subscription"><h2>اشتراک و ظرفیت</h2><ProSubscription key={selected} org={selected}/><ProOnboarding existing profile={profile} onComplete={()=>void load()}/></section>}
          {view==='settings'&&<section className="pro-panel studio-settings"><h2>حساب و تنظیمات</h2><dl><div><dt>فضای کاری</dt><dd>{orgs.find(o=>o.id===selected)?.name}</dd></div><div><dt>شماره حساب</dt><dd dir="ltr">{phone||'ثبت نشده'}</dd></div><div><dt>نقش شما</dt><dd>{roles.map(r=>({owner:'مالک',practitioner:'کارشناس',assistant:'دستیار'}[r])).join('، ')}</dd></div><div><dt>منطقه زمانی</dt><dd>تهران</dd></div></dl><div className="studio-row"><span>ظاهر روشن / تیره</span><ThemeToggle/></div><details><summary>ویرایش مشخصات حرفه‌ای و اطلاعات PDF</summary><SpecialistProfileForm key={JSON.stringify(profile)} initial={profile} editing onSaved={saved=>{setProfile(saved);setProfileNotice("مشخصات حرفه‌ای ذخیره شد.");}} /></details>{profileNotice&&<p role="status" className="pro-success">{profileNotice}</p>}<a className="pro-nav-link" href="https://t.me/Behtan_Support" target="_blank" rel="noopener noreferrer"><LifeBuoy size={18}/>راهنمای استفاده</a></section>}

        </>
      )}
      {(view === 'settings' || new URLSearchParams(location.search).get('pilot') === '1') && (
        <section id="pro-support" className="pro-support">
          <details className="pro-service-details"><summary>بررسی فنی سرویس ساخت برنامه</summary><ProServiceCheck /></details>
        </section>
      )}
    </main>
  );
}

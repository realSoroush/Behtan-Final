import './nutrition-drafting.css';
import { StudioOverview, type ProView } from './StudioOverview';
import { MealSettingsFields } from '../components/ui/MealSettingsFields';
import { DEFAULT_MEAL_SETTINGS } from '../utils/mealSettings';
import { JalaliDateInput } from '@/components/ui/JalaliDateInput';
import {normalizeCaseSearch} from './caseSearch';
import { AppLoading } from '@/components/ui/AppLoading';
import {fromPrintedPlan} from './studioModel';
import type {AuthoredContent} from './authoredPlan';
import {PanelModal} from "@/components/ui/PanelModal";
import { PanelSelect } from "@/components/ui/PanelSelect";
import { Archive, ArchiveRestore, ArrowDown, ArrowLeft, ArrowRight, Check, ChevronLeft, FileText, FolderHeart, Plus, RefreshCw, Save, Search, Sparkles, UserRound, X, ScanLine, PenLine } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { CaseIntakeForm } from "./CaseIntakeForm";
import {
  realCaseApi,
  type CaseSummary,
  type WorkspaceStatus,
  type RealRevision,
  type SavedRealPlan,
} from "./realCaseApi";
import { emptyRealIntake } from "./emptyRealIntake";
import type { RealIntake, PrintedPlan } from "./menuPlan";
import { printSavedPlan } from './printPlan';
import { PlanPreview } from "./PlanPreview";
import { proErrorMessage, type ProRole } from "./contracts";
const AuthoredPlanEditor = lazy(() => import('./AuthoredPlanEditor').then(m => ({ default: m.AuthoredPlanEditor })));
const AuthoredPlanArchive = lazy(() => import('./AuthoredPlanArchive').then(m => ({ default: m.AuthoredPlanArchive })));
const TrainingPanel = lazy(() => import('./training/TrainingPanel').then(m => ({ default: m.TrainingPanel })));
const BodyScanPanel = lazy(() => import('./body/BodyScanPanel').then(m => ({ default: m.BodyScanPanel })));
const baseMessage = (e: unknown) =>
  e instanceof Error && !e.message.startsWith("PRO_")
    ? e.message
    : proErrorMessage(e);
const message = (e: unknown) => {
  const text = baseMessage(e);
  const id = e instanceof Error ? /\[([0-9a-f-]{36})\]/.exec(e.message)?.[1] : null;
  return text + (id ? ' · کد پیگیری: ' + id : '');
};
const today = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
import { WorkspaceErrorToast } from './WorkspaceNotice';
export function RealCaseWorkspace({
  org,
  roles,
  view = "cases",
  onDirty,
  navigate,
  initialCase,
  onStatus,
}: {
  org: string;
  roles: ProRole[];
  view?: ProView;
  navigate: (view: ProView, target?: string) => void;
  initialCase: string | null;
  onDirty?: (value:boolean)=>void;
  onStatus?: (org: string, status: WorkspaceStatus) => void;
}) {
  const loaded = useRef(false);
  const [refreshError, setRefreshError] = useState('');
  const dismissRefreshError = useCallback(() => setRefreshError(''), []);
  const [rows, setRows] = useState<CaseSummary[]>([]),
    [selected, setSelected] = useState(initialCase),
    [recent, setRecent] = useState<CaseSummary[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [archivedOnly,setArchivedOnly]=useState(false),
    [search, setSearch] = useState(""), [query,setQuery] = useState(''), [page,setPage] = useState(0),
    [total,setTotal] = useState(0), [access,setAccess] = useState<WorkspaceStatus|null>(null);
  const canBrowse = roles.some(role => role === 'owner' || role === 'practitioner');
  const overviewView = view === 'overview';
  const visibleQuery = overviewView ? '' : query;
  const visiblePage = overviewView ? 0 : page;
  const visibleArchive = overviewView ? false : archivedOnly;
  const canCreate = Boolean(canBrowse && !busy && access?.can_write &&
    (access.case_limit === null || access.case_count < access.case_limit));
  const searchInput = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const archiveKeys=useRef(new Map<string,string>());
  const load = useCallback(async () => {
    const n = ++seq.current;
    setBusy(true);
    setError("");
    try {
      const accessRequest = realCaseApi.status(org).then(status => {
        if (seq.current !== n) return;
        setAccess(status);
        onStatus?.(org, status);
      });
      const [data] = await Promise.all([
        canBrowse ? realCaseApi.list(org, visibleQuery, visiblePage, visibleArchive) : Promise.resolve({ rows: [], total: 0 }),
        accessRequest,
      ]);
      if (seq.current === n) {
        setRows(data.rows);
        setTotal(data.total);
        loaded.current = true;
        if (!visibleQuery && visiblePage === 0 && !visibleArchive) setRecent(data.rows.slice(0, 3));
      }
    } catch (e) {
      if (seq.current === n) {
        if (loaded.current) setRefreshError(message(e));
        else setError(message(e));
      }
    } finally {
      if (seq.current === n) setBusy(false);
    }
  }, [org, canBrowse, visibleQuery, visiblePage, visibleArchive, onStatus]);
  useEffect(() => {
    void load();
    const requests = seq;
    return () => {
      requests.current++;
    };
  }, [load]);
  useEffect(() => {
    const next = normalizeCaseSearch(search);
    if (overviewView || next === query) return;
    const timer = window.setTimeout(() => {
      setPage(0);
      setQuery(next);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search, query, overviewView]);

  function clearSearch() {
    setSearch('');
    setQuery('');
    setPage(0);
    searchInput.current?.focus();
  }

  async function archiveRow(row:CaseSummary){
    if(busy||!access?.can_write)return;
    const next=!row.archived_at;
    if(!window.confirm(next?'پرونده بایگانی شود؟ تمام برنامه‌ها و PDFهای قبلی حفظ می‌شوند.':'پرونده از بایگانی بازگردد؟'))return;
    const request=row.id+':'+(row.archive_revision??0)+':'+next;
    if(!archiveKeys.current.has(request))archiveKeys.current.set(request,crypto.randomUUID());
    setBusy(true);setError('');try{await realCaseApi.archive(org,row.id,row.archive_revision??0,next,archiveKeys.current.get(request)!);await load();}catch(e){setError(message(e));}finally{setBusy(false);}
  }
  const refreshToast = <WorkspaceErrorToast message={refreshError} dismiss={dismissRefreshError} />;
  const overview = overviewView && (
    <>{refreshToast}<StudioOverview status={access} recent={canBrowse ? recent : []} busy={busy} error={error}
      canCreate={canCreate} navigate={navigate} retry={() => void load()} /></>
  );
  if (!canBrowse) {
    return overview || (
      <section className="pro-panel">
        <p>دسترسی ساخت و مشاهده برنامه برای نقش مالک یا کارشناس فضای کاری فعال است.</p>
      </section>
    );
  }
  if (selected !== null) {
    return (
      <>
        {overview}
        <div hidden={overviewView}>
          <RealCaseDetail key={selected} org={org} view={view} onDirty={onDirty} onStatus={onStatus}
            initialId={selected === "new" ? null : selected}
            onBack={() => { setSelected(null); void load(); }} />
        </div>
      </>
    );
  }
  if (overview) return overview;

  const title = view === 'training' ? 'انتخاب مراجع برای برنامه تمرینی' :
    view === 'nutrition' ? 'انتخاب مراجع برای برنامه غذایی' :
    view === 'history' ? 'انتخاب مراجع برای مشاهده سوابق' : 'مراجعان';
  return (
    <>
      <div className="pro-directory-heading">
        <div><h1 className="pro-page-title">{title}</h1><p>پرونده‌ها و برنامه‌های مراجعان فضای کاری</p></div>
        <button type="button" className="pro-primary" disabled={!canCreate} onClick={() => setSelected("new")}>
          <Plus size={17} aria-hidden="true" /> پرونده جدید
        </button>
      </div>
      {access && !access.can_write && <p className="pro-directory-readonly pro-muted">ساخت و ویرایش فعلاً غیرفعال است؛ سوابق و PDFها در دسترس‌اند. برای ادامه، از «اشتراک و ظرفیت» درخواست تمدید ثبت کنید.</p>}
      <section className="pro-panel pro-record-workspace pro-directory" aria-label="فهرست پرونده‌ها">
        <div className="pro-directory-controls">
          <form className="pro-search-bar" role="search" onSubmit={(event) => {
            event.preventDefault();
            setPage(0);
            setQuery(normalizeCaseSearch(search));
          }}>
            <label>
              <Search size={19} aria-hidden="true" />
              <input ref={searchInput} placeholder="نام یا شماره تماس مراجع" aria-label="جست‌وجوی پرونده"
                type="search" value={search} onChange={(event) => setSearch(event.target.value)} maxLength={100} />
            </label>
            {(query || search) && <button type="button" aria-label="نمایش همه مراجعان" title="پاک کردن جست‌وجو"
              onClick={clearSearch}><X size={17} aria-hidden="true" /></button>}
          </form>
          <div className="pro-directory-filter" role="group" aria-label="وضعیت پرونده">
            <button type="button" aria-label="پرونده‌های فعال" aria-pressed={!archivedOnly} onClick={() => { setArchivedOnly(false); setPage(0); }}>فعال</button>
            <button type="button" aria-pressed={archivedOnly} onClick={() => { setArchivedOnly(true); setPage(0); }}><Archive size={16} aria-hidden="true" />بایگانی</button>
          </div>
        </div>
        {!busy && !error && <div className="pro-directory-list-info">
          <span role="status">{total.toLocaleString("fa-IR")} {query ? 'نتیجه' : 'پرونده'}</span>
          <span>به‌ترتیب آخرین ویرایش</span>
        </div>}
      {error && (
        <p role="alert" className="pro-error">
          {error}<button type="button" onClick={() => void load()}><RefreshCw size={16} />تلاش مجدد</button>
        </p>
      )}
      {refreshToast}
      {busy && !loaded.current && <AppLoading label="در حال دریافت پرونده‌ها…" />}
      {!busy && !error && !rows.length && (
        <div className="pro-empty pro-directory-empty"><span className="pro-empty-icon"><FolderHeart size={30} /></span><h3>{query ? 'پرونده‌ای پیدا نشد' : archivedOnly ? 'بایگانی خالی است' : 'پروندهٔ فعالی وجود ندارد'}</h3><p>{query ? 'نام یا شماره را دوباره بررسی کنید.' : archivedOnly ? 'پرونده‌های بایگانی‌شده اینجا نمایش داده می‌شوند.' : 'برای شروع، اولین مراجع را با «پرونده جدید» ثبت کنید.'}</p></div>
      )}
      {rows.length > 0 && <div className="pro-list-caption" aria-hidden="true"><span>مراجع / شماره تماس</span><span>آخرین ویرایش</span><span>وضعیت</span><span>اقدامات</span></div>}
      <ul className="pro-cases pro-directory-list">
        {rows.map((r, index) => (
            <li key={r.id}>
              <button type="button" className="pro-person pro-directory-identity" onClick={() => setSelected(r.id)}><span className="pro-avatar" data-tone={index % 4} aria-hidden="true">{r.display_name.trim().slice(0,1)}</span><span className="pro-person-copy"><strong>{r.display_name}</strong><bdi dir="ltr">{r.phone?.replace(/[0-9]/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]) || '—'}</bdi></span></button>
              <div className="pro-record-meta"><time dateTime={r.updated_at}>{new Date(r.updated_at).toLocaleDateString('fa-IR', {day:'numeric', month:'long', year:'numeric', timeZone:'Asia/Tehran'})}</time><small>نسخه {r.revision.toLocaleString("fa-IR")}</small></div>
              <div className="pro-directory-status"><span className="pro-status-pill">{r.archived_at ? 'بایگانی' : 'فعال'}</span></div>
              <div className="pro-case-row-actions"><button className="pro-open-case" aria-label="بازکردن پرونده" title="بازکردن پرونده" onClick={() => setSelected(r.id)}><span>پرونده</span><ChevronLeft size={16} aria-hidden="true" /></button><button className="pro-archive-action" aria-label={r.archived_at?'بازگرداندن پرونده':'بایگانی پرونده'} disabled={busy||!access?.can_write} onClick={()=>void archiveRow(r)}>{r.archived_at?<ArchiveRestore size={16}/>:<Archive size={16}/>}</button></div>
            </li>
          ))}
      </ul>
      {(total > 25 || page > 0) && <div className="pro-actions pro-pagination"><button disabled={busy||page===0} onClick={()=>setPage(p=>p-1)}>صفحه قبل</button><span>صفحه {(page+1).toLocaleString('fa-IR')} · {total.toLocaleString('fa-IR')} پرونده</span><button disabled={busy||(page+1)*25>=total} onClick={()=>setPage(p=>p+1)}>صفحه بعد</button></div>}
      </section>
    </>
  );
}
function RealCaseDetail({
  org,
  initialId,
  onBack,
  view,
  onDirty,
  onStatus,
}: {
  org: string;
  initialId: string | null;
  onBack: () => void;
  view: string;
  onDirty?: (value:boolean)=>void;
  onStatus?: (org: string, status: WorkspaceStatus) => void;
}) {
  const [authoredDirty,setAuthoredDirty]=useState(false),[trainingDirty,setTrainingDirty]=useState(false);
  const [authoredArchiveVersion,setAuthoredArchiveVersion]=useState(0);
  const openedView=useRef("");
  const dirtyCallback=useRef(onDirty);dirtyCallback.current=onDirty;
  const [authoredOpen,setAuthoredOpen]=useState(false),[authoredBusy,setAuthoredBusy]=useState(false),[authoredSeed,setAuthoredSeed]=useState<AuthoredContent|undefined>();
  const [trainingOpen,setTrainingOpen]=useState(false),[trainingBusy,setTrainingBusy]=useState(false);
  const [previewOpen,setPreviewOpen]=useState(false),[scanOpen,setScanOpen]=useState(false),[scanBusy,setScanBusy]=useState(false);
  const [archived,setArchived]=useState(false),[duplicates,setDuplicates]=useState<{id:string;display_name:string}[]>([]);
  const [id, setId] = useState(initialId),
    [revision, setRevision] = useState(0),
    [form, setForm] = useState<RealIntake>(emptyRealIntake),
    [saved, setSaved] = useState(""),
    [history, setHistory] = useState<RealRevision[]>([]),
    [plans, setPlans] = useState<SavedRealPlan[]>([]),
    [plan, setPlan] = useState<PrintedPlan | null>(null),
    [planId, setPlanId] = useState(""),
    [draftId, setDraftId] = useState(""),
    [connectionWarning, setConnectionWarning] = useState(false),
    [mealSettings, setMealSettings] = useState(DEFAULT_MEAL_SETTINGS),
    [count, setCount] = useState(4),
    [date, setDate] = useState(today),
    [notes, setNotes] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [locked, setLocked] = useState(false),
    [stale, setStale] = useState(false),
    [access,setAccess] = useState<WorkspaceStatus|null>(null),
    [historyPage,setHistoryPage] = useState(0),[historyTotal,setHistoryTotal] = useState(0),
    [plansPage,setPlansPage] = useState(0),[plansTotal,setPlansTotal] = useState(0);
  const [generationFailure, setGenerationFailure] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [slowGeneration, setSlowGeneration] = useState(false);
  useEffect(() => {
    if (!generating) return;
    const timer = window.setTimeout(() => setSlowGeneration(true), 8_000);
    return () => window.clearTimeout(timer);
  }, [generating]);
  const generationFeedback = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error && generationFailure && !locked) {
      generationFeedback.current?.focus({preventScroll:true});
      generationFeedback.current?.scrollIntoView({block:'center',behavior:'instant'});
    }
  }, [error,generationFailure,locked]);
  const pending = useRef(false),
    mounted = useRef(true),
    saveRequest = useRef<{
      answers: RealIntake;
      expected: number;
      key: string;
    } | null>(null),
    planKey = useRef(crypto.randomUUID()),
    generationKey = useRef(crypto.randomUUID()),
    studioGeneration = useRef<{ signature: string; key: string } | null>(null);
  const dirty = !saved || JSON.stringify(form) !== saved;
  useEffect(()=>{dirtyCallback.current?.(dirty||authoredDirty||trainingDirty);return()=>dirtyCallback.current?.(false);},[dirty,authoredDirty,trainingDirty]);
  useEffect(()=>{
    if(!id||!saved||locked||openedView.current===view)return;
    openedView.current=view;
    if(view==='training')setTrainingOpen(true);
    if(view==='nutrition'){setAuthoredSeed(undefined);setAuthoredOpen(true);}
    if(view==='history')document.getElementById('pro-saved-programs')?.scrollIntoView({block:'start'});
  },[id,saved,locked,view]);

  const publishAccess = useCallback((status: WorkspaceStatus) => {
    setAccess(status);
    onStatus?.(org, status);
  }, [org, onStatus]);
  const hydrate = useCallback(
    async (record: string) => {
      const [c, h, p, status] = await Promise.all([
        realCaseApi.get(org, record),
        realCaseApi.history(org, record),
        realCaseApi.plans(org, record),
        realCaseApi.status(org),
      ]);
      if (!mounted.current) return;
      setId(c.id);setArchived(Boolean(c.archived_at));
      setRevision(c.revision);
      setForm(c.answers);
      setSaved(JSON.stringify(c.answers));
      setHistory(h.rows);setHistoryTotal(h.total);setHistoryPage(0);
      setPlans(p.rows);setPlansTotal(p.total);setPlansPage(0);publishAccess(status);
      setLocked(false);
      setConnectionWarning(false);
      setStale(false);
      saveRequest.current = null;
    },
    [org, publishAccess],
  );
  useEffect(() => {
    mounted.current = true;
    if (!initialId) void realCaseApi.status(org).then(x=>{if(mounted.current)publishAccess(x);}).catch(e=>{if(mounted.current)setError(message(e));});
    if (initialId) {
      setBusy(true);
      void hydrate(initialId)
        .catch((e) => {
          if (mounted.current) {
            setLocked(true);
            setError(message(e));
          }
        })
        .finally(() => {
          if (mounted.current) setBusy(false);
        });
    }
    return () => {
      mounted.current = false;
    };
  }, [initialId, hydrate, org, publishAccess]);
  const lockCase = useCallback(() => {
    setLocked(true);setScanOpen(false);setPreviewOpen(false);setTrainingOpen(false);setAuthoredOpen(false);
    saveRequest.current = null;
    setDraftId('');
    setPlanId('');
    setForm(emptyRealIntake());
    setSaved("");
    setHistory([]);
    setPlans([]);
    setPlan(null);
  }, []);
  useEffect(() => {
    if (!id) return;
    let active = true;
    let checking = false;
    const check = async () => {
      if (pending.current || checking || document.hidden) return;
      checking = true;
      try {
        const [c,status] = await Promise.all([realCaseApi.getRevision(org,id),realCaseApi.status(org)]);
        if (active) {
          publishAccess(status);setArchived(Boolean(c.archived_at));
          setConnectionWarning(false);
          if (c.revision !== revision) setStale(true);
        }
      } catch (e) {
        if (active && e instanceof Error && e.message === 'PRO_ACCESS_DENIED') {
          lockCase();
          setError(message(e));
        } else if (active) {
          // Temporary transport/5xx failure is not evidence of revoked access.
          // Keep the in-memory form and pending idempotency keys intact.
          setConnectionWarning(true);
        }
      } finally {
        checking = false;
      }
    };
    const visible = () => { if (!document.hidden) void check(); };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    const t = window.setInterval(() => void check(), 30000);
    return () => {
      active = false;
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", visible);
      window.clearInterval(t);
    };
  }, [id, org, revision, lockCase, publishAccess]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  async function run(fn: () => Promise<void>, generation = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setSlowGeneration(false);
    setGenerating(generation);
    setError("");
    setNotice("");
    setGenerationFailure(false);
    try {
      await fn();
    } catch (e) {
      if (mounted.current) {
        setError(message(e));
        setGenerationFailure(generation);
        if (e instanceof Error && e.message.includes('PRO_ACCESS_DENIED')) lockCase();
        if (
          e instanceof Error &&
          /PRO_INVALID_INTAKE|PRO_STALE_REVISION|PRO_ACCESS_DENIED/.test(
            e.message,
          )
        )
          saveRequest.current = null;
        if (e instanceof Error && e.message.includes("PRO_STALE_REVISION"))
          setStale(true);
        if (e instanceof Error && /PRO_DRAFT_EXPIRED|PRO_GENERATION_LIMIT/.test(e.message)) {
          generationKey.current = crypto.randomUUID();
          setDraftId(''); setPlan(null); setPlanId('');
        }
      }
    } finally {
      pending.current = false;
      if (mounted.current) {
        setGenerating(false);
        setBusy(false);
      }
    }
  }
  async function save(allowDuplicate=false) {
    await run(async () => {
      if(!id&&!saveRequest.current&&form.phone.trim()&&!allowDuplicate){const matches=await realCaseApi.duplicates(org,form.phone);if(matches.length){setDuplicates(matches);return;}}
      const request = saveRequest.current ?? {
        answers: {
          ...structuredClone(form),
          display_name: form.display_name.trim(),
          phone: form.phone.trim(),
        },
        expected: revision,
        key: crypto.randomUUID(),
      };
      saveRequest.current = request;
      const result = await realCaseApi.save(
        org,
        id,
        request.expected,
        request.answers,
        request.key,
      );
      await hydrate(result.id);
      setPlan(null);
      setPlanId("");
      setDraftId('');
      generationKey.current = crypto.randomUUID();
      setNotice("اطلاعات پرونده ذخیره شد.");
    });
  }
  async function generate() {
    await run(async () => {
      if (dirty || !id || stale || connectionWarning || !access?.can_write || !access?.modules?.nutrition)
        throw new Error('ابتدا اطلاعات پرونده را ذخیره و اتصال را بررسی کنید.');
      const result = await realCaseApi.generatePlan(org, id, revision, count, date, notes, generationKey.current, mealSettings);
      if (!mounted.current) return;
      setPlan(result.plan);setPreviewOpen(true);
      setDraftId(result.draft_id);
      generationKey.current = crypto.randomUUID();
      setPlanId("");
      planKey.current = crypto.randomUUID();
    }, true);
  }
  async function savePlan() {
    await run(async () => {
      if (!plan || !id || !draftId || dirty || stale) return;
      const key = await realCaseApi.savePlan(
        org,
        id,
        revision,
        draftId,
        planKey.current,
      );
      setPlanId(key);
      const list=await realCaseApi.plans(org,id);setPlans(list.rows);setPlansTotal(list.total);setPlansPage(0);
      setNotice("برنامه ذخیره شد و برای خروجی PDF آماده است.");
    });
  }
  function invalidatePreview() {
    setError(''); setGenerationFailure(false);
    setPlan(null); setPlanId(''); setDraftId('');
    generationKey.current = crypto.randomUUID();
  }
  function back() {
    if (!dirty || window.confirm("تغییرات ذخیره‌نشده کنار گذاشته شوند؟"))
      onBack();
  }
  return (
    <section className="pro-panel pro-record-workspace pro-detail" aria-busy={busy}>
      <div className="pro-detail-top">
        <h1 className="pro-page-title">{id ? 'پروندهٔ مراجع' : 'پرونده جدید'}</h1>
        <button className="pro-back" disabled={busy} onClick={back}><ArrowRight size={17} /> فهرست مراجعان</button>
      </div>
      {id && <div className="pro-detail-banner">
        <span className="pro-avatar" aria-hidden="true">{form.display_name.trim().slice(0, 1) || <UserRound size={23} />}</span>
        <div className="pro-detail-identity">
          <h2>{form.display_name || 'پرونده مراجع'}</h2>
          <span className="pro-record-state">
            {form.phone && <bdi dir="ltr">{form.phone}</bdi>}
            <small>نسخهٔ {revision.toLocaleString('fa-IR')}</small>
            <span className={dirty ? 'is-unsaved' : 'is-saved'}>{dirty ? 'در حال تکمیل اطلاعات' : 'اطلاعات ذخیره شده'}</span>
          </span>
        </div>
        <span className="pro-status-pill">{archived ? 'بایگانی' : 'فعال'}</span>
      </div>}
      <div className="pro-detail-shortcuts">
        <nav className="pro-case-path" aria-label="مسیر آماده‌سازی برنامه">
          <a href="#pro-intake-editor" className="pro-intake-link">اطلاعات مراجع</a>
          {id && !locked ? <a href="#pro-plan-builder">تغذیه</a> : <span className="pro-path-inactive">تغذیه</span>}
          <button type="button" disabled={!id || locked || busy} onClick={() => setTrainingOpen(true)} aria-label="برنامه تمرینی مراجع">تمرین</button>
          {id && !locked ? <a href="#pro-saved-programs">برنامه‌های ذخیره‌شده</a> : <span className="pro-path-inactive">برنامه‌های ذخیره‌شده</span>}
        </nav>
        {id && !locked && <button type="button" disabled={busy} onClick={() => setScanOpen(true)}
          aria-label="تحلیل تصویری بدن و گزارش‌ها"><ScanLine size={17} aria-hidden="true" />گزارش بدن</button>}
      </div>
      {id&&authoredOpen&&<PanelModal title="تدوین اختصاصی برنامه غذایی" busy={authoredBusy} onClose={()=>{if(!authoredDirty||window.confirm("تغییرات ثبت‌نشده برنامه غذایی کنار گذاشته شوند؟"))setAuthoredOpen(false);}}><Suspense fallback={<AppLoading label="در حال بازکردن ابزار پرونده…" />}><AuthoredPlanEditor org={org} record={id} revision={revision} kind="nutrition" name={form.display_name} canWrite={Boolean(access?.can_write&&access?.modules?.nutrition)&&!archived&&!dirty&&!stale&&!connectionWarning} onBusy={setAuthoredBusy} onDirty={setAuthoredDirty} onSaved={()=>setAuthoredArchiveVersion(v=>v+1)} intake={form} seed={authoredSeed} onGenerate={async(requestedCount=1)=>{
        if(!id||dirty||stale||connectionWarning||archived||!access?.can_write||!access?.modules?.nutrition)throw new Error('PRO_STALE_REVISION');
        const signature=JSON.stringify([org,id,revision,requestedCount,date,notes,mealSettings]);
        if(studioGeneration.current?.signature!==signature)studioGeneration.current={signature,key:crypto.randomUUID()};
        const result=await realCaseApi.generatePlan(org,id,revision,requestedCount,date,notes,studioGeneration.current.key,mealSettings);
        studioGeneration.current=null;return fromPrintedPlan(result.plan);
      }}/></Suspense></PanelModal>}
      {id&&!locked&&trainingOpen&&<PanelModal title="برنامه تمرینی مراجع" busy={trainingBusy} onClose={()=>{if(!trainingDirty||window.confirm("تغییرات ثبت‌نشده برنامه تمرینی کنار گذاشته شوند؟"))setTrainingOpen(false);}}><Suspense fallback={<AppLoading label="در حال بازکردن ابزار پرونده…" />}><TrainingPanel org={org} record={id} revision={revision} name={form.display_name} canWrite={Boolean(access?.can_write&&access?.modules?.training)&&!archived&&!dirty&&!stale&&!connectionWarning} onBusy={setTrainingBusy} onDirty={setTrainingDirty} onSaved={()=>setAuthoredArchiveVersion(v=>v+1)}/></Suspense></PanelModal>}
      {id&&scanOpen&&<PanelModal title="تحلیل تصویری بدن" busy={scanBusy} onClose={()=>setScanOpen(false)}><Suspense fallback={<AppLoading label="در حال بازکردن ابزار پرونده…" />}><BodyScanPanel org={org} record={id} revision={revision} canWrite={Boolean(access?.can_write)&&!archived&&!dirty&&!stale&&!connectionWarning} onBusy={setScanBusy}/></Suspense></PanelModal>}
      {error && (!generationFailure || locked) && !(previewOpen&&plan) && (
        <p role="alert" className="pro-error">
          {error}
        </p>
      )}
      {notice && !(previewOpen&&plan) && (
        <p role="status" className="pro-success">
          {notice}
        </p>
      )}
      {busy && !generating && <AppLoading label="در حال انجام…" variant="inline" />}
      {connectionWarning && (
        <p role="status" className="pro-muted">
          اتصال موقتاً برقرار نیست؛ تغییرات شما حفظ شده‌اند. پس از اتصال، بررسی دوباره انجام می‌شود.
        </p>
      )}
      {stale && (
        <p className="pro-error">
          این پرونده در جای دیگری تغییر کرده است. آخرین نسخه را دریافت کنید.
        </p>
      )}
      {id && (stale || locked) && (
        <button
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await hydrate(id);
              setPlan(null);
              setPlanId("");
            })
          }
        >
          دریافت آخرین نسخه
        </button>
      )}
      {!locked && (
        <>
          <div id="pro-intake-editor" className="pro-intake-editor">
          <CaseIntakeForm
            allergyNotes={form.custom_allergy_notes}
            onAllergyNotesChange={notes => setForm({ ...form, custom_allergy_notes: notes, safety_confirmed: false })}
            value={form}
            disabled={busy || archived || Boolean(saveRequest.current) || !access?.can_write}
            onChange={(a) => {
              setForm({ ...form, ...a });
              setNotice("");
            }}
            identity={
              <>
                <label>
                  نام مراجع
                  <input
                    aria-label="نام مراجع"
                    maxLength={80}
                    autoComplete="off"
                    value={form.display_name}
                    onChange={(e) =>
                      setForm({ ...form, display_name: e.target.value })
                    }
                  />
                </label>
                <label>
                  شماره تماس (اختیاری)
                  <input
                    aria-label="شماره تماس"
                    dir="ltr"
                    type="tel"
                    maxLength={20}
                    value={form.phone}
                    onChange={(e) =>
                      (setDuplicates([]),setForm({
                        ...form,
                        phone: e.target.value
                          .replace(/[۰-۹]/g, (d) =>
                            String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)),
                          )
                          .replace(/[٠-٩]/g, (d) =>
                            String("٠١٢٣٤٥٦٧٨٩".indexOf(d)),
                          ),
                      }))
                    }
                  />
                </label>
              </>
            }
          />
          {archived&&<p role="status" className="pro-muted">این پرونده بایگانی شده است؛ مشاهده سوابق و PDFهای قبلی فعال است. برای ویرایش، از فهرست بایگانی بازگردانید.</p>}
          {duplicates.length>0&&<div className="pro-duplicate-notice" role="alert"><strong>با این شماره پرونده ثبت شده است.</strong><p>{duplicates.map(x=>x.display_name).join('، ')}</p><button disabled={busy} onClick={()=>void save(true)}>این مراجع جدید است؛ ادامه ثبت</button><button disabled={busy} onClick={()=>setDuplicates([])}>بازبینی اطلاعات</button></div>}
          <div className="pro-actions pro-save-bar">
            <button
              className="pro-primary"
              disabled={
                busy || archived ||
                stale ||
                !form.display_name.trim() ||
                !access?.can_write || !form.safety_confirmed
              }
              onClick={() => void save()}
            >
              <Save size={17} />{saveRequest.current ? "تلاش مجدد ذخیره" : "ذخیره اطلاعات پرونده"}
            </button>
            <span className="pro-save-status">{dirty ? <><span className="pro-unsaved-dot" />تغییرات ذخیره نشده</> : <><Check size={16} />آخرین تغییرات ذخیره شده‌اند</>}</span>
          </div>
          </div>
          {id && (
            <>
              <details className="pro-permissions">
                <summary>
                  تاریخچه اطلاعات ({historyTotal.toLocaleString("fa-IR")})
                </summary>
                {history.map((h) => (
                  <details key={h.revision}>
                    <summary>
                      نسخه {h.revision.toLocaleString("fa-IR")} ·{" "}
                      {new Date(h.recorded_at).toLocaleString("fa-IR")}
                    </summary>
                    <CaseIntakeForm
                      allergyNotes={h.answers.custom_allergy_notes}
                      onAllergyNotesChange={() => {}}
                      value={h.answers}
                      disabled
                      onChange={() => {}}
                      identity={
                        <label>
                          نام مراجع
                          <input value={h.answers.display_name} disabled />
                        </label>
                      }
                    />
                  </details>
                ))}
                <div className="pro-actions"><button disabled={busy||historyPage===0} onClick={()=>void run(async()=>{const r=await realCaseApi.history(org,id,historyPage-1);setHistory(r.rows);setHistoryPage(p=>p-1);})}>نسخه‌های جدیدتر</button><span>صفحه {(historyPage+1).toLocaleString('fa-IR')}</span><button disabled={busy||(historyPage+1)*10>=historyTotal} onClick={()=>void run(async()=>{const r=await realCaseApi.history(org,id,historyPage+1);setHistory(r.rows);setHistoryPage(p=>p+1);})}>نسخه‌های قدیمی‌تر</button></div>
              </details>
              {!access?.can_write && <p role="status" className="pro-muted">ساخت و ویرایش در این پنل فعلاً غیرفعال است؛ مشاهده سوابق و خروجی PDF فعال است.</p>}
              <section id="pro-plan-builder" className="pro-generation pro-nutrition-drafting" aria-labelledby="pro-drafting-title">
                <header className="pro-drafting-header">
                  <div className="pro-drafting-heading">
                    <span className="pro-block-icon"><PenLine size={22} aria-hidden="true" /></span>
                    <div>
                      <h3 id="pro-drafting-title">تدوین برنامهٔ غذایی</h3>
                      <p>از یک پیش‌نویس آماده شروع کنید یا برنامه را وعده‌به‌وعده بچینید.</p>
                    </div>
                  </div>
                  <a className="pro-drafting-archive-link" href="#pro-saved-programs"><FileText size={17} aria-hidden="true" />سوابق برنامه‌ها</a>
                </header>
                <div className="pro-drafting-paths">
                  <a className="pro-drafting-path pro-drafting-path--auto" href="#pro-nutrition-settings">
                    <span className="pro-drafting-icon"><Sparkles size={21} aria-hidden="true" /></span>
                    <span className="pro-drafting-path-copy">
                      <strong>ساخت با به‌تن</strong>
                      <small>پیش‌نویس بر اساس اطلاعات پرونده</small>
                    </span>
                    <ArrowDown size={18} aria-hidden="true" />
                  </a>
                  <button type="button" className="pro-drafting-path" disabled={busy || dirty || stale}
                    aria-label="تدوین اختصاصی تغذیه و سوابق"
                    onClick={() => { setAuthoredSeed(undefined); setAuthoredOpen(true); }}>
                    <span className="pro-drafting-icon"><PenLine size={20} aria-hidden="true" /></span>
                    <span className="pro-drafting-path-copy">
                      <strong>تدوین دستی</strong>
                      <small>تنظیم وعده‌ها و مقدار مواد غذایی</small>
                    </span>
                    <ArrowLeft size={18} aria-hidden="true" />
                  </button>
                </div>
                {!access?.modules?.nutrition && <p role="status" className="pro-muted">ماژول تغذیه در اشتراک فعلی فعال نیست؛ سوابق و PDFهای قبلی قابل مشاهده‌اند.</p>}
                <section id="pro-nutrition-settings" className="pro-drafting-settings" aria-labelledby="pro-nutrition-settings-title">
                  <h4 id="pro-nutrition-settings-title">تنظیمات پیش‌نویس خودکار</h4>
                  {form.custom_allergy_notes && <p className="studio-notice">حساسیت ثبت‌شده توسط متخصص: {form.custom_allergy_notes} — در تولید خودکار اعمال نمی‌شود؛ برنامه را پیش از تحویل تطبیق دهید.</p>}
                  <div className="pro-form-grid">
                    <label>
                      تعداد منو برای هر وعده
                      <PanelSelect
                        aria-label="تعداد منو"
                        value={count}
                        disabled={busy}
                        onChange={(e) => { setCount(Number(e.target.value)); invalidatePreview(); }}
                      >
                        {[1, 2, 3, 4, 5].map((n) => (
                          <option key={n} value={n}>
                            {n.toLocaleString("fa-IR")}
                          </option>
                        ))}
                      </PanelSelect>
                    </label>
                    <JalaliDateInput label="تاریخ برنامه" value={date} disabled={busy} onChange={value => { setDate(value); invalidatePreview(); }} />
                  </div>
                  <div className="pro-drafting-meals">
                    <MealSettingsFields value={mealSettings} disabled={busy} onChange={value => { setMealSettings(value); invalidatePreview(); }} />
                  </div>
                  <p className="pro-drafting-hint">برای هر وعده، منوهای جایگزین ساخته می‌شوند. در PDF از هر وعده یک منو انتخاب می‌شود.</p>
                  <label className="pro-drafting-notes">
                    توضیحات برای مراجع
                    <textarea
                      maxLength={2000}
                      rows={2}
                      value={notes}
                      disabled={busy}
                      onChange={(e) => { setNotes(e.target.value); invalidatePreview(); }}
                    />
                  </label>
                  <div className="pro-drafting-submit">
                    <button
                      type="button"
                      className="pro-primary pro-generate-button"
                      disabled={
                        busy || archived ||
                        dirty ||
                        stale ||
                        !date || connectionWarning || !access?.can_write || !access?.modules?.nutrition
                      }
                      onClick={() => void generate()}
                    >
                      <Sparkles size={18} /> تولید و پیش‌نمایش برنامه
                    </button>
                  </div>
                  {error && generationFailure && <div ref={generationFeedback} tabIndex={-1} className="pro-generation-feedback">
                    <p role="alert" className="pro-error">{error}</p>
                  </div>}
                  {dirty && (
                    <p className="pro-muted">
                      قبل از تولید، پاسخ‌های ویرایش‌شده را ذخیره کنید.
                    </p>
                  )}
                </section>
                {(generating || (plan && previewOpen)) && (
                  <PanelModal title={generating ? 'در حال ساخت برنامه غذایی' : 'برنامه غذایی مراجع'} busy={busy} onClose={() => setPreviewOpen(false)}>
                    {generating ? (
                      <AppLoading label="در حال محاسبه و چیدن منوها…">
                        <p>{slowGeneration
                          ? 'ساخت منوها هنوز ادامه دارد. پیش‌نمایش پس از آماده‌شدن همین‌جا باز می‌شود.'
                          : 'این مرحله ممکن است چند ثانیه طول بکشد. پیش‌نمایش پس از آماده‌شدن همین‌جا باز می‌شود.'}</p>
                      </AppLoading>
                    ) : plan && <>
                    {error && <p role="alert" className="pro-error">{error}</p>}
                    {notice && <p role="status" className="pro-success">{notice}</p>}
                    {busy && <AppLoading label="در حال انجام…" variant="inline" />}
                    <PlanPreview plan={plan} />
                    <button disabled={busy || !access?.can_write || !access?.modules?.nutrition || dirty || stale} onClick={() => {
                      setAuthoredSeed(fromPrintedPlan(plan));
                      setPreviewOpen(false);
                      setAuthoredOpen(true);
                    }}>تدوین همهٔ منوها در استودیوی تغذیه</button>
                    <div className="pro-actions">
                      <button
                        disabled={busy || archived || Boolean(planId) || dirty || stale || !access?.can_write || !access?.modules?.nutrition}
                        onClick={() => void savePlan()}
                      >
                        {planId ? "برنامه ذخیره شده" : "ذخیره این برنامه"}
                      </button>
                      <button
                        disabled={busy || !planId}
                        onClick={() => void run(() => printSavedPlan(plan, org, planId))}
                      >
                        خروجی PDF / چاپ
                      </button>
                    </div>
                    <p className="pro-muted">
                      برای PDF قابل جست‌وجو، در پنجره چاپ خود مرورگر مقصد «Save as PDF» را انتخاب کنید.
                    </p>
                    </>}
                  </PanelModal>
                )}
              </section>
              <section id="pro-saved-programs" className="pro-drafting-history" aria-labelledby="pro-saved-programs-title">
                <div className="pro-drafting-heading">
                  <span className="pro-block-icon"><FileText size={21} aria-hidden="true" /></span>
                  <h3 id="pro-saved-programs-title">برنامه‌های ذخیره‌شده</h3>
                </div>
                <h4>برنامه‌های خودکار تغذیه</h4>
                {!plans.length && <p className="pro-drafting-empty">هنوز برنامهٔ خودکار ذخیره نشده است.</p>}
                <ul className="pro-cases">
                  {plans.map((p) => (
                    <li key={p.id}>
                      <div>
                        <strong>
                          {new Date(p.recorded_at).toLocaleString("fa-IR")}
                        </strong>
                        <small>
                          بر اساس نسخه{" "}
                          {p.intake_revision.toLocaleString("fa-IR")}
                        </small>
                      </div>
                      <button
                        disabled={busy}
                        onClick={() => {
                          setPlan(p.plan);setPreviewOpen(true);
                          setPlanId(p.id);
                        }}
                      >
                        مشاهده برنامه
                      </button>
                    </li>
                  ))}
                </ul>
                {(plansTotal > 10 || plansPage > 0) && <div className="pro-actions pro-drafting-pagination"><button disabled={busy||plansPage===0} onClick={()=>void run(async()=>{const r=await realCaseApi.plans(org,id,plansPage-1);setPlans(r.rows);setPlansPage(p=>p-1);})}>برنامه‌های جدیدتر</button><span>صفحه {(plansPage+1).toLocaleString('fa-IR')} · {plansTotal.toLocaleString('fa-IR')} برنامه</span><button disabled={busy||(plansPage+1)*10>=plansTotal} onClick={()=>void run(async()=>{const r=await realCaseApi.plans(org,id,plansPage+1);setPlans(r.rows);setPlansPage(p=>p+1);})}>برنامه‌های قدیمی‌تر</button></div>}
                <Suspense fallback={<AppLoading label="در حال بازکردن ابزار پرونده…" />}><AuthoredPlanArchive key={`${org}:${id}:${authoredArchiveVersion}`} org={org} record={id} name={form.display_name} phone={form.phone} deliveryEnabled={access?.nutrition_delivery === true} canDeliver={Boolean(access?.can_write&&access?.modules?.nutrition)&&!archived&&!dirty&&!stale&&!connectionWarning} /></Suspense>
              </section>
            </>
          )}
        </>
      )}
    </section>
  );
}

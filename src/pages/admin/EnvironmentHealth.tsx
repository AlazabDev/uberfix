import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, AlertCircle, CheckCircle2, Clock, RefreshCw, ShieldCheck, XCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useUserRoles } from "@/hooks/useUserRoles";
import { supabase } from "@/integrations/supabase/client";
import { INVENTORY } from "../../../supabase/functions/environment-health/inventory";
import { browserEnvironmentRows, knownEdgeRows, type HealthRow, type Scan, type Status } from "@/lib/environmentHealth";


const statusInfo = {
  connected: { label: "متصل", icon: CheckCircle2, style: "text-emerald-700 dark:text-emerald-400 bg-emerald-500/10" },
  failed: { label: "فشل الاتصال", icon: XCircle, style: "text-red-700 dark:text-red-400 bg-red-500/10" },
  missing: { label: "غير مُعيّن", icon: XCircle, style: "text-red-700 dark:text-red-400 bg-red-500/10" },
  configured: { label: "مُعيّن • لا اختبار مباشر", icon: Clock, style: "text-amber-700 dark:text-amber-400 bg-amber-500/10" },
  blocked: { label: "مُعيّن • اختبار متعذر", icon: AlertCircle, style: "text-amber-700 dark:text-amber-400 bg-amber-500/10" },
  unknown: { label: "لم يُفحص", icon: Clock, style: "text-muted-foreground bg-muted" },
} satisfies Record<Status, { label: string; icon: typeof Activity; style: string }>;

const explanations: Record<string, string> = {
  verified: "نجح فحص الخدمة المصادق عليه.",
  scan_unavailable: "فحص خادم Edge لم يكتمل؛ لا يمكن تحديد الحالة.",
  browser_configured: "متوفر في حزمة الواجهة الحالية؛ لا يوجد فحص اتصال مستقل.",
  browser_missing: "غير معيّن في حزمة الواجهة الحالية؛ قد يستخدم التطبيق إعدادًا افتراضيًا.",
  not_set: "غير متوفر في بيئة Edge Functions الحالية.",
  not_verified: "متوفر؛ لا يوجد فحص مباشر معتمد لهذا المتغير.",
  dependency_missing: "يتطلب متغيرًا آخر غير مُعيّن لإجراء الاختبار.",
  auth_rejected: "رفضت الخدمة المصادقة أو صلاحية القراءة؛ ليس دليلًا قطعيًا على انتهاء المفتاح.",
  http_error: "أرجعت الخدمة خطأ HTTP.",
  unexpected_response: "لم تُرجع الخدمة الاستجابة المتوقعة لنجاح الفحص.",
  network_error: "تعذر الاتصال بالخدمة.",
  timeout: "تجاوز الاتصال مهلة الفحص.",
  invalid_configuration: "صيغة إعداد الاتصال غير مدعومة أو غير صالحة.",
};

async function scan(): Promise<Scan> {
  const { data, error } = await supabase.functions.invoke("environment-health", { method: "POST", body: { mode: "scan" } });
  if (error || !data || !Array.isArray(data.variables) || typeof data.checkedAt !== "string" || !Number.isFinite(Date.parse(data.checkedAt))) {
    // Do not expose raw gateway/provider error payloads in the UI.
    throw new Error("تعذر إجراء الفحص أو التحقق من صلاحية الوصول.");
  }
  return knownEdgeRows(data, INVENTORY);
}

export default function EnvironmentHealth() {
  const { loading, isOwner, isAdmin } = useUserRoles();
  const { user } = useAuth();
  if (loading) return <div className="p-6 text-muted-foreground">جاري التحقق من الصلاحيات...</div>;
  if (!user || (!isOwner && !isAdmin)) {
    return <div className="p-6" dir="rtl"><Alert variant="destructive"><AlertCircle className="h-4 w-4" /><AlertTitle>غير مصرح</AlertTitle><AlertDescription>هذه الصفحة للمالك والمدير المخول فقط.</AlertDescription></Alert></div>;
  }
  return <EnvironmentHealthPanel userId={user.id} />;
}

function EnvironmentHealthPanel({ userId }: { userId: string }) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const query = useQuery({
    queryKey: ["environment-health", userId],
    queryFn: scan,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const rows = useMemo(() => [
    ...(query.isError || !query.data ? knownEdgeRows(null, INVENTORY).variables : query.data.variables),
    ...browserEnvironmentRows(import.meta.env),
  ], [query.data, query.isError]);
  const counts = useMemo(() => ({
    total: rows.length,
    connected: rows.filter(r => r.status === "connected").length,
    failed: rows.filter(r => r.status === "failed" || r.status === "missing").length,
    unverified: rows.filter(r => ["configured", "blocked", "unknown"].includes(r.status)).length,
  }), [rows]);
  const groups = useMemo(() => {
    const result = new Map<string, HealthRow[]>();
    const term = search.trim().toLowerCase();
    for (const row of rows) {
      if (term && !`${row.name} ${row.group}`.toLowerCase().includes(term)) continue;
      if (filter === "failed" && !["failed", "missing"].includes(row.status)) continue;
      if (filter === "unverified" && !["configured", "blocked", "unknown"].includes(row.status)) continue;
      if (filter === "connected" && row.status !== "connected") continue;
      const group = result.get(row.group) ?? [];
      group.push(row);
      result.set(row.group, group);
    }
    return result;
  }, [rows, search, filter]);

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6" dir="rtl">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold sm:text-3xl"><Activity className="h-7 w-7 text-primary" />فحص البيئة والاتصالات</h1>
          <p className="mt-2 text-sm text-muted-foreground">حالة متغيرات بيئة Supabase Edge Functions، وإعدادات بناء الواجهة، وفحوص الاتصال بالخدمات المرتبطة.</p>
        </div>
        <Button onClick={() => void query.refetch()} disabled={query.isFetching}>
          <RefreshCw className={`ms-2 h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`} />
          {query.isFetching ? "جاري الفحص..." : "إعادة فحص الكل"}
        </Button>
      </header>
      <Alert>
        <ShieldCheck className="h-4 w-4" />
        <AlertTitle>فحص دون تغيير البيانات</AlertTitle>
        <AlertDescription>الأخضر اتصال مؤكد، والأحمر متغير مفقود أو فحص فاشل، والأصفر إعداد موجود لم يُتحقق من اتصاله، والرمادي نتيجة غير متوفرة. لا تظهر القيم أو مفاتيح الوصول، ولا يتم إرسال رسائل أو إنشاء مدفوعات أو طلبات ذكاء اصطناعي.</AlertDescription>
      </Alert>
      {query.isError && <Alert variant="destructive"><AlertCircle className="h-4 w-4" /><AlertTitle>لم يكتمل الفحص الحالي</AlertTitle><AlertDescription>تعذر الوصول إلى وظيفة الفحص أو رفضت الصلاحية. {query.data ? "تم إخفاء نتائج الاتصال القديمة حتى لا تظهر حالة ناجحة غير حديثة." : "أعد المحاولة بعد التحقق من الاتصال والصلاحيات."}</AlertDescription></Alert>}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="ملخص الفحص">
        {[
          { label: "إجمالي المتغيرات", value: counts.total, color: "text-foreground" },
          { label: "اتصال مؤكد", value: counts.connected, color: "text-emerald-700 dark:text-emerald-400" },
          { label: "فاشل أو مفقود", value: counts.failed, color: "text-red-700 dark:text-red-400" },
          { label: "لم يُتحقق", value: counts.unverified, color: "text-amber-700 dark:text-amber-400" },
        ].map(item => <Card key={item.label}><CardContent className="p-4"><p className="text-sm text-muted-foreground">{item.label}</p><p className={`mt-1 text-3xl font-bold tabular-nums ${item.color}`}>{item.value}</p></CardContent></Card>)}
      </section>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground" aria-live="polite">
        <span>{query.data ? `آخر فحص مكتمل: ${new Date(query.data.checkedAt).toLocaleString("ar-EG", { timeZone: "Africa/Cairo" })} • ${query.data.probeCount} اختبار اتصال` : "لم يكتمل أي فحص حتى الآن."}</span>
        {query.isFetching && <span className="flex items-center gap-2"><RefreshCw className="h-4 w-4 animate-spin" />جاري اختبار الخدمات</span>}
      </div>
      {<>
        <div className="flex flex-col gap-3 sm:flex-row">
          <Input aria-label="بحث عن متغير أو خدمة" placeholder="ابحث باسم المتغير أو الخدمة..." value={search} onChange={event => setSearch(event.target.value)} className="sm:max-w-sm" />
          <select aria-label="تصفية حالة الاتصال" value={filter} onChange={event => setFilter(event.target.value)} className="h-10 rounded-md border border-input bg-background px-3 text-sm">
            <option value="all">كل الحالات</option><option value="connected">متصل</option><option value="failed">فاشل أو مفقود</option><option value="unverified">لم يُتحقق</option>
          </select>
        </div>
        {groups.size === 0 && <div className="rounded-lg border p-8 text-center text-muted-foreground">لا توجد نتائج مطابقة.</div>}
        {[...groups.entries()].map(([group, groupRows]) => <Card key={group}>
          <CardHeader className="pb-2"><CardTitle className="text-base">{group} <span className="text-xs font-normal text-muted-foreground">({groupRows.length})</span></CardTitle></CardHeader>
          <CardContent className="overflow-x-auto p-0 sm:px-4 sm:pb-3">
            <table className="w-full min-w-[690px] text-start text-sm">
              <thead className="border-b text-xs text-muted-foreground"><tr><th scope="col" className="p-3 text-start">المتغير</th><th scope="col" className="p-3 text-start">الحالة</th><th scope="col" className="p-3 text-start">نتيجة الفحص</th><th scope="col" className="p-3 text-start">الزمن</th></tr></thead>
              <tbody>{groupRows.map(row => {
                const info = statusInfo[row.status];
                const Icon = info.icon;
                return <tr key={`${row.group}:${row.name}`} className="border-b last:border-0">
                  <td className="p-3"><code className="break-all text-xs font-medium" dir="ltr">{row.name}</code></td>
                  <td className="p-3"><span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium ${info.style}`}><Icon className="h-4 w-4" />{info.label}</span></td>
                  <td className="p-3 text-xs text-muted-foreground">{explanations[row.reason] ?? "تعذر تحديد النتيجة."}{row.httpStatus !== null && <span className="ms-1 whitespace-nowrap" dir="ltr">HTTP {row.httpStatus}</span>}</td>
                  <td className="p-3 whitespace-nowrap text-xs tabular-nums" dir="ltr">{row.durationMs === null ? "—" : `${row.durationMs} ms`}</td>
                </tr>;
              })}</tbody>
            </table>
          </CardContent>
        </Card>)}
      </>}
    </main>
  );
}

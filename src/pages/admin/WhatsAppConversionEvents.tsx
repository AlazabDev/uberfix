import { useEffect, useMemo, useState } from "react";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { CheckCircle2, CircleAlert, Copy, LoaderCircle, RefreshCw, Send, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import {
  CONVERSION_STATUS_LABELS,
  isMetaBusinessMessagingEvent,
  META_EVENT_LABELS,
  type MetaBusinessMessagingEvent,
  WHATSAPP_CONSENT_NOTICE_AR,
} from "@/lib/whatsappConversion";

type ConversionConfig = {
  datasetId: string | null;
  testEventCode: string | null;
  enabled: boolean;
  mode: "disabled" | "test" | string;
  productionApproved: false;
  permissionVerified: boolean;
  updatedAt: string | null;
  hasWhatsAppToken: boolean;
  hasBusinessAccountId: boolean;
};

type ConversionEvent = {
  id: string;
  event_id: string;
  event_name: string;
  source_type: string;
  maintenance_request_id: string | null;
  event_time: string;
  custom_data: Record<string, unknown> | null;
  status: string;
  attempts: number;
  response_code: number | null;
  response_reference: string | null;
  error_message: string | null;
  next_retry_at: string | null;
  sent_at: string | null;
  created_at: string;
};

type DashboardData = {
  config: ConversionConfig;
  counts: Record<string, number>;
  events: ConversionEvent[];
};

async function callConversions<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("whatsapp-conversions", { body });
  if (error) {
    let detail = error.message;
    if (error instanceof FunctionsHttpError) {
      try {
        const response = error.context as Response;
        const payload = await response.json();
        detail = typeof payload?.error === "string" ? payload.error : detail;
      } catch {
        // Keep the SDK's safe error message if the function response is not JSON.
      }
    }
    throw new Error(detail || "تعذر الاتصال بخدمة تحويلات واتساب");
  }
  if (data?.error) throw new Error(String(data.error));
  return data as T;
}

function statusStyle(status: string) {
  if (status === "sent") return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700";
  if (status === "failed") return "border-destructive/30 bg-destructive/10 text-destructive";
  if (status === "skipped") return "border-muted-foreground/30 bg-muted text-muted-foreground";
  if (status === "processing") return "border-blue-500/30 bg-blue-500/10 text-blue-700";
  return "border-amber-500/30 bg-amber-500/10 text-amber-700";
}

function formatDate(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("ar-EG");
}

export default function WhatsAppConversionEvents() {
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const [datasetId, setDatasetId] = useState("");
  const [testEventCode, setTestEventCode] = useState("");
  const [pendingEventId, setPendingEventId] = useState<string | null>(null);
  const statusFilter = searchParams.get("status") || "all";
  const eventFilter = searchParams.get("event") || "all";
  const fromFilter = searchParams.get("from") || "";
  const toFilter = searchParams.get("to") || "";

  const request = useMemo(() => ({
    action: "get_dashboard",
    ...(statusFilter !== "all" ? { status: statusFilter } : {}),
    ...(eventFilter !== "all" ? { eventName: eventFilter } : {}),
    ...(fromFilter ? { from: fromFilter } : {}),
    ...(toFilter ? { to: toFilter } : {}),
  }), [statusFilter, eventFilter, fromFilter, toFilter]);

  const dashboard = useQuery({
    queryKey: ["whatsapp-conversion-events", request],
    queryFn: () => callConversions<DashboardData>(request),
  });

  useEffect(() => {
    if (dashboard.data?.config) {
      setDatasetId(dashboard.data.config.datasetId || "");
      setTestEventCode(dashboard.data.config.testEventCode || "");
    }
  }, [dashboard.data?.config]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["whatsapp-conversion-events"] });

  const saveConfig = useMutation({
    mutationFn: () => callConversions({ action: "save_test_config", datasetId, testEventCode }),
    onSuccess: async () => {
      toast.success("تم حفظ إعدادات الاختبار، والإرسال ما زال متوقفًا");
      await refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const toggleTestMode = useMutation({
    mutationFn: (enabled: boolean) => callConversions({ action: "toggle_test_mode", enabled }),
    onSuccess: async (_data, enabled) => {
      toast.success(enabled ? "وُضع الاختبار مفعّل؛ لا يوجد إرسال إنتاجي" : "تم إيقاف الاختبار");
      await refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const sendTestEvent = useMutation({
    mutationFn: (eventId: string) => callConversions<{ message?: string; testAccepted?: boolean }>({ action: "send_test_event", eventId }),
    onMutate: (eventId) => setPendingEventId(eventId),
    onSuccess: async (result) => {
      toast.success(result.message || (result.testAccepted ? "قبلت Meta حدث الاختبار" : "اكتمل اختبار Meta"));
      await refresh();
    },
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => setPendingEventId(null),
  });

  const requeueEvent = useMutation({
    mutationFn: (eventId: string) => callConversions({ action: "requeue_event", eventId }),
    onSuccess: async (result: { message?: string }) => {
      toast.success(result.message || "أعيد الحدث إلى قائمة الاختبار");
      await refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const updateFilter = (key: string, value: string) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (!value || value === "all") next.delete(key);
      else next.set(key, value);
      return next;
    });
  };

  const config = dashboard.data?.config;
  const counts = dashboard.data?.counts ?? {};
  const events = dashboard.data?.events ?? [];

  if (dashboard.isLoading) {
    return <main className="mx-auto max-w-7xl p-4 sm:p-6" dir="rtl"><div className="flex items-center gap-3 text-muted-foreground"><LoaderCircle className="h-5 w-5 animate-spin" />جاري تحميل سجل التحويلات...</div></main>;
  }

  if (dashboard.isError) {
    return (
      <main className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6" dir="rtl">
        <Alert variant="destructive"><CircleAlert className="h-4 w-4" /><AlertTitle>تعذر فتح لوحة التحويلات</AlertTitle><AlertDescription>{(dashboard.error as Error).message}</AlertDescription></Alert>
        <Button variant="outline" onClick={() => void dashboard.refetch()}><RefreshCw className="ms-2 h-4 w-4" />إعادة المحاولة</Button>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6" dir="rtl">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="mb-2 flex items-center gap-2 text-sm text-muted-foreground"><Send className="h-4 w-4" />تكامل WhatsApp Business Messaging</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">أحداث تحويلات واتساب إلى Meta</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">متابعة أحداث الطلبات الواردة من إعلانات «انقر للدردشة على واتساب» وتجهيز اختبار Meta دون إرسال أحداث إنتاجية.</p>
        </div>
        <Button variant="outline" onClick={() => void dashboard.refetch()} disabled={dashboard.isFetching}>
          <RefreshCw className={`ms-2 h-4 w-4 ${dashboard.isFetching ? "animate-spin" : ""}`} />تحديث
        </Button>
      </header>

      <Alert className="border-amber-500/30 bg-amber-500/5">
        <ShieldCheck className="h-4 w-4 text-amber-600" />
        <AlertTitle>حماية الإرسال مفعّلة</AlertTitle>
        <AlertDescription>الإنتاج متوقف دائمًا. اخترت إرسال اختبار يدوي إلى مجموعة البيانات الحالية، وقد يؤثر الحدث في القياس أو الاستهداف حسب توثيق Meta. لن يُرسل شيء تلقائيًا، ولا يُتاح الاختبار دون موافقة العميل الصريحة وإعداد الرمز.</AlertDescription>
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle>نص توضيح الموافقة للعميل</CardTitle>
          <CardDescription>يُرسله الموظف داخل المحادثة قبل مشاركة أي حدث. لا ترسل UberFix هذا النص تلقائيًا.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="rounded-lg bg-muted/50 p-4 text-sm leading-7">{WHATSAPP_CONSENT_NOTICE_AR}</p>
          <Button variant="outline" size="sm" onClick={async () => {
            try {
              await navigator.clipboard.writeText(WHATSAPP_CONSENT_NOTICE_AR);
              toast.success("تم نسخ نص الموافقة");
            } catch {
              toast.error("تعذر نسخ النص من هذا المتصفح");
            }
          }}>
            <Copy className="ms-2 h-4 w-4" />نسخ نص الموافقة
          </Button>
        </CardContent>
      </Card>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" aria-label="ملخص حالات الأحداث">
        {["pending", "processing", "sent", "failed", "skipped"].map((status) => (
          <Card key={status}>
            <CardContent className="flex items-center justify-between p-4">
              <span className="text-sm text-muted-foreground">{CONVERSION_STATUS_LABELS[status]}</span>
              <span className="text-2xl font-semibold tabular-nums">{counts[status] ?? 0}</span>
            </CardContent>
          </Card>
        ))}
      </section>

      <Card>
        <CardHeader>
          <CardTitle>إعدادات الاختبار</CardTitle>
          <CardDescription>المعرّف ورمز الاختبار يُحفظان في إعدادات النظام المقيدة. رمز واتساب نفسه لا يظهر في الشاشة.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="meta-dataset-id">معرّف مجموعة بيانات WhatsApp في Events Manager</Label>
              <Input id="meta-dataset-id" dir="ltr" inputMode="numeric" value={datasetId} onChange={(event) => setDatasetId(event.target.value)} placeholder="رقمي من Meta" maxLength={30} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="meta-test-event-code">رمز Test Events</Label>
              <Input id="meta-test-event-code" dir="ltr" value={testEventCode} onChange={(event) => setTestEventCode(event.target.value)} placeholder="رمز الاختبار من Events Manager" maxLength={64} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => saveConfig.mutate()} disabled={saveConfig.isPending || !/^\d{6,30}$/.test(datasetId) || !testEventCode.trim()}>
              {saveConfig.isPending && <LoaderCircle className="ms-2 h-4 w-4 animate-spin" />}حفظ إعدادات الاختبار
            </Button>
            <div className="flex items-center gap-3 rounded-lg border px-4 py-2">
              <Switch id="test-mode" checked={config?.mode === "test" && config.enabled} onCheckedChange={(checked) => toggleTestMode.mutate(checked)} disabled={toggleTestMode.isPending} />
              <Label htmlFor="test-mode" className="cursor-pointer">السماح بالإرسال اليدوي إلى Test Events (قد يؤثر في القياس)</Label>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <Badge variant={config?.hasWhatsAppToken ? "secondary" : "destructive"}>{config?.hasWhatsAppToken ? "رمز واتساب محفوظ" : "رمز واتساب غير موجود"}</Badge>
            <Badge variant={config?.hasBusinessAccountId ? "secondary" : "destructive"}>{config?.hasBusinessAccountId ? "حساب WhatsApp Business محفوظ" : "حساب WhatsApp Business غير موجود"}</Badge>
            <Badge variant={config?.permissionVerified ? "default" : "outline"}>{config?.permissionVerified ? "قبول Meta لاختبار سابق" : "صلاحية الإرسال لم تُختبر بعد"}</Badge>
            <Badge variant="outline">الإرسال الإنتاجي: متوقف</Badge>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>سجل أحداث التحويل</CardTitle>
          <CardDescription>تظهر الطلبات المؤهلة فقط عند وجود إحالة إعلان واتساب وموافقة عميل صريحة سارية.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Select value={statusFilter} onValueChange={(value) => updateFilter("status", value)}>
              <SelectTrigger aria-label="تصفية حسب الحالة"><SelectValue placeholder="كل الحالات" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">كل الحالات</SelectItem>
                {Object.entries(CONVERSION_STATUS_LABELS).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={eventFilter} onValueChange={(value) => updateFilter("event", value)}>
              <SelectTrigger aria-label="تصفية حسب نوع الحدث"><SelectValue placeholder="كل أنواع الأحداث" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">كل أنواع الأحداث</SelectItem>
                {Object.entries(META_EVENT_LABELS).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Input aria-label="من تاريخ" type="date" value={fromFilter} onChange={(event) => updateFilter("from", event.target.value)} />
            <Input aria-label="إلى تاريخ" type="date" value={toFilter} onChange={(event) => updateFilter("to", event.target.value)} />
          </div>

          {events.length === 0 ? (
            <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">لا توجد أحداث تطابق عوامل التصفية.</div>
          ) : (
            <div className="space-y-3">
              {events.map((event) => {
                const knownEvent = isMetaBusinessMessagingEvent(event.event_name);
                const label = knownEvent ? META_EVENT_LABELS[event.event_name as MetaBusinessMessagingEvent] : event.event_name;
                return (
                  <article key={event.id} className="rounded-xl border p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-semibold">{label}</h3>
                          <Badge variant="outline" className={statusStyle(event.status)}>{CONVERSION_STATUS_LABELS[event.status] || event.status}</Badge>
                          <Badge variant="secondary">{event.source_type === "payment" ? "الدفع" : event.source_type === "review" ? "التقييم" : "طلب صيانة"}</Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">وقت الحدث: {formatDate(event.event_time)} · أُنشئ: {formatDate(event.created_at)}</p>
                        {event.maintenance_request_id && <p className="text-xs text-muted-foreground">مرجع الطلب: <span dir="ltr">{event.maintenance_request_id}</span></p>}
                        {event.attempts > 0 && <p className="text-xs text-muted-foreground">محاولات الاختبار: {event.attempts}</p>}
                        {event.error_message && <p className="max-w-3xl break-words text-xs text-destructive">{event.error_message}</p>}
                        {event.response_code && <p className="text-xs text-muted-foreground">آخر اختبار Meta فقط: {event.response_code}{event.response_reference ? ` · ${event.response_reference}` : ""}</p>}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {event.status === "pending" && config?.mode === "test" && config.enabled && (
                          <Button size="sm" variant="outline" disabled={sendTestEvent.isPending} onClick={() => sendTestEvent.mutate(event.id)}>
                            {pendingEventId === event.id ? <LoaderCircle className="ms-2 h-4 w-4 animate-spin" /> : <Send className="ms-2 h-4 w-4" />}
                            إرسال يدوي إلى Test Events
                          </Button>
                        )}
                        {event.status === "failed" && (
                          <Button size="sm" variant="outline" disabled={requeueEvent.isPending} onClick={() => requeueEvent.mutate(event.id)}>
                            <RefreshCw className="ms-2 h-4 w-4" />إعادة إلى قائمة الاختبار
                          </Button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="flex items-start gap-2 rounded-lg bg-muted/50 p-4 text-xs leading-5 text-muted-foreground">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
        <p>لن تُرسل أحداث من طلبات غير واردة عبر واتساب، أو من دون معرّف نقرة إعلان، أو من دون موافقة مسجلة. لا تُسجّل واجهة السجل أرقام العملاء أو محتوى محادثاتهم.</p>
      </div>
    </main>
  );
}
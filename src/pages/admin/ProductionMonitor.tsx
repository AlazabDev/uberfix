import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AlertTriangle, CheckCircle, Activity, Users, Database, Wifi } from "lucide-react";
import { errorTracker } from "@/lib/errorTracking";
import { PRODUCTION_CONFIG } from "@/lib/productionConfig";
import { supabase } from "@/integrations/supabase/client";
import { checkConnection, checkRealtime, unknownStatus, type SystemStatus, type ConnectionStatus } from "@/lib/systemHealth";

interface PerformanceMetrics {
  loadTime: number | null;
  memoryUsage: number | null;
  errorCount: number;
  responseTime: number | null;
}

async function checkSystemStatus(): Promise<SystemStatus> {
  if (!navigator.onLine) return { database: "offline", auth: "offline", functions: "offline", realtime: "offline" };
  const [database, auth, functions, realtime] = await Promise.all([
    checkConnection(async () => {
      const { error } = await supabase.from("profiles").select("id", { head: true }).limit(1).abortSignal(AbortSignal.timeout(6000));
      return !error;
    }),
    checkConnection(async () => {
      const { data, error } = await supabase.auth.getUser();
      return !error && Boolean(data.user);
    }),
    checkConnection(async () => {
      const { data, error } = await supabase.functions.invoke("environment-health", { method: "POST", body: { mode: "ping" } });
      return !error && data?.ok === true && data?.service === "environment-health";
    }),
    checkConnection(() => checkRealtime(onStatus => {
      const channel = supabase.channel(`monitor-health-${crypto.randomUUID()}`);
      channel.subscribe(onStatus);
      return () => { void supabase.removeChannel(channel).catch(() => undefined); };
    })),
  ]);
  return { database, auth, functions, realtime };
}

const statusLabel: Record<ConnectionStatus, string> = {
  online: "متصل", offline: "غير متصل", error: "فشل التحقق", unknown: "لم يُفحص",
};
const formatMetric = (value: number | null, unit: string) => value === null ? "—" : `${Math.round(value)}${unit}`;

export default function ProductionMonitor() {
  const health = useQuery({
    queryKey: ["production-monitor-health"],
    queryFn: checkSystemStatus,
    retry: false,
    refetchInterval: 30000,
    refetchOnWindowFocus: false,
    staleTime: 0,
    gcTime: 0,
  });
  
  const [performanceMetrics, setPerformanceMetrics] = useState<PerformanceMetrics>({
    loadTime: null, memoryUsage: null, errorCount: 0, responseTime: null
  });

  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const systemStatus: SystemStatus = !isOnline ? { database: 'offline', auth: 'offline', functions: 'offline', realtime: 'offline' } : health.isError ? unknownStatus : health.data ?? unknownStatus;
  const [errorQueue, setErrorQueue] = useState({ queueLength: 0, isOnline: true });

  // جمع مقاييس الأداء
  const collectPerformanceMetrics = () => {
    const metrics: PerformanceMetrics = {
      loadTime: null, memoryUsage: null, errorCount: errorTracker.getQueueSize(), responseTime: null
    };

    // قياس وقت التحميل
    if ('performance' in window) {
      const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
      if (navigation) {
        metrics.loadTime = navigation.loadEventEnd > 0 ? navigation.loadEventEnd - navigation.startTime : null;
        metrics.responseTime = navigation.responseEnd > 0 && navigation.requestStart > 0 ? navigation.responseEnd - navigation.requestStart : null;
      }
    }

    // قياس استخدام الذاكرة
    if ('memory' in performance && (performance as any).memory) {
      const memory = (performance as any).memory;
      metrics.memoryUsage = (memory.usedJSHeapSize / memory.jsHeapSizeLimit) * 100;
    }

    setPerformanceMetrics(metrics);
  };

  // مراقبة حالة الشبكة
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Health polling runs through React Query; this timer only refreshes local browser metrics.
  useEffect(() => {
    const collect = () => {
      collectPerformanceMetrics();
      setErrorQueue({ queueLength: errorTracker.getQueueSize(), isOnline: navigator.onLine });
    };
    collect();
    const interval = setInterval(collect, 30000);
    return () => clearInterval(interval);
  }, []);

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'online': return 'bg-green-500';
      case 'error': return 'bg-red-500';
      default: return 'bg-gray-500';
    }
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'online': return <CheckCircle className="w-4 h-4" />;
      case 'error': return <AlertTriangle className="w-4 h-4" />;
      default: return <Activity className="w-4 h-4" />;
    }
  };

  const clearErrorQueue = () => {
    errorTracker.clearQueue();
    setErrorQueue({ queueLength: 0, isOnline: navigator.onLine });
  };

  return (
    <div className="space-y-6 p-6">
      <div className="flex justify-between items-center">
        <h1 className="text-3xl font-bold">مراقب الإنتاج</h1>
        <div className="flex items-center gap-2">
          <Wifi className={`w-5 h-5 ${isOnline ? 'text-green-500' : 'text-red-500'}`} />
          <span className={isOnline ? 'text-green-600' : 'text-red-600'}>
            {isOnline ? 'شبكة المتصفح متاحة' : 'شبكة المتصفح غير متاحة'}
          </span>
        </div>
      </div>

      <p className="text-sm text-muted-foreground" aria-live="polite">
        {health.isFetching ? "جاري التحقق من الاتصالات..." : health.dataUpdatedAt ? `آخر فحص: ${new Date(health.dataUpdatedAt).toLocaleString("ar-EG", { timeZone: "Africa/Cairo" })}` : "لم يكتمل الفحص بعد."}
        {" • فحص الوظائف عبر environment-health (ping) فقط، والتحديثات المباشرة عبر تأكيد الاشتراك."}
      </p>
      {/* حالة النظام */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">قاعدة البيانات</CardTitle>
            {getStatusIcon(systemStatus.database)}
          </CardHeader>
          <CardContent>
            <Badge className={getStatusColor(systemStatus.database)}>
              {statusLabel[systemStatus.database]}
            </Badge>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">المصادقة</CardTitle>
            {getStatusIcon(systemStatus.auth)}
          </CardHeader>
          <CardContent>
            <Badge className={getStatusColor(systemStatus.auth)}>
              {statusLabel[systemStatus.auth]}
            </Badge>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">الوظائف</CardTitle>
            {getStatusIcon(systemStatus.functions)}
          </CardHeader>
          <CardContent>
            <Badge className={getStatusColor(systemStatus.functions)}>
              {statusLabel[systemStatus.functions]}
            </Badge>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">التحديثات المباشرة</CardTitle>
            {getStatusIcon(systemStatus.realtime)}
          </CardHeader>
          <CardContent>
            <Badge className={getStatusColor(systemStatus.realtime)}>
              {statusLabel[systemStatus.realtime]}
            </Badge>
          </CardContent>
        </Card>
      </div>

      {/* مقاييس الأداء */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">وقت التحميل</CardTitle>
            <Activity className="w-4 h-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formatMetric(performanceMetrics.loadTime, " ms")}</div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">استخدام الذاكرة</CardTitle>
            <Database className="w-4 h-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formatMetric(performanceMetrics.memoryUsage, "%")}</div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">الأخطاء</CardTitle>
            <AlertTriangle className="w-4 h-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-red-600">{performanceMetrics.errorCount}</div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">زمن الاستجابة</CardTitle>
            <Activity className="w-4 h-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formatMetric(performanceMetrics.responseTime, " ms")}</div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">طابور الأخطاء</CardTitle>
            <Users className="w-4 h-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{errorQueue.queueLength}</div>
            {errorQueue.queueLength > 0 && (
              <Button size="sm" variant="outline" onClick={clearErrorQueue} className="mt-2">
                مسح الطابور
              </Button>
            )}
          </CardContent>
        </Card>
      </div>

      {/* معلومات التطبيق */}
      <Card>
        <CardHeader>
          <CardTitle>معلومات التطبيق</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <p className="text-sm font-medium">اسم التطبيق</p>
              <p className="text-2xl font-bold">{PRODUCTION_CONFIG.app.name}</p>
            </div>
            <div>
              <p className="text-sm font-medium">الإصدار</p>
              <p className="text-2xl font-bold">{PRODUCTION_CONFIG.app.version}</p>
            </div>
            <div>
              <p className="text-sm font-medium">البيئة</p>
              <p className="text-2xl font-bold">
                {import.meta.env.PROD ? 'إنتاج' : 'تطوير'}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* أزرار التحكم */}
      <div className="flex gap-4">
        <Button disabled={health.isFetching} onClick={() => {
          void health.refetch();
          collectPerformanceMetrics();
        }}>
          تحديث الحالة
        </Button>
        
        <Button variant="outline" onClick={() => {
          errorTracker.track('Manual system check initiated', { level: 'info' });
        }}>
          اختبار تسجيل الأحداث
        </Button>
        
        <Button variant="outline" onClick={() => {
          window.location.reload();
        }}>
          إعادة تحميل التطبيق
        </Button>
      </div>
    </div>
  );
}

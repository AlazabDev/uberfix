import React, { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Upload, AlertTriangle, Loader2, Download } from "lucide-react";
import { exportTableCsv } from "@/lib/exportUtils";
import { toast } from "sonner";

interface ExtractedItem {
  id: string; // معرف مؤقت للواجهة
  title: string;
  client_name: string;
  client_phone: string;
  location: string;
  service_type: string;
  total_cost: number | null;
  completed_at: string;
  description: string;
}

export default function MaintenanceDocumentImport() {
  const [items, setItems] = useState<ExtractedItem[]>([]);
  const [loading, setLoading] = useState(false);

  // تحويل الملف إلى Base64
  const fileToBase64 = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => resolve((reader.result as string).split(",")[1]);
      reader.onerror = (error) => reject(error);
    });

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const selected = Array.from(files);
    e.target.value = "";
    setLoading(true);
    for (const file of selected) {
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error("الحد الأقصى 10 ميجابايت");
      let body: { fileBase64?: string; mimeType?: string; textContent?: string };
      if (/\.csv$/i.test(file.name)) {
        body = { textContent: await file.text() };
      } else if (/\.xlsx$/i.test(file.name)) {
        const { Workbook } = await import("exceljs");
        const workbook = new Workbook();
        await workbook.xlsx.load(await file.arrayBuffer());
        const rows: string[] = [];
        for (const sheet of workbook.worksheets) {
          if (sheet.rowCount > 10000) throw new Error("الحد الأقصى 10000 صف لكل ورقة");
          sheet.eachRow(row => rows.push(JSON.stringify(row.values)));
        }
        body = { textContent: rows.join("\n") };
      } else {
        if (!["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("نوع ملف غير مدعوم");
        body = { fileBase64: await fileToBase64(file), mimeType: file.type };
      }
      if (body.textContent && body.textContent.length > 500000) throw new Error("نص المستند أكبر من الحد المسموح");
      const { data, error } = await supabase.functions.invoke("extract-maintenance-documents", { body });

      if (error) throw error;

      if (data?.items && Array.isArray(data.items)) {
        const mapped = data.items.map((it: Record<string, unknown>, idx: number) => ({
          id: `${crypto.randomUUID()}-${idx}`,
          title: typeof it.title === "string" ? it.title : "",
          client_name: typeof it.client_name === "string" ? it.client_name : "",
          client_phone: typeof it.client_phone === "string" ? it.client_phone : "",
          location: typeof it.location === "string" ? it.location : "",
          service_type: typeof it.service_type === "string" ? it.service_type : "",
          total_cost: typeof it.total_cost === "number" && Number.isFinite(it.total_cost) && it.total_cost >= 0 ? it.total_cost : null,
          completed_at: typeof it.completed_at === "string" && /^\d{4}-\d{2}-\d{2}$/.test(it.completed_at) ? it.completed_at : "",
          description: typeof it.description === "string" ? it.description : "",
        }));
        setItems((prev) => [...prev, ...mapped]);
        toast.success(`تم استخراج ${mapped.length} إذن صيانة بنجاح`);
      }
    } catch (err: unknown) {
      toast.error(`خطأ أثناء معالجة ${file.name}: ${err instanceof Error ? err.message : "تعذر الاستخراج"}`);
    }
    }
    setLoading(false);
  };

  const updateItem = (id: string, field: keyof ExtractedItem, value: ExtractedItem[keyof ExtractedItem]) => {
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, [field]: value } : item)));
  };

  // Keep extraction and review available without unverified writes.
  const exportDraft = () => exportTableCsv(
    ["العنوان", "العميل", "الهاتف", "الموقع", "التخصص", "التكلفة", "تاريخ الإنجاز", "الوصف"],
    items.map(it => [it.title, it.client_name, it.client_phone, it.location, it.service_type, it.total_cost === null ? "" : String(it.total_cost), it.completed_at, it.description]),
    "maintenance-import-review.csv",
  );

  return (
    <div className="container mx-auto p-6 space-y-6" dir="rtl">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl font-bold flex items-center justify-between">
            <span>استيراد أذون الصيانة التاريخية بالذكاء الاصطناعي (Gemini)</span>
            <span className="text-sm font-normal text-muted-foreground">
              المسجل في المسودة: {items.length} طلب
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="border-2 border-dashed rounded-lg p-8 text-center space-y-4 cursor-pointer hover:bg-muted/50 transition">
            <Upload className="mx-auto h-12 w-12 text-muted-foreground" />
            <div>
              <label htmlFor="file-upload" className="cursor-pointer font-medium text-primary hover:underline">
                اختر ملفات الصيانة (PDF أو صور أو إكسيل)
              </label>
              <input
                id="file-upload"
                type="file"
                multiple
                accept=".pdf,.jpg,.jpeg,.png,.webp,.xlsx,.csv"
                className="hidden"
                onChange={handleFileUpload}
                disabled={loading}
              />
              <p className="text-xs text-muted-foreground mt-1">يدعم رفع المستندات المجمعة والممسوحة ضوئياً</p>
            </div>
            {loading && (
              <div className="flex items-center justify-center gap-2 text-sm text-primary">
                <Loader2 className="h-4 w-4 animate-spin" />
                جاري استخراج وتحليل البيانات بواسطة الذكاء الاصطناعي...
              </div>
            )}
          </div>

          {items.length > 0 && (
            <div className="space-y-4">
              <div className="border rounded-md overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>البيان / العنوان</TableHead>
                      <TableHead>العميل</TableHead>
                      <TableHead>الهاتف</TableHead>
                      <TableHead>العنوان / الوحدة</TableHead>
                      <TableHead>السعر (ج.م)</TableHead>
                      <TableHead>التاريخ</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell>
                          <Input
                            value={item.title}
                            onChange={(e) => updateItem(item.id, "title", e.target.value)}
                            className="h-8 text-sm"
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            value={item.client_name}
                            onChange={(e) => updateItem(item.id, "client_name", e.target.value)}
                            className="h-8 text-sm"
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            value={item.client_phone}
                            onChange={(e) => updateItem(item.id, "client_phone", e.target.value)}
                            className="h-8 text-sm"
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            value={item.location}
                            onChange={(e) => updateItem(item.id, "location", e.target.value)}
                            className="h-8 text-sm"
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            type="number"
                            value={item.total_cost ?? ""}
                            onChange={(e) => updateItem(item.id, "total_cost", e.target.value ? Number(e.target.value) : null)}
                            placeholder="غير محدد"
                            className={`h-8 text-sm ${item.total_cost === null ? "border-amber-500 bg-amber-50/20" : ""}`}
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            type="date"
                            value={item.completed_at}
                            onChange={(e) => updateItem(item.id, "completed_at", e.target.value)}
                            className="h-8 text-sm"
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              <div role="status" className="rounded-md border border-amber-500 p-3 text-sm flex gap-2"><AlertTriangle className="h-5 w-5 shrink-0" />الترحيل النهائي متوقف لحين اعتماد ربط الشركة والفرع والعميل واختبار عدم إرسال الإشعارات. يمكنك مراجعة وتصدير المسودة دون تعديل قاعدة البيانات.</div>
              <div className="flex justify-end gap-3 pt-2">
                <Button variant="outline" onClick={() => setItems([])} disabled={loading}>
                  تفريغ المسودة
                </Button>
                <Button onClick={exportDraft} disabled={loading} className="gap-2"><Download className="h-4 w-4" />تصدير المسودة للمراجعة</Button>
                <Button disabled>الترحيل غير متاح بعد</Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
